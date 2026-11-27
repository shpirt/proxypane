import { AppPolicy, checkTunnelPlan, isBundleName, MAX_APP_BUNDLES, TunnelPlan, utf8Length } from '@proxypane/contract';

/** sing-box profile derivation (docs/architecture.md, CoreAdapter start and TunnelPlan).
 * A profile is a sing-box JSON configuration. Derivation runs without network access and yields
 * the TunnelPlan the platform creates plus the configuration the core receives. Everything the
 * platform owns (the TUN interface, its routes and DNS, socket binding and protection) is set
 * here; profile fields that would contradict it are refused, never dropped silently. Fields this
 * adapter overrides are reported as notes. The core still validates the result when it starts.
 */
export const SING_BOX_FAMILY = 'sing-box';
export const SING_BOX_DIALECT = 'sing-box-json';
// Matches the native bridge's configuration limit (native/bridge/session).
export const MAX_CONFIG_BYTES = 1024 * 1024;

const TUN_TAG = 'tun-in';
const MTU = 1400;
// The system stack answers from the next address of each prefix (evidence 2026-09-29-singbox-direct).
const TUN4 = '172.19.0.1';
const TUN6 = 'fdfe:dcba:9876::1';
const VPN_DNS = '172.19.0.2';

// Tun fields the platform owns; a profile value is replaced and reported.
const TUN_OVERRIDDEN = ['address', 'mtu', 'auto_route', 'strict_route', 'stack', 'interface_name', 'dns_mode'];
// Dial options refused wherever they appear (outbounds, endpoints, DNS servers, ntp, route rule actions,
// nested dialers such as TLS or shadowtls handshakes). With a binding set, the pinned sing-box drops the
// interface control that carries per-socket protection (common/dialer/default.go). The others need
// privileges or helpers an app does not have: routing_mark (SO_MARK, CAP_NET_ADMIN), netns (setns),
// protect_path (an Android VPN service socket).
const DIAL_REFUSED = ['bind_interface', 'inet4_bind_address', 'inet6_bind_address', 'routing_mark', 'netns',
  'protect_path'];
// Route options owned by the platform.
const ROUTE_REFUSED = ['default_interface', 'default_mark', 'override_android_vpn'];
// DNS server types not supported: dhcp and mdns query through a named interface, and so does local
// for local-zone names: the pinned core hands `*.local` and link-local reverse names to a raw mDNS
// transport whose sockets are only bound to each interface, never protected
// (dns/transport/local/local.go ExchangeAsync, dns/transport/mdns). Its other queries would use the
// protected dialer, but the server type cannot be accepted for some names only.
const DNS_REFUSED = ['local', 'dhcp', 'mdns'];
// Tun app lists map to the platform's VpnConfig lists; values are HarmonyOS bundle names.
const APP_LISTS = ['include_package', 'exclude_package'];
const CACHE_FILE_ALLOWED = ['enabled', 'store_fakeip', 'store_rdrc', 'rdrc_timeout', 'store_dns'];
const LOG_ALLOWED = ['disabled', 'level', 'timestamp'];
const TUN_KNOWN_REFUSED = [
  'include_uid', 'exclude_uid', 'include_uid_range', 'exclude_uid_range', 'include_android_user',
  'route_address', 'route_exclude_address', 'route_address_set', 'route_exclude_address_set',
  'auto_redirect', 'endpoint_independent_nat', 'udp_timeout', 'gso', 'platform',
  'sniff', 'sniff_override_destination', 'domain_strategy'
];
const EXPERIMENTAL_KNOWN_REFUSED = ['clash_api', 'v2ray_api'];
const CACHE_FILE_KNOWN_REFUSED = ['path'];
const LOG_KNOWN_REFUSED = ['output'];
const KNOWN_STRUCTURAL_KEYS = [
  'log', 'dns', 'ntp', 'certificate', 'endpoints', 'inbounds', 'outbounds', 'route',
  'experimental', 'services', 'servers', 'rules', 'rule_set', 'geoip', 'geosite',
  'cache_file', 'tls', 'reality', 'utls', 'ech', 'acme', 'transport', 'multiplex',
  'dialer', 'control_dialer', 'handshake', 'handshake_for_server_name', 'headers',
  'users', 'peers', 'brutal', 'obfs', 'udp_over_tcp', 'wireguard', 'tailscale',
  'client', 'server'
];
const KNOWN_PATH_LEAF_KEYS = [
  'output', 'certificate_path', 'key_path', 'client_certificate_path', 'client_key_path',
  'config_path', 'cache_path', 'binary_path', 'data_directory_path', 'store_path',
  'public_key_path', 'private_key_path', 'credentials_path', 'ech_config_path',
  'ca_path', 'root_ca_path'
];

