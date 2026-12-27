/** A neutral description of the VPN interface one session needs (docs/architecture.md, TunnelPlan).
 * Derived by the core adapter from a validated profile; the platform adapter maps it one to one and
 * refuses anything it cannot honour. It always claims IPv6 (ADR 0008): an unclaimed stack bypasses
 * the VPN. Addresses are literal, canonical forms; no host names.
 */
export interface IpPrefix {
  address: string;
  prefixLength: number;
}

/** Which applications' traffic the VPN carries (routes still apply). 'all': every app; 'only': just the
 * listed bundles; 'except': every app but the listed bundles. Values are HarmonyOS bundle names. */
export type AppMode = 'all' | 'only' | 'except';

export interface AppPolicy {
  mode: AppMode;
  /** Empty for 'all'; 1..MAX_APP_BUNDLES unique bundle names otherwise. */
  bundles: string[];
}

/** VpnConfig accepts at most 256 trusted or blocked bundle names from API 23 (js-apis-net-vpnextension). */
export const MAX_APP_BUNDLES = 256;
/** 'only' (trustedApplications) reserves one slot for the app's own bundle under MAX_APP_BUNDLES. */
export const MAX_ONLY_OTHER_APPS = MAX_APP_BUNDLES - 1;
// Bundle names: 7-128 characters, a letter first, dot-separated segments of letters, digits and '_'.
export const MIN_BUNDLE_LENGTH = 7;
export const MAX_BUNDLE_LENGTH = 128;
const BUNDLE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;

export function isBundleName(value: string): boolean {
  return value.length >= MIN_BUNDLE_LENGTH && value.length <= MAX_BUNDLE_LENGTH && BUNDLE.test(value);
}

export type AppPolicySelfIssue = '' | 'unsupported:apps.self_excluded' | 'unsupported:apps.limit_with_self';

/** Counts bundle entries other than the runtime app bundle. */
export function countOtherAppBundles(bundles: string[], selfBundle: string): number {
  let count = 0;
  for (let i = 0; i < bundles.length; i++) {
    if (bundles[i] !== selfBundle) {
      count++;
    }
  }
  return count;
}

/** Validates an effective AppPolicy against the runtime app bundle name. */
export function checkAppPolicyWithSelf(apps: AppPolicy, selfBundle: string): AppPolicySelfIssue {
  if (!isBundleName(selfBundle)) {
    throw new Error('invalid_self_bundle');
  }
  if (apps.mode === 'except' && apps.bundles.includes(selfBundle)) {
    return 'unsupported:apps.self_excluded';
  }
  if (apps.mode === 'only' && countOtherAppBundles(apps.bundles, selfBundle) > MAX_ONLY_OTHER_APPS) {
    return 'unsupported:apps.limit_with_self';
  }
  return '';
}

/** Returns trustedApplications for 'only' mode with selfBundle included and deduplicated. */
export function resolveTrustedBundles(bundles: string[], selfBundle: string): string[] {
  if (!isBundleName(selfBundle)) {
    throw new Error('invalid_self_bundle');
  }
  if (bundles.includes(selfBundle)) {
    return bundles.slice();
  }
  if (bundles.length > MAX_ONLY_OTHER_APPS) {
    throw new Error('unsupported:apps.limit_with_self');
  }
  return bundles.concat([selfBundle]);
}

export interface TunnelPlan {
  /** The TUN's own IPv4 address; the prefix must contain the next address (system stack). */
  ipv4: IpPrefix;
  /** The TUN's own IPv6 address, same rule as ipv4. */
  ipv6: IpPrefix;
  /** Destinations routed into the TUN. Must include 0.0.0.0/0 and ::/0. */
  routes: IpPrefix[];
  /** VPN DNS servers; inside the TUN prefixes so the core answers them. At least one. */
  dnsServers: string[];
  mtu: number;
  apps: AppPolicy;
}

const IPV4 = /^(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}$/;
// Lower-case hexadecimal groups with at most one '::'; no embedded IPv4, no zone.
const IPV6 = /^[0-9a-f:]{2,39}$/;

export function isIpv4(address: string): boolean {
  return IPV4.test(address);
}

