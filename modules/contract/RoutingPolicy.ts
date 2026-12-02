export type RoutingMode = 'rule' | 'global' | 'direct';

export type DnsStrategy = 'profile' | 'ipv4_only' | 'prefer_ipv4' | 'prefer_ipv6' | 'ipv6_only';

export interface SessionPolicy {
  routingMode: RoutingMode;
  dnsStrategy: DnsStrategy;
  globalOutbound: string;
}

export const DEFAULT_SESSION_POLICY: SessionPolicy = {
  routingMode: 'rule',
  dnsStrategy: 'profile',
  globalOutbound: ''
};

export interface ProfileRoutingCapabilities {
  ruleSupported: boolean;
  globalSupported: boolean;
  globalReason: string;
  globalCandidates: string[];
  defaultGlobalOutbound: string;
  globalSelectorTag: string;
  globalSelectorInternal: boolean;
  directSupported: boolean;
  directReason: string;
  dnsStrategySupported: boolean;
  dnsReason: string;
}

const ROUTING_MODES: string[] = ['rule', 'global', 'direct'];
const DNS_STRATEGIES: string[] = ['profile', 'ipv4_only', 'prefer_ipv4', 'prefer_ipv6', 'ipv6_only'];
const MAX_OUTBOUND_TAG_LENGTH = 256;

export function validRoutingMode(value: unknown): boolean {
  return typeof value === 'string' && ROUTING_MODES.indexOf(value) >= 0;
}

export function validDnsStrategy(value: unknown): boolean {
  return typeof value === 'string' && DNS_STRATEGIES.indexOf(value) >= 0;
}

export function validSessionPolicy(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const policy = value as SessionPolicy;
  const keys = Object.keys(policy);
  if (keys.length !== 3 || keys.indexOf('routingMode') < 0 || keys.indexOf('dnsStrategy') < 0 ||
    keys.indexOf('globalOutbound') < 0) {
    return false;
  }
  if (!validRoutingMode(policy.routingMode) || !validDnsStrategy(policy.dnsStrategy)) {
    return false;
  }
  if (typeof policy.globalOutbound !== 'string' || policy.globalOutbound.length > MAX_OUTBOUND_TAG_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(policy.globalOutbound)) {
    return false;
  }
  return true;
}

export function normalizeSessionPolicy(policy?: Partial<SessionPolicy>): SessionPolicy {
  return {
    routingMode: policy !== undefined && validRoutingMode(policy.routingMode) ?
      (policy.routingMode as RoutingMode) : DEFAULT_SESSION_POLICY.routingMode,
    dnsStrategy: policy !== undefined && validDnsStrategy(policy.dnsStrategy) ?
      (policy.dnsStrategy as DnsStrategy) : DEFAULT_SESSION_POLICY.dnsStrategy,
    globalOutbound: policy !== undefined && typeof policy.globalOutbound === 'string' ?
      policy.globalOutbound : DEFAULT_SESSION_POLICY.globalOutbound
  };
}