function safeSegment(key: string): string {
  return KNOWN_STRUCTURAL_KEYS.indexOf(key) >= 0 ? key : 'unknown_field';
}

function safePathLeaf(key: string): string {
  return KNOWN_PATH_LEAF_KEYS.indexOf(key) >= 0 ? key : 'unknown_path';
}

export class DerivationError extends Error {
  /** Diagnostic code: '<kind>:<json path>'; never contains profile values. */
  readonly code: string;

  constructor(code: string) {
    const safe = code.replace(/[\s\u0000-\u001f\u007f]/g, '_').slice(0, 96);
    super(safe);
    this.code = safe;
  }
}

export interface SingBoxDerivation {
  plan: TunnelPlan;
  config: string;
  /** Codes of profile fields replaced by platform-owned values, e.g. 'overridden:inbounds[0].auto_route'. */
  notes: string[];
}

type Json = null | boolean | number | string | Json[] | JsonObject;
interface JsonObject {
  [key: string]: Json;
}

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function objectAt(parent: JsonObject, key: string, path: string): JsonObject | undefined {
  const value = parent[key];
  if (value === undefined) {
    return undefined;
  }
  if (!isObject(value)) {
    throw new DerivationError(`invalid:${path}`);
  }
  return value;
}

function arrayAt(parent: JsonObject, key: string, path: string): Json[] {
  const value = parent[key];
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new DerivationError(`invalid:${path}`);
  }
  return value;
}

function escapes(item: Json): boolean {
  return typeof item === 'string' &&
    (item.startsWith('/') || item.startsWith('~') || item.split(/[\\/]/).indexOf('..') >= 0);
}

/** A file path value (string or list of strings) must stay inside the session directory. */
function checkFile(value: Json | undefined, path: string): void {
  if (escapes(value ?? null)) {
    throw new DerivationError(`unsupported_path:${path}`);
  }
  if (Array.isArray(value)) {
    value.forEach((item: Json, index: number) => {
      if (escapes(item)) {
        throw new DerivationError(`unsupported_path:${path}[${index}]`);
      }
    });
  }
}

/** File-type keys anywhere: '*_path' (certificates, keys) and 'output'. A bare 'path' is a file only
 * in known places (checkFilePaths); elsewhere it is a URL path (ws, httpupgrade, http, DoH). */
function checkPaths(value: Json, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item: Json, index: number) => checkPaths(item, `${path}[${index}]`));
    return;
  }
  if (!isObject(value)) {
    return;
  }
  Object.keys(value).forEach((key: string) => {
    const child = value[key];
    if (key.endsWith('_path') || key === 'output') {
      checkFile(child, `${path}.${safePathLeaf(key)}`);
    }
    const childPath = `${path}.${safeSegment(key)}`;
    checkPaths(child, childPath);
  });
}

/** The places where 'path' names a file: rule sets, geoip/geosite databases and hosts DNS servers. */
function checkFilePaths(root: JsonObject): void {
  const route = root['route'];
  if (isObject(route)) {
    const ruleSets = route['rule_set'];
    if (Array.isArray(ruleSets)) {
      ruleSets.forEach((ruleSet: Json, index: number) => {
        if (isObject(ruleSet)) {
          checkFile(ruleSet['path'], `$.route.rule_set[${index}].path`);
        }
      });
    }
    ['geoip', 'geosite'].forEach((key: string) => {
      const database = route[key];
      if (isObject(database)) {
        checkFile(database['path'], `$.route.${key}.path`);
      }
    });
  }
  const dns = root['dns'];
  const servers = isObject(dns) ? dns['servers'] : undefined;
  if (Array.isArray(servers)) {
    servers.forEach((server: Json, index: number) => {
      if (isObject(server) && server['type'] === 'hosts') {
        checkFile(server['path'], `$.dns.servers[${index}].path`);
      }
    });
  }
}