export function isIpv6(address: string): boolean {
  if (!IPV6.test(address)) {
    return false;
  }
  const halves = address.split('::');
  if (halves.length > 2) {
    return false;
  }
  const groups = (part: string): string[] => part.length === 0 ? [] : part.split(':');
  const head = groups(halves[0]);
  const tail = halves.length === 2 ? groups(halves[1]) : [];
  const all = head.concat(tail);
  if (all.some((group: string) => group.length === 0 || group.length > 4)) {
    return false;
  }
  return halves.length === 2 ? all.length <= 7 : all.length === 8;
}

function validPrefix(prefix: IpPrefix): boolean {
  if (typeof prefix !== 'object' || prefix === null || typeof prefix.address !== 'string' ||
    !Number.isInteger(prefix.prefixLength) || prefix.prefixLength < 0) {
    return false;
  }
  return (isIpv4(prefix.address) && prefix.prefixLength <= 32) ||
    (isIpv6(prefix.address) && prefix.prefixLength <= 128);
}

/** Throws Error('invalid_tunnel_plan:<field>') for anything a platform adapter must not receive. */
export function checkTunnelPlan(plan: TunnelPlan): void {
  const fail = (field: string): never => {
    throw new Error(`invalid_tunnel_plan:${field}`);
  };
  if (!validPrefix(plan.ipv4) || !isIpv4(plan.ipv4.address) || plan.ipv4.prefixLength > 30) {
    fail('ipv4');
  }
  if (!validPrefix(plan.ipv6) || !isIpv6(plan.ipv6.address) || plan.ipv6.prefixLength > 126) {
    fail('ipv6');
  }
  if (!Array.isArray(plan.routes) || plan.routes.length === 0 || plan.routes.length > 64 ||
    !plan.routes.every(validPrefix)) {
    fail('routes');
  }
  const has = (address: string): boolean =>
    plan.routes.some((route: IpPrefix) => route.address === address && route.prefixLength === 0);
  if (!has('0.0.0.0') || !has('::')) {
    fail('routes_default');
  }
  if (!Array.isArray(plan.dnsServers) || plan.dnsServers.length === 0 || plan.dnsServers.length > 4 ||
    !plan.dnsServers.every((server: string) => typeof server === 'string' && (isIpv4(server) || isIpv6(server)))) {
    fail('dns');
  }
  if (!Number.isInteger(plan.mtu) || plan.mtu < 1280 || plan.mtu > 9000) {
    fail('mtu');
  }
  const apps = plan.apps;
  if (apps === undefined || apps === null || !Array.isArray(apps.bundles) ||
    (apps.mode === 'all' ? apps.bundles.length !== 0 :
      (apps.mode !== 'only' && apps.mode !== 'except') || apps.bundles.length === 0 ||
      apps.bundles.length > MAX_APP_BUNDLES ||
      !apps.bundles.every((bundle: string) => typeof bundle === 'string' && isBundleName(bundle)) ||
      new Set<string>(apps.bundles).size !== apps.bundles.length)) {
    fail('apps');
  }
}

export function sameTunnelPlan(a: TunnelPlan, b: TunnelPlan): boolean {
  if (a.mtu !== b.mtu ||
    a.ipv4.address !== b.ipv4.address || a.ipv4.prefixLength !== b.ipv4.prefixLength ||
    a.ipv6.address !== b.ipv6.address || a.ipv6.prefixLength !== b.ipv6.prefixLength ||
    a.apps.mode !== b.apps.mode ||
    a.apps.bundles.length !== b.apps.bundles.length ||
    a.routes.length !== b.routes.length ||
    a.dnsServers.length !== b.dnsServers.length) {
    return false;
  }
  for (let i = 0; i < a.routes.length; i++) {
    if (a.routes[i].address !== b.routes[i].address || a.routes[i].prefixLength !== b.routes[i].prefixLength) {
      return false;
    }
  }
  for (let i = 0; i < a.dnsServers.length; i++) {
    if (a.dnsServers[i] !== b.dnsServers[i]) {
      return false;
    }
  }
  const aBundles = new Set<string>(a.apps.bundles);
  const bBundles = new Set<string>(b.apps.bundles);
  if (aBundles.size !== bBundles.size) {
    return false;
  }
  for (const bundle of aBundles) {
    if (!bBundles.has(bundle)) {
      return false;
    }
  }
  return true;
}
