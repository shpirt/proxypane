import { checkTunnelPlan, TunnelPlan, utf8Length } from '@proxypane/contract';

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
// DNS server types not supported in this build: dhcp and mdns query through a named interface; local
// reads the system image's fixed /etc/resolv.conf rather than the network's resolvers (its queries do go
// through the protected dialer); accepting it with a note is planned with the platform app lists.
const DNS_REFUSED = ['local', 'dhcp', 'mdns'];
const CACHE_FILE_ALLOWED = ['enabled', 'store_fakeip', 'store_rdrc', 'rdrc_timeout', 'store_dns'];
const LOG_ALLOWED = ['disabled', 'level', 'timestamp'];

export class DerivationError extends Error {
  /** Diagnostic code: '<kind>:<json path>'; never contains profile values. */
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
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
    const childPath = `${path}.${key}`;
    if (key.endsWith('_path') || key === 'output') {
      checkFile(child, childPath);
    }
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
    const childPath = path.length === 0 ? key : `${path}.${key}`;
    if (DIAL_REFUSED.indexOf(key) >= 0) {
      throw new DerivationError(`unsupported:${childPath}`);
    }
    checkDial(value[key], childPath);
  });
}

function deriveInbound(root: JsonObject, notes: string[]): string {
  const inbounds = arrayAt(root, 'inbounds', 'inbounds');
  if (inbounds.length > 1) {
    throw new DerivationError('unsupported:inbounds');
  }
  let tag = TUN_TAG;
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
      } else {
        throw new DerivationError(`unsupported:inbounds[0].${key}`);
      }
    });
  }
  const tun: JsonObject = {
    type: 'tun', tag: tag, address: [`${TUN4}/30`, `${TUN6}/126`], mtu: MTU, stack: 'system', dns_mode: 'disabled'
  };
  root['inbounds'] = [tun];
  return tag;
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
    const address = server['address'];
    if ((typeof type === 'string' && DNS_REFUSED.indexOf(type) >= 0) ||
      (typeof address === 'string' && (address === 'local' || address.startsWith('dhcp://')))) {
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
      // clash_api and v2ray_api open control listeners.
      throw new DerivationError(`unsupported:experimental.${key}`);
    }
  });
  const cache = objectAt(experimental, 'cache_file', 'experimental.cache_file');
  if (cache !== undefined) {
    Object.keys(cache).forEach((key: string) => {
      if (CACHE_FILE_ALLOWED.indexOf(key) < 0) {
        throw new DerivationError(`unsupported:experimental.cache_file.${key}`);
      }
    });
  }
}

function checkLog(root: JsonObject): void {
  const log = objectAt(root, 'log', 'log');
  if (log !== undefined) {
    Object.keys(log).forEach((key: string) => {
      if (LOG_ALLOWED.indexOf(key) < 0) {
        throw new DerivationError(`unsupported:log.${key}`);
      }
    });
  }
}

export function singBoxTunnelPlan(): TunnelPlan {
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
    mtu: MTU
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
  const notes: string[] = [];
  const tunTag = deriveInbound(root, notes);
  deriveRoute(root, tunTag, notes);
  const config = JSON.stringify(root);
  if (utf8Length(config) > MAX_CONFIG_BYTES) {
    throw new DerivationError('too_large:config');
  }
  const plan = singBoxTunnelPlan();
  checkTunnelPlan(plan);
  return { plan: plan, config: config, notes: notes };
}