/** Refuses DIAL_REFUSED keys at any depth; their meaning does not depend on where they appear. */
function checkDial(value: Json, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item: Json, index: number) => checkDial(item, `${path}[${index}]`));
    return;
  }
  if (!isObject(value)) {
    return;
  }
  Object.keys(value).forEach((key: string) => {
    if (DIAL_REFUSED.indexOf(key) >= 0) {
      throw new DerivationError(`unsupported:${path.length === 0 ? key : `${path}.${key}`}`);
    }
    const seg = safeSegment(key);
    const childPath = path.length === 0 ? seg : `${path}.${seg}`;
    checkDial(value[key], childPath);
  });
}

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
  return Array.from(new Set<string>(list as string[]));
}

interface InboundResult {
  tag: string;
  apps: AppPolicy;
}

function deriveInbound(root: JsonObject, notes: string[]): InboundResult {
  const inbounds = arrayAt(root, 'inbounds', 'inbounds');
  if (inbounds.length > 1) {
    throw new DerivationError('unsupported:inbounds');
  }
  let tag = TUN_TAG;
  let apps: AppPolicy = { mode: 'all', bundles: [] };
  if (inbounds.length === 1) {
    const inbound = inbounds[0];
    if (!isObject(inbound) || inbound['type'] !== 'tun') {
      // Any other inbound is a listener; the package opens none (docs/architecture.md).
      throw new DerivationError('unsupported:inbounds[0].type');
    }
    Object.keys(inbound).forEach((key: string) => {
      if (key === 'type') {
        return;
      }
      if (key === 'tag') {
        const value = inbound[key];
        if (typeof value !== 'string' || value.length === 0 || value.length > 64) {
          throw new DerivationError('invalid:inbounds[0].tag');
        }
        tag = value;
      } else if (TUN_OVERRIDDEN.indexOf(key) >= 0) {
        notes.push(`overridden:inbounds[0].${key}`);
      } else if (APP_LISTS.indexOf(key) >= 0) {
        if (apps.mode !== 'all') {
          // VpnConfig cannot carry trusted and blocked applications together.
          throw new DerivationError('unsupported:inbounds[0].include_package+exclude_package');
        }
        apps = { mode: key === 'include_package' ? 'only' : 'except',
          bundles: appList(inbound[key], `inbounds[0].${key}`) };
        notes.push(`note:inbounds[0].${key}_as_harmony_bundle_names`);
      } else {
        const label = TUN_KNOWN_REFUSED.indexOf(key) >= 0 ? key : 'unknown_field';
        throw new DerivationError(`unsupported:inbounds[0].${label}`);
      }
    });
  }
  const tun: JsonObject = {
    type: 'tun', tag: tag, address: [`${TUN4}/30`, `${TUN6}/126`], mtu: MTU, stack: 'system', dns_mode: 'disabled'
  };
  root['inbounds'] = [tun];
  return { tag: tag, apps: apps };
}

function checkDns(root: JsonObject): void {
  const dns = objectAt(root, 'dns', 'dns');
  const servers = dns === undefined ? [] : arrayAt(dns, 'servers', 'dns.servers');
  if (servers.length === 0) {
    // Without servers the core falls back to the system resolver, which the platform cannot protect.
    throw new DerivationError('missing:dns.servers');
  }
  servers.forEach((server: Json, index: number) => {
    const path = `dns.servers[${index}]`;
    if (!isObject(server)) {
      throw new DerivationError(`invalid:${path}`);
    }
    const type = server['type'];
    // A server without a type is the legacy format, which the pinned core no longer accepts
    // (option/dns.go); refusing it here keeps the failure at import instead of at start.
    if (typeof type !== 'string' || type.length === 0 || type === 'legacy' || DNS_REFUSED.indexOf(type) >= 0) {
      throw new DerivationError(`unsupported:${path}.type`);
    }
  });
}

