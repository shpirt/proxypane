import { outboundChange } from './OutboundPolicy';
import { ProfileRoutingCapabilities, sameAppProxyPolicy, SessionPolicy } from './RoutingPolicy';

export interface PolicyContext {
  existing: boolean;
  connected: boolean;
  reloadAvailable: boolean;
  selectedRef: string;
}

type NonHotAction = 'offline' | 'reload' | 'restart';
type PolicyAction = NonHotAction | 'hot' | 'choose' | 'directUnsupported';

export interface PolicyDecision {
  action: PolicyAction;
  policy: SessionPolicy;
  selectMember: boolean;
  changeMode: boolean;
}

// Re-evaluate after a rejected hot operation. A changed application scope
// requires a new platform tunnel regardless of reload support.
export function nonHotAction(context: PolicyContext, current: SessionPolicy, next: SessionPolicy): NonHotAction {
  if (!context.existing) return 'offline';
  return context.connected && context.reloadAvailable && context.selectedRef.length > 0 &&
    sameAppProxyPolicy(current, next) ? 'reload' : 'restart';
}

export function decidePolicyChange(
  context: PolicyContext, current: SessionPolicy, next: SessionPolicy, routing: ProfileRoutingCapabilities | undefined,
  member: string, activePolicy: SessionPolicy | undefined
): PolicyDecision {
  if (next.routingMode === 'direct' && routing && !routing.directSupported) {
    return { action: 'directUnsupported', policy: next, selectMember: false, changeMode: false };
  }
  const change = outboundChange(next, routing, current.routingMode, member, activePolicy);
  if (!change) {
    return { action: 'choose', policy: next, selectMember: false, changeMode: false };
  }
  const mode = change.policy.routingMode !== current.routingMode;
  const hot = context.connected && sameAppProxyPolicy(current, change.policy) &&
    change.policy.dnsStrategy === current.dnsStrategy && (mode || change.selectMember) &&
    (!change.selectMember || (routing?.globalSelectorTag ?? '').length > 0);
  return {
    action: hot ? 'hot' : nonHotAction(context, current, change.policy),
    policy: change.policy,
    selectMember: change.selectMember,
    changeMode: mode
  };
}

export function permitsFallback(stage: 'hot' | 'reload', code: string): boolean {
  if (stage === 'hot') {
    return code === 'mode_unavailable' || code === 'mode_not_found' || code === 'group_not_found';
  }
  return code === 'tunnel_plan_changed' || code === 'reload_unsupported';
}
