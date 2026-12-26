import { validNodeId } from './ControlProtocol';
import { outboundChange } from './OutboundPolicy';
import { ProfileRoutingCapabilities, sameAppProxyPolicy, SessionPolicy, validSessionPolicy } from './RoutingPolicy';

export interface PolicyContext {
  existing: boolean;
  connected: boolean;
  selectedRef: string;
}

type PolicyAction = 'offline' | 'hot' | 'apply' | 'choose' | 'unchanged' | 'refused';

export interface PolicyDecision {
  action: PolicyAction;
  policy: SessionPolicy;
  selectMember: boolean;
  changeMode: boolean;
  reason?: string;
}

function refused(policy: SessionPolicy, reason: string): PolicyDecision {
  return { action: 'refused', policy: policy, selectMember: false, changeMode: false, reason: reason };
}

// Only the Extension can compare the effective tunnel and core settings. A live
// mode/member command is scoped to the running revision, independent of the picker.
export function decidePolicyChange(
  context: PolicyContext, current: SessionPolicy, next: SessionPolicy, routing: ProfileRoutingCapabilities | undefined,
  member: string, activePolicy: SessionPolicy | undefined
): PolicyDecision {
  if (context.existing && !context.connected) return refused(next, 'not_running');
  if (next.routingMode === 'direct' && routing && !routing.directSupported) {
    return refused(next, 'policy_direct_unsupported');
  }
  if (next.routingMode === 'global' && routing) {
    if (!routing.globalSupported) return refused(next, routing.globalReason || 'policy_global_no_proxy');
    if (next.globalOutbound && !routing.globalCandidates.includes(next.globalOutbound)) {
      return refused(next, 'policy_global_outbound');
    }
  }
  const change = outboundChange(next, routing, current.routingMode, member, activePolicy);
  if (!change) return { action: 'choose', policy: next, selectMember: false, changeMode: false };
  const mode = change.policy.routingMode !== current.routingMode;
  const selection = change.selectMember && routing?.globalSelection !== 'none';
  if (!validSessionPolicy(change.policy)) return refused(next, 'invalid_policy');
  if (selection && !validNodeId(routing?.globalSelectorTag)) {
    return refused(next, 'policy_global_outbound');
  }
  let action: PolicyAction = 'offline';
  if (context.connected) {
    if (!sameAppProxyPolicy(current, change.policy) || change.policy.dnsStrategy !== current.dnsStrategy) {
      action = 'apply';
    } else if (mode || change.selectMember) {
      if (!routing || (selection && !routing.globalSelectorTag) ||
        (change.selectMember && !selection && routing.globalCandidates.length !== 1)) {
        return refused(next, 'mode_unavailable');
      }
      // A fixed Global route has no selector, even when consent was required.
      action = mode || selection ? 'hot' : 'unchanged';
    } else {
      action = 'unchanged';
    }
  }
  return { action: action, policy: change.policy, selectMember: selection, changeMode: mode };
}
