import { AppPolicy, isBundleName, MAX_APP_BUNDLES } from './TunnelPlan';

export type RoutingMode = 'rule' | 'global' | 'direct';

export type DnsStrategy = 'profile' | 'ipv4_only' | 'prefer_ipv4' | 'prefer_ipv6' | 'ipv6_only';

export type AppProxyMode = 'profile' | 'all' | 'except' | 'only';

export interface SessionPolicy {
  routingMode: RoutingMode;
  dnsStrategy: DnsStrategy;
  globalOutbound: string;
  appProxyMode?: AppProxyMode;
  appProxyBundles?: string[];
}

export const DEFAULT_SESSION_POLICY: SessionPolicy = {
  routingMode: 'rule',
  dnsStrategy: 'profile',
  globalOutbound: '',
  appProxyMode: 'profile',
  appProxyBundles: []
};

// Shared selections are visible on Nodes and may restore a cached member.
// Dedicated selections belong to the global mode alone. 'none' has no writable group.
export type GlobalSelection = 'shared' | 'dedicated' | 'none';

export interface ProfileRoutingCapabilities {
  /** Validated application scope before local overrides. Missing when analysis failed. */
  profileApps?: AppPolicy;
  ruleSupported: boolean;
  globalSupported: boolean;
  globalReason: string;
  globalCandidates: string[];
  defaultGlobalOutbound: string;
  globalSelectorTag: string;
  globalSelection: GlobalSelection;
  directSupported: boolean;
  directReason: string;
  dnsStrategySupported: boolean;
  dnsReason: string;
}

const ROUTING_MODES: string[] = ['rule', 'global', 'direct'];
const DNS_STRATEGIES: string[] = ['profile', 'ipv4_only', 'prefer_ipv4', 'prefer_ipv6', 'ipv6_only'];
const APP_PROXY_MODES: string[] = ['profile', 'all', 'except', 'only'];
const MAX_OUTBOUND_TAG_LENGTH = 256;

export function validRoutingMode(value: unknown): boolean {
  return typeof value === 'string' && ROUTING_MODES.indexOf(value) >= 0;
}

export function validDnsStrategy(value: unknown): boolean {
  return typeof value === 'string' && DNS_STRATEGIES.indexOf(value) >= 0;
}

export function validAppProxyMode(value: unknown): boolean {
  return typeof value === 'string' && APP_PROXY_MODES.indexOf(value) >= 0;
}

export function sanitizeAppProxyBundles(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_APP_BUNDLES; i++) {
    const item = raw[i];
    if (typeof item !== 'string') {
      continue;
    }
    const trimmed = item.trim();
    if (!isBundleName(trimmed) || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function validAppProxyBundleArray(raw: unknown): boolean {
  if (!Array.isArray(raw) || raw.length > MAX_APP_BUNDLES) {
    return false;
  }
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'string' || !isBundleName(item) || seen.has(item)) {
      return false;
    }
    seen.add(item);
  }
  return true;
}

// Without a core write, only an explicit global choice overrides the live member in the snapshot.
export function policyAfterChange(requested: SessionPolicy, unchangedMember?: string): SessionPolicy {
  if (unchangedMember !== undefined && (requested.routingMode !== 'global' || !requested.globalOutbound)) {
    return { ...requested, globalOutbound: unchangedMember };
  }
  return { ...requested };
}

export function sameAppProxyPolicy(a: SessionPolicy, b: SessionPolicy): boolean {
  const modeA: AppProxyMode = a.appProxyMode ?? 'profile';
  const modeB: AppProxyMode = b.appProxyMode ?? 'profile';
  if (modeA !== modeB) {
    return false;
  }
  if (modeA === 'profile' || modeA === 'all') {
    return true;
  }
  const listA = (a.appProxyBundles ?? []).slice().sort();
  const listB = (b.appProxyBundles ?? []).slice().sort();
  if (listA.length !== listB.length) {
    return false;
  }
  for (let i = 0; i < listA.length; i++) {
    if (listA[i] !== listB[i]) {
      return false;
    }
  }
  return true;
}

export function validSessionPolicy(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const policy = value as SessionPolicy;
  const keys = Object.keys(policy);
  if (keys.indexOf('routingMode') < 0 || keys.indexOf('dnsStrategy') < 0 ||
    keys.indexOf('globalOutbound') < 0) {
    return false;
  }
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k !== 'routingMode' && k !== 'dnsStrategy' && k !== 'globalOutbound' &&
      k !== 'appProxyMode' && k !== 'appProxyBundles') {
      return false;
    }
  }
  if (!validRoutingMode(policy.routingMode) || !validDnsStrategy(policy.dnsStrategy)) {
    return false;
  }
  if (typeof policy.globalOutbound !== 'string' || policy.globalOutbound.length > MAX_OUTBOUND_TAG_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(policy.globalOutbound)) {
    return false;
  }
  if (policy.appProxyMode !== undefined && !validAppProxyMode(policy.appProxyMode)) {
    return false;
  }
  if (policy.appProxyBundles !== undefined && !validAppProxyBundleArray(policy.appProxyBundles)) {
    return false;
  }
  const effectiveAppMode: AppProxyMode = policy.appProxyMode ?? 'profile';
  if ((effectiveAppMode === 'profile' || effectiveAppMode === 'all') &&
    policy.appProxyBundles !== undefined && policy.appProxyBundles.length > 0) {
    return false;
  }
  return true;
}

export function normalizeSessionPolicy(policy?: Partial<SessionPolicy>): SessionPolicy {
  const appProxyMode: AppProxyMode = policy !== undefined && validAppProxyMode(policy.appProxyMode) ?
    (policy.appProxyMode as AppProxyMode) : 'profile';
  const appProxyBundles: string[] = (appProxyMode === 'except' || appProxyMode === 'only') &&
    policy !== undefined ? sanitizeAppProxyBundles(policy.appProxyBundles) : [];
  return {
    routingMode: policy !== undefined && validRoutingMode(policy.routingMode) ?
      (policy.routingMode as RoutingMode) : DEFAULT_SESSION_POLICY.routingMode,
    dnsStrategy: policy !== undefined && validDnsStrategy(policy.dnsStrategy) ?
      (policy.dnsStrategy as DnsStrategy) : DEFAULT_SESSION_POLICY.dnsStrategy,
    globalOutbound: policy !== undefined && typeof policy.globalOutbound === 'string' ?
      policy.globalOutbound : DEFAULT_SESSION_POLICY.globalOutbound,
    appProxyMode: appProxyMode,
    appProxyBundles: appProxyBundles
  };
}
