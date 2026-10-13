import { vpnExtension } from '@kit.NetworkKit';
import { checkTunnelPlan, IpPrefix, isIpv4, TunnelPlan } from '@proxypane/contract';

const FAMILY_IPV4 = 1;
const FAMILY_IPV6 = 2;

function family(address: string): number {
  return isIpv4(address) ? FAMILY_IPV4 : FAMILY_IPV6;
}

function linkAddress(prefix: IpPrefix): vpnExtension.LinkAddress {
  return { address: { address: prefix.address, family: family(prefix.address) }, prefixLength: prefix.prefixLength };
}

function route(prefix: IpPrefix): vpnExtension.RouteInfo {
  const ipv4 = isIpv4(prefix.address);
  return {
    interface: 'vpn-tun',
    destination: linkAddress(prefix),
    // IPv6: never '::'. The kernel rejects an unspecified IPv6 next hop (EINVAL) while the platform
    // still reports the route; the platform's own IPv6 VPN default route uses 'fe80::' (ADR 0008).
    gateway: ipv4 ? { address: '0.0.0.0', family: FAMILY_IPV4 } : { address: 'fe80::', family: FAMILY_IPV6 },
    hasGateway: false,
    isDefaultRoute: prefix.prefixLength === 0
  };
}

/** Maps a checked TunnelPlan one to one; nothing is added, dropped or defaulted. Both stacks are
 * claimed. The app policy becomes trustedApplications ('only') or blockedApplications ('except');
 * the platform does not accept both, and 'all' sets neither.
 */
export function toVpnConfig(plan: TunnelPlan): vpnExtension.VpnConfig {
  checkTunnelPlan(plan);
  const config: vpnExtension.VpnConfig = {
    addresses: [linkAddress(plan.ipv4), linkAddress(plan.ipv6)],
    routes: plan.routes.map((prefix: IpPrefix) => route(prefix)),
    dnsAddresses: plan.dnsServers.slice(),
    mtu: plan.mtu,
    isIPv4Accepted: true,
    isIPv6Accepted: true,
    isInternal: false,
    isBlocking: false
  };
  if (plan.apps.mode === 'only') {
    config.trustedApplications = plan.apps.bundles.slice();
  } else if (plan.apps.mode === 'except') {
    config.blockedApplications = plan.apps.bundles.slice();
  }
  return config;
}
