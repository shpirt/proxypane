import { ProfileRoutingCapabilities, RoutingMode, SessionPolicy } from './RoutingPolicy';

export function previewOutbound(member: string, active: boolean, routing?: ProfileRoutingCapabilities): string {
  return member || (!active && routing?.globalSelection === 'shared' ? routing.defaultGlobalOutbound : '');
}

export function savedOutbound(routing: ProfileRoutingCapabilities | undefined, saved: string): string {
  return routing?.globalSelection === 'shared' && routing.globalCandidates.includes(saved) ? saved : '';
}

interface OfflineChoice {
  routingMode: RoutingMode;
  globalOutbound: string;
}

export function offlineChoice(
  mode: RoutingMode, member: string, routing: ProfileRoutingCapabilities | undefined,
  changedProfile: boolean, savedMember: string
): OfflineChoice {
  if (!routing) {
    return { routingMode: mode === 'global' ? 'rule' : mode, globalOutbound: '' };
  }
  let next = member;
  if (routing.globalSelection === 'shared') {
    next = savedMember;
  } else if (changedProfile || !member || !routing.globalCandidates.includes(member)) {
    next = routing.defaultGlobalOutbound;
  }
  const unsupported = (mode === 'global' && (!routing.globalSupported || (!next && !routing.defaultGlobalOutbound))) ||
    (mode === 'direct' && !routing.directSupported);
  return { routingMode: unsupported ? 'rule' : mode, globalOutbound: next };
}

export function resolvePolicyForRouting(
  base: SessionPolicy,
  routing: ProfileRoutingCapabilities | undefined
): SessionPolicy {
  if (routing === undefined) {
    return base;
  }
  let routingMode: RoutingMode = base.routingMode;
  let globalOutbound: string = base.globalOutbound;
  if (routingMode === 'global') {
    if (!routing.globalSupported) {
      routingMode = 'rule';
      globalOutbound = '';
    } else if (globalOutbound.length === 0 || routing.globalCandidates.indexOf(globalOutbound) < 0) {
      if (routing.globalSelection === 'shared' && routing.defaultGlobalOutbound.length > 0) {
        // The shared group restores its own choice before using the preview.
        globalOutbound = '';
      } else if (routing.defaultGlobalOutbound.length > 0) {
        globalOutbound = routing.defaultGlobalOutbound;
      } else {
        routingMode = 'rule';
        globalOutbound = '';
      }
    }
  } else if (routingMode === 'direct') {
    globalOutbound = '';
    if (!routing.directSupported) {
      routingMode = 'rule';
    }
  } else {
    globalOutbound = '';
  }
  return {
    routingMode: routingMode,
    dnsStrategy: base.dnsStrategy,
    globalOutbound: globalOutbound,
    appProxyMode: base.appProxyMode ?? 'profile',
    appProxyBundles: (base.appProxyBundles ?? []).slice()
  };
}

// Revisions may differ. Only carry a live member across revisions of the same
// profile when both the binding and the member survive re-analysis.
export function policyForTarget(
  policy: SessionPolicy, sameProfile: boolean, running: ProfileRoutingCapabilities | undefined,
  target: ProfileRoutingCapabilities | undefined, savedMember: string
): SessionPolicy {
  if (!sameProfile || running?.globalSelectorTag !== target?.globalSelectorTag ||
    running?.globalSelection !== target?.globalSelection ||
    (target !== undefined && !target.globalCandidates.includes(policy.globalOutbound))) {
    policy = {
      routingMode: policy.routingMode,
      dnsStrategy: policy.dnsStrategy,
      globalOutbound: savedMember,
      appProxyMode: policy.appProxyMode,
      appProxyBundles: policy.appProxyBundles
    };
  }
  return resolvePolicyForRouting(policy, target);
}

interface OutboundChange {
  policy: SessionPolicy;
  selectMember: boolean;
}

// An absent decision asks the user to pick one of several ambiguous candidates.
export function outboundChange(
  requested: SessionPolicy, routing: ProfileRoutingCapabilities | undefined, currentMode: RoutingMode,
  member: string, activePolicy: SessionPolicy | undefined
): OutboundChange | undefined {
  const shared = routing?.globalSelection === 'shared';
  const fallback = routing?.defaultGlobalOutbound ?? '';
  let policy = requested;
  if (requested.routingMode === 'global' && !requested.globalOutbound) {
    const value = shared ? member : fallback;
    if (value) {
      policy = {
        routingMode: requested.routingMode,
        dnsStrategy: requested.dnsStrategy,
        globalOutbound: value,
        appProxyMode: requested.appProxyMode ?? 'profile',
        appProxyBundles: (requested.appProxyBundles ?? []).slice()
      };
    } else if (!shared && (routing?.globalCandidates.length ?? 0) > 0) {
      return undefined;
    }
  }
  const current = shared ? member : (activePolicy?.globalOutbound || fallback);
  const enteringDedicated = policy.routingMode !== currentMode && routing?.globalSelection === 'dedicated';
  const selectMember = policy.routingMode === 'global' && policy.globalOutbound.length > 0 &&
    (policy.globalOutbound !== current || enteringDedicated);
  return { policy: policy, selectMember: selectMember };
}
