import { DerivationError, Json, JsonObject, isObject, arrayAt } from './ProfileSchema';
import { AppPolicy, isBundleName, MAX_APP_BUNDLES, TunnelPlan } from '@proxypane/contract';

const TUN_TAG = 'tun-in';
const MTU = 1400;
// The system stack answers from the next address of each prefix (evidence 2026-09-29-singbox-direct).
const TUN4 = '172.19.0.1';
const TUN6 = 'fdfe:dcba:9876::1';
export const VPN_DNS = '172.19.0.2';

// Tun fields the platform owns; a profile value is replaced and reported.
const TUN_OVERRIDDEN = ['address', 'mtu', 'auto_route', 'strict_route', 'stack', 'interface_name', 'dns_mode'];

// Tun app lists map to the platform's VpnConfig lists; values are HarmonyOS bundle names.
const APP_LISTS = ['include_package', 'exclude_package'];

const TUN_KNOWN_IGNORED = [
  'include_uid', 'exclude_uid', 'include_uid_range', 'exclude_uid_range', 'include_android_user',
  'route_address', 'route_exclude_address', 'route_address_set', 'route_exclude_address_set',
  'auto_redirect', 'endpoint_independent_nat', 'udp_timeout', 'gso', 'platform',
  'sniff', 'sniff_override_destination', 'domain_strategy'
];

function appList(value: Json, path: string): string[] {
  // sing-box accepts a single string or a list.
  const list = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_APP_BUNDLES) {
    throw new DerivationError(`invalid:${path}`);
  }
  list.forEach((item: Json, index: number) => {
    if (typeof item !== 'string' || !isBundleName(item)) {
      throw new DerivationError(`invalid:${path}[${index}]`);
    }
  });
  return Array.from(new Set<string>(list as string[])).sort();
}

interface InboundResult {
  tag: string;
  apps: AppPolicy;
}

export function deriveInbound(root: JsonObject, notes: string[]): InboundResult {
  const inbounds = arrayAt(root, 'inbounds', 'inbounds');
  let tag = TUN_TAG;
  let apps: AppPolicy = { mode: 'all', bundles: [] };
  let tunPicked = false;
  inbounds.forEach((inbound: Json, index: number) => {
    if (!isObject(inbound)) {
      throw new DerivationError(`invalid:inbounds[${index}]`);
    }
    if (inbound['type'] !== 'tun') {
      // Any other inbound is a listener; the package opens none (docs/architecture.md).
      notes.push(`ignored:inbounds[${index}].non_tun`);
      return;
    }
    if (tunPicked) {
      notes.push(`ignored:inbounds[${index}].extra_tun`);
      return;
    }
    tunPicked = true;
    Object.keys(inbound).forEach((key: string) => {
      if (key === 'type') {
        return;
      }
      if (key === 'tag') {
        const value = inbound[key];
        if (typeof value !== 'string' || value.length === 0 || value.length > 64) {
          throw new DerivationError(`invalid:inbounds[${index}].tag`);
        }
        tag = value;
      } else if (TUN_OVERRIDDEN.indexOf(key) >= 0) {
        notes.push(`overridden:inbounds[${index}].${key}`);
      } else if (APP_LISTS.indexOf(key) >= 0) {
        if (apps.mode !== 'all') {
          // VpnConfig cannot carry trusted and blocked applications together.
          throw new DerivationError(`unsupported:inbounds[${index}].include_package+exclude_package`);
        }
        apps = { mode: key === 'include_package' ? 'only' : 'except',
          bundles: appList(inbound[key], `inbounds[${index}].${key}`) };
        notes.push(`note:inbounds[${index}].${key}_as_harmony_bundle_names`);
      } else {
        const label = TUN_KNOWN_IGNORED.indexOf(key) >= 0 ? key : 'unknown_field';
        notes.push(`ignored:inbounds[${index}].${label}`);
      }
    });
  });
  const tun: JsonObject = {
    type: 'tun', tag: tag, address: [`${TUN4}/30`, `${TUN6}/126`], mtu: MTU, stack: 'system', dns_mode: 'disabled'
  };
  root['inbounds'] = [tun];
  return { tag: tag, apps: apps };
}

export function singBoxTunnelPlan(apps: AppPolicy = { mode: 'all', bundles: [] }): TunnelPlan {
  return {
    ipv4: { address: TUN4, prefixLength: 30 },
    ipv6: { address: TUN6, prefixLength: 126 },
    // Defaults for both families (ADR 0008), plus the TUN prefixes for the system stack's replies.
    routes: [
      { address: '0.0.0.0', prefixLength: 0 },
      { address: '::', prefixLength: 0 },
      { address: '172.19.0.0', prefixLength: 30 },
      { address: 'fdfe:dcba:9876::', prefixLength: 126 }
    ],
    dnsServers: [VPN_DNS],
    mtu: MTU,
    apps: { mode: apps.mode, bundles: apps.bundles.slice() }
  };
}