function deriveRoute(root: JsonObject, tunTag: string, notes: string[]): void {
  const route = objectAt(root, 'route', 'route') ?? {};
  ROUTE_REFUSED.forEach((key: string) => {
    if (route[key] !== undefined) {
      throw new DerivationError(`unsupported:route.${key}`);
    }
  });
  if (route['auto_detect_interface'] === false) {
    // The platform's per-socket protection is reached through interface control.
    throw new DerivationError('unsupported:route.auto_detect_interface');
  }
  route['auto_detect_interface'] = true;
  const rules = arrayAt(route, 'rules', 'route.rules');
  // The VPN DNS address is answered by the core; this rule precedes every profile rule.
  const hijack: JsonObject = { inbound: [tunTag], ip_cidr: [`${VPN_DNS}/32`], port: [53], action: 'hijack-dns' };
  route['rules'] = [hijack as Json].concat(rules);
  root['route'] = route;
  if (rules.length === 0 && route['final'] === undefined) {
    notes.push('default:route.final');
  }
}

function checkExperimental(root: JsonObject): void {
  const experimental = objectAt(root, 'experimental', 'experimental');
  if (experimental === undefined) {
    return;
  }
  Object.keys(experimental).forEach((key: string) => {
    if (key !== 'cache_file') {
      // clash_api and v2ray_api open control listeners; unknown keys never echo into diagnostics.
      const label = EXPERIMENTAL_KNOWN_REFUSED.indexOf(key) >= 0 ? key : 'unknown_field';
      throw new DerivationError(`unsupported:experimental.${label}`);
    }
  });
  const cache = objectAt(experimental, 'cache_file', 'experimental.cache_file');
  if (cache !== undefined) {
    Object.keys(cache).forEach((key: string) => {
      if (CACHE_FILE_ALLOWED.indexOf(key) < 0) {
        const label = CACHE_FILE_KNOWN_REFUSED.indexOf(key) >= 0 ? key : 'unknown_field';
        throw new DerivationError(`unsupported:experimental.cache_file.${label}`);
      }
    });
  }
}

function checkLog(root: JsonObject): void {
  const log = objectAt(root, 'log', 'log');
  if (log !== undefined) {
    Object.keys(log).forEach((key: string) => {
      if (LOG_ALLOWED.indexOf(key) < 0) {
        const label = LOG_KNOWN_REFUSED.indexOf(key) >= 0 ? key : 'unknown_field';
        throw new DerivationError(`unsupported:log.${label}`);
      }
    });
  }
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

/** Throws DerivationError for anything the platform cannot honour or the input cannot be read as. */
export function deriveSingBox(body: string): SingBoxDerivation {
  if (utf8Length(body) > MAX_CONFIG_BYTES) {
    throw new DerivationError('too_large:profile');
  }
  let parsed: Json;
  try {
    parsed = JSON.parse(body) as Json;
  } catch (error) {
    throw new DerivationError('invalid:json');
  }
  if (!isObject(parsed)) {
    throw new DerivationError('invalid:root');
  }
  const root = parsed;
  if (root['services'] !== undefined) {
    throw new DerivationError('unsupported:services');
  }
  checkPaths(root, '$');
  checkFilePaths(root);
  checkDial(root, '');
  checkLog(root);
  checkExperimental(root);
  const notes: string[] = [];
  checkDns(root);
  arrayAt(root, 'outbounds', 'outbounds').forEach((outbound: Json, index: number) => {
    if (!isObject(outbound)) {
      throw new DerivationError(`invalid:outbounds[${index}]`);
    }
  });
  arrayAt(root, 'endpoints', 'endpoints').forEach((endpoint: Json, index: number) => {
    if (!isObject(endpoint)) {
      throw new DerivationError(`invalid:endpoints[${index}]`);
    }
  });
  const inbound = deriveInbound(root, notes);
  deriveRoute(root, inbound.tag, notes);
  const config = JSON.stringify(root);
  if (utf8Length(config) > MAX_CONFIG_BYTES) {
    throw new DerivationError('too_large:config');
  }
  const plan = singBoxTunnelPlan(inbound.apps);
  checkTunnelPlan(plan);
  return { plan: plan, config: config, notes: notes };
}
