/** A neutral description of the VPN interface one session needs (docs/architecture.md, TunnelPlan).
 * Derived by the core adapter from a validated profile; the platform adapter maps it one to one and
 * refuses anything it cannot honour. It always claims IPv6 (ADR 0008): an unclaimed stack bypasses
 * the VPN. Addresses are literal, canonical forms; no host names.
 */
export interface IpPrefix {
  address: string;
  prefixLength: number;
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
  if (!Number.isInteger(prefix.prefixLength) || prefix.prefixLength < 0) {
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
    !plan.dnsServers.every((server: string) => isIpv4(server) || isIpv6(server))) {
    fail('dns');
  }
  if (!Number.isInteger(plan.mtu) || plan.mtu < 1280 || plan.mtu > 9000) {
    fail('mtu');
  }
}
