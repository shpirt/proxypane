import {
  AppPolicy, checkTunnelPlan, DEFAULT_SESSION_POLICY, GroupMember, isBundleName, MAX_APP_BUNDLES,
  MAX_GROUP_MEMBERS, MAX_GROUPS_LIMIT, NodeGroup, ProfileRoutingCapabilities, SessionPolicy, TunnelPlan,
  utf8Length, validSessionPolicy
} from '@proxypane/contract';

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
const TOP_LEVEL_ALLOWED = ['log', 'dns', 'inbounds', 'outbounds', 'endpoints', 'http_clients', 'route', 'experimental'];
const TUN_OVERRIDDEN = ['address', 'mtu', 'auto_route', 'strict_route', 'stack', 'interface_name', 'dns_mode'];
// Dial options refused wherever they appear (outbounds, endpoints, DNS servers, ntp, route rule actions,
// nested dialers such as TLS or shadowtls handshakes). With a binding set, the pinned sing-box drops the
// interface control that carries per-socket protection (common/dialer/default.go). The others need
// privileges or helpers an app does not have: routing_mark (SO_MARK, CAP_NET_ADMIN), netns (setns),
// protect_path (an Android VPN service socket).
const DIAL_REFUSED = ['bind_interface', 'inet4_bind_address', 'inet6_bind_address', 'routing_mark', 'netns',
  'protect_path'];
// Route options owned by the platform.
const ROUTE_REFUSED = ['default_interface', 'default_mark', 'override_android_vpn', 'dhcp_lease_files'];
// DNS server types not supported: dhcp and mdns query through a named interface without
// per-socket protection. type="local" is supported via harmonyLocalTransport (pp-box-4) over
// protected sockets using physical network DNS servers injected by HarmonyNetworkMonitor.
const DNS_REFUSED = ['dhcp', 'mdns'];
// Tun app lists map to the platform's VpnConfig lists; values are HarmonyOS bundle names.
const APP_LISTS = ['include_package', 'exclude_package'];
const CACHE_FILE_ALLOWED = ['enabled', 'store_fakeip', 'store_rdrc', 'rdrc_timeout', 'store_dns'];
const LOG_ALLOWED = ['disabled', 'level', 'timestamp'];
const TUN_KNOWN_IGNORED = [
  'include_uid', 'exclude_uid', 'include_uid_range', 'exclude_uid_range', 'include_android_user',
  'route_address', 'route_exclude_address', 'route_address_set', 'route_exclude_address_set',
  'auto_redirect', 'endpoint_independent_nat', 'udp_timeout', 'gso', 'platform',
  'sniff', 'sniff_override_destination', 'domain_strategy'
];
const EXPERIMENTAL_KNOWN_IGNORED = ['v2ray_api'];
const CLASH_API_KNOWN_IGNORED = [
  'external_controller', 'external_ui', 'external_ui_download_url', 'external_ui_download_detour',
  'secret', 'access_control_allow_origin', 'access_control_allow_private_network'
];
const CACHE_FILE_KNOWN_IGNORED = ['path'];
const LOG_KNOWN_IGNORED = ['output'];
const KNOWN_STRUCTURAL_KEYS = [
  'log', 'dns', 'ntp', 'certificate', 'endpoints', 'http_clients', 'inbounds', 'outbounds', 'route',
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
  'ca_path', 'root_ca_path',
  'data_directory', 'state_directory', 'taildrop_directory', 'mesh_psk_file'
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
  globalSelectorTag: string;
  nodeCount: number;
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
    (item.startsWith('/') || item.startsWith('~') || item.indexOf('$') >= 0 ||
      item.split(/[\\/]/).indexOf('..') >= 0);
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
    if (key.endsWith('_path') || key.endsWith('_directory') || key.endsWith('_file') ||
      key.endsWith('_files') || key === 'output') {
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
          checkFile(ruleSet['initial_path'], `$.route.rule_set[${index}].initial_path`);
          const tag = ruleSet['tag'];
          if (typeof tag === 'string') {
            ['path', 'initial_path'].forEach((field: string) => {
              const raw = ruleSet[field];
              if (typeof raw === 'string' && raw.indexOf('{tag}') >= 0) {
                checkFile(raw.split('{tag}').join(tag), `$.route.rule_set[${index}].${field}`);
              }
            });
          }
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
  return Array.from(new Set<string>(list as string[])).sort();
}

interface InboundResult {
  tag: string;
  apps: AppPolicy;
}

function deriveInbound(root: JsonObject, notes: string[]): InboundResult {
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

const NON_PROXY_TYPES = ['direct', 'block', 'dns'];

function collectOutboundClasses(root: JsonObject): {
  blockTags: Set<string>;
  directTags: string[];
  globalCandidates: string[];
  allTags: Set<string>;
} {
  const blockTags = new Set<string>();
  const directTags: string[] = [];
  const globalCandidates: string[] = [];
  const allTags = new Set<string>();
  const inspect = (items: Json[]): void => {
    items.forEach((item: Json) => {
      if (!isObject(item)) {
        return;
      }
      const tag = item['tag'];
      const type = item['type'];
      if (typeof tag !== 'string' || tag.length === 0) {
        return;
      }
      allTags.add(tag);
      if (type === 'block') {
        blockTags.add(tag);
      } else if (type === 'direct') {
        if (directTags.indexOf(tag) < 0) {
          directTags.push(tag);
        }
      } else if (typeof type === 'string' && type.length > 0 && NON_PROXY_TYPES.indexOf(type) < 0) {
        if (globalCandidates.indexOf(tag) < 0) {
          globalCandidates.push(tag);
        }
      }
    });
  };
  inspect(arrayAt(root, 'outbounds', 'outbounds'));
  inspect(arrayAt(root, 'endpoints', 'endpoints'));
  return { blockTags: blockTags, directTags: directTags, globalCandidates: globalCandidates, allTags: allTags };
}

function isPreservedRule(rule: Json, blockTags: Set<string>): boolean {
  if (!isObject(rule)) {
    return false;
  }
  const action = rule['action'];
  if (action === 'hijack-dns' || action === 'reject' || action === 'sniff' || action === 'resolve') {
    return true;
  }
  const outbound = rule['outbound'];
  if (typeof outbound === 'string' && blockTags.has(outbound)) {
    return true;
  }
  const protocol = rule['protocol'];
  if (protocol === 'dns' || (Array.isArray(protocol) && protocol.indexOf('dns') >= 0)) {
    return true;
  }
  const port = rule['port'];
  if (port === 53 || (Array.isArray(port) && port.length === 1 && port[0] === 53)) {
    return true;
  }
  return false;
}

function resolveGlobalOutbound(route: JsonObject, globalCandidates: string[], requested: string): string {
  if (requested.length > 0) {
    if (globalCandidates.indexOf(requested) < 0) {
      throw new DerivationError('unsupported:policy.global_outbound');
    }
    return requested;
  }
  const routeFinal = route['final'];
  if (typeof routeFinal === 'string' && globalCandidates.indexOf(routeFinal) >= 0) {
    return routeFinal;
  }
  if (globalCandidates.length === 1) {
    return globalCandidates[0];
  }
  if (globalCandidates.length === 0) {
    throw new DerivationError('unsupported:policy.global_no_proxy');
  }
  throw new DerivationError('unsupported:policy.global_ambiguous');
}

function resolveGlobalSelectorTag(allTags: Set<string>): string {
  let tag = '__pp_global__';
  let suffix = 1;
  while (allTags.has(tag)) {
    tag = `__pp_global___${suffix++}`;
  }
  return tag;
}

function countProxyNodes(root: JsonObject): number {
  const outbounds = root['outbounds'];
  if (!Array.isArray(outbounds)) {
    return 0;
  }
  let count = 0;
  for (let i = 0; i < outbounds.length; i++) {
    const item = outbounds[i];
    if (!isObject(item)) {
      continue;
    }
    const type = item['type'];
    if (typeof type === 'string' && NON_PROXY_TYPES.indexOf(type) < 0 &&
      type !== 'selector' && type !== 'urltest') {
      count++;
    }
  }
  return count;
}

function resolveDirectOutbound(root: JsonObject, directTags: string[], allTags: Set<string>,
  notes: string[], emitNote: boolean): string {
  if (directTags.indexOf('direct') >= 0) {
    return 'direct';
  }
  if (directTags.length > 0) {
    return directTags[0];
  }
  let tag = '__pp_direct';
  let suffix = 1;
  while (allTags.has(tag)) {
    tag = `__pp_direct_${suffix++}`;
  }
  const outbounds = arrayAt(root, 'outbounds', 'outbounds').slice();
  outbounds.push({ type: 'direct', tag: tag });
  root['outbounds'] = outbounds;
  if (emitNote) {
    notes.push('note:policy.direct_synthesized');
  }
  return tag;
}

function copyObject(src: JsonObject): JsonObject {
  const out: JsonObject = {};
  Object.keys(src).forEach((k: string) => {
    out[k] = src[k];
  });
  return out;
}

function hasExplicitClashMode(rules: Json[]): boolean {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!isObject(rule)) {
      continue;
    }
    const mode = rule['clash_mode'];
    if (typeof mode === 'string' && mode.length > 0) {
      return true;
    }
    if (rule['type'] === 'logical' && Array.isArray(rule['rules']) && hasExplicitClashMode(rule['rules'] as Json[])) {
      return true;
    }
  }
  return false;
}

function findExplicitModeName(rules: Json[], target: string): string {
  const lower = target.toLowerCase();
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!isObject(rule)) {
      continue;
    }
    const mode = rule['clash_mode'];
    if (typeof mode === 'string' && mode.toLowerCase() === lower) {
      return mode;
    }
    if (rule['type'] === 'logical' && Array.isArray(rule['rules'])) {
      const nested = findExplicitModeName(rule['rules'] as Json[], target);
      if (nested.length > 0) {
        return nested;
      }
    }
  }
  return '';
}

function findExplicitGlobalRuleOutbound(rules: Json[]): string {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!isObject(rule)) {
      continue;
    }
    const mode = rule['clash_mode'];
    if (typeof mode !== 'string' || mode.toLowerCase() !== 'global') {
      continue;
    }
    const action = rule['action'];
    if (action !== undefined && action !== 'route') {
      continue;
    }
    const outbound = rule['outbound'];
    if (typeof outbound === 'string' && outbound.length > 0) {
      return outbound;
    }
  }
  return '';
}

interface SelectorOutboundInfo {
  index: number;
  members: string[];
  defaultTag: string;
}

function findSelectorOutbound(root: JsonObject, tag: string): SelectorOutboundInfo | undefined {
  const outbounds = root['outbounds'];
  if (!Array.isArray(outbounds) || tag.length === 0) {
    return undefined;
  }
  const nonProxyByTag = new Set<string>();
  for (let i = 0; i < outbounds.length; i++) {
    const item = outbounds[i];
    if (!isObject(item)) {
      continue;
    }
    const t = item['tag'];
    const type = item['type'];
    if (typeof t === 'string' && typeof type === 'string' && NON_PROXY_TYPES.indexOf(type) >= 0) {
      nonProxyByTag.add(t);
    }
  }
  for (let i = 0; i < outbounds.length; i++) {
    const item = outbounds[i];
    if (!isObject(item) || item['tag'] !== tag || item['type'] !== 'selector') {
      continue;
    }
    const rawMembers = item['outbounds'];
    if (!Array.isArray(rawMembers)) {
      return undefined;
    }
    const allMembers: string[] = [];
    const proxyMembers: string[] = [];
    for (let j = 0; j < rawMembers.length; j++) {
      const m = rawMembers[j];
      if (typeof m !== 'string' || m.length === 0) {
        continue;
      }
      allMembers.push(m);
      if (!nonProxyByTag.has(m)) {
        proxyMembers.push(m);
      }
    }
    const members = proxyMembers.length > 0 ? proxyMembers : allMembers;
    if (members.length === 0) {
      return undefined;
    }
    const def = item['default'];
    const defaultTag = typeof def === 'string' && members.indexOf(def) >= 0 ? def : members[0];
    return { index: i, members: members, defaultTag: defaultTag };
  }
  return undefined;
}

function setSelectorDefaultOutbound(root: JsonObject, index: number, target: string): void {
  const outbounds = arrayAt(root, 'outbounds', 'outbounds').slice();
  const item = outbounds[index];
  if (!isObject(item)) {
    return;
  }
  const copy = copyObject(item);
  copy['default'] = target;
  outbounds[index] = copy as Json;
  root['outbounds'] = outbounds;
}

function rewriteExplicitGlobalRule(rules: Json[], newOutbound: string): Json[] {
  return rules.map((rule: Json): Json => {
    if (!isObject(rule)) {
      return rule;
    }
    const mode = rule['clash_mode'];
    const action = rule['action'];
    if (typeof mode === 'string' && mode.toLowerCase() === 'global' &&
      (action === undefined || action === 'route') &&
      typeof rule['outbound'] === 'string' && rule['outbound'].length > 0) {
      const copy = copyObject(rule);
      copy['outbound'] = newOutbound;
      return copy as Json;
    }
    return rule;
  });
}

function validateRouteRules(rules: Json[], pathPrefix: string): void {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    const itemPath = `${pathPrefix}[${i}]`;
    if (!isObject(rule)) {
      throw new DerivationError(`invalid:${itemPath}`);
    }
    if (rule['type'] === 'logical') {
      if (rule['mode'] !== undefined && typeof rule['mode'] !== 'string') {
        throw new DerivationError(`invalid:${itemPath}.mode`);
      }
      if (rule['rules'] !== undefined) {
        if (!Array.isArray(rule['rules'])) {
          throw new DerivationError(`invalid:${itemPath}.rules`);
        }
        validateRouteRules(rule['rules'] as Json[], `${itemPath}.rules`);
      }
    }
  }
}

function scopeRuleToClashMode(rule: JsonObject, mode: string): JsonObject {
  if (rule['invert'] === true) {
    const inner = copyObject(rule);
    const outer: JsonObject = {
      type: 'logical',
      mode: 'and',
      rules: [{ clash_mode: mode } as Json, inner as Json]
    };
    if (inner['action'] !== undefined) {
      outer['action'] = inner['action'];
      delete inner['action'];
    }
    if (inner['outbound'] !== undefined) {
      outer['outbound'] = inner['outbound'];
      delete inner['outbound'];
    }
    return outer;
  }
  if (rule['type'] === 'logical') {
    const copy = copyObject(rule);
    const existingRules = rule['rules'] !== undefined ? rule['rules'] as Json[] : [];
    if (rule['mode'] === 'and') {
      copy['rules'] = [{ clash_mode: mode } as Json].concat(existingRules);
    } else {
      const wrapped: JsonObject = {
        type: 'logical',
        mode: rule['mode'] !== undefined ? rule['mode'] : 'or',
        rules: existingRules
      };
      copy['mode'] = 'and';
      copy['rules'] = [{ clash_mode: mode } as Json, wrapped as Json];
    }
    return copy;
  }
  const copy = copyObject(rule);
  copy['clash_mode'] = mode;
  return copy;
}

function setExperimentalDefaultMode(root: JsonObject, mode: string): void {
  const existingExp = isObject(root['experimental']) ? copyObject(root['experimental'] as JsonObject) : {};
  const existingClash = isObject(existingExp['clash_api']) ? copyObject(existingExp['clash_api'] as JsonObject) : {};
  existingClash['default_mode'] = mode;
  existingExp['clash_api'] = existingClash;
  root['experimental'] = existingExp;
}

function deriveDns(root: JsonObject, notes: string[], policy: SessionPolicy): void {
  checkDns(root);
  if (policy.dnsStrategy === 'profile') {
    return;
  }
  const dns = objectAt(root, 'dns', 'dns');
  if (dns === undefined) {
    return;
  }
  if (dns['strategy'] !== undefined && dns['strategy'] !== policy.dnsStrategy) {
    notes.push('overridden:dns.strategy');
  }
  dns['strategy'] = policy.dnsStrategy;
  notes.push(`policy:dns_strategy=${policy.dnsStrategy}`);
}

function deriveRoute(root: JsonObject, tunTag: string, notes: string[], policy: SessionPolicy,
  classes: { blockTags: Set<string>; directTags: string[]; globalCandidates: string[]; allTags: Set<string> }): string {
  let globalSelectorTag = '';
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
  let rules = arrayAt(route, 'rules', 'route.rules');
  validateRouteRules(rules, 'route.rules');
  const userRulesEmpty = rules.length === 0;
  let hotGlobalTarget = '';
  if (policy.routingMode === 'global') {
    hotGlobalTarget = resolveGlobalOutbound(route, classes.globalCandidates, policy.globalOutbound);
  } else {
    try {
      hotGlobalTarget = resolveGlobalOutbound(route, classes.globalCandidates, policy.globalOutbound);
    } catch (_error) {
      hotGlobalTarget = classes.globalCandidates.length > 0 ? classes.globalCandidates[0] : '';
    }
  }
  const directTarget = resolveDirectOutbound(root, classes.directTags, classes.allTags, notes,
    policy.routingMode === 'direct');
  if (!hasExplicitClashMode(rules)) {
    let hasRuleMode = false;
    const mapped: Json[] = [];
    rules.forEach((rule: Json) => {
      if (isPreservedRule(rule, classes.blockTags)) {
        mapped.push(rule);
      } else if (isObject(rule)) {
        hasRuleMode = true;
        mapped.push(scopeRuleToClashMode(rule, 'rule'));
      }
    });
    if (!hasRuleMode) {
      const ruleFallback = typeof route['final'] === 'string' && route['final'].length > 0 ? route['final'] :
        (classes.globalCandidates.length > 0 ? classes.globalCandidates[0] : directTarget);
      mapped.push({ clash_mode: 'rule', action: 'route', outbound: ruleFallback });
    }
    mapped.push({ clash_mode: 'direct', action: 'route', outbound: directTarget });
    if (hotGlobalTarget.length > 0) {
      if (classes.globalCandidates.length > 1) {
        globalSelectorTag = resolveGlobalSelectorTag(classes.allTags);
        const outbounds = arrayAt(root, 'outbounds', 'outbounds').slice();
        outbounds.push({
          type: 'selector',
          tag: globalSelectorTag,
          outbounds: classes.globalCandidates.slice(),
          default: hotGlobalTarget
        });
        root['outbounds'] = outbounds;
        mapped.push({ clash_mode: 'global', action: 'route', outbound: globalSelectorTag });
      } else {
        mapped.push({ clash_mode: 'global', action: 'route', outbound: hotGlobalTarget });
      }
    }
    rules = mapped;
    if (policy.routingMode === 'global') {
      notes.push('policy:routing_mode=global');
    } else if (policy.routingMode === 'direct') {
      notes.push('policy:routing_mode=direct');
    }
    setExperimentalDefaultMode(root, policy.routingMode);
  } else {
    const explicitRuleMode = findExplicitModeName(rules, 'rule');
    if (explicitRuleMode.length > 0) {
      const matchedMode = findExplicitModeName(rules, policy.routingMode);
      setExperimentalDefaultMode(root, matchedMode.length > 0 ? matchedMode : policy.routingMode);
    } else {
      // Preserve 'Rule' in sing-box clashMode.ModeList() even when user rules only list Global/Direct.
      const exp = isObject(root['experimental']) ? (root['experimental'] as JsonObject) : undefined;
      const clashApi = exp !== undefined && isObject(exp['clash_api']) ?
        (exp['clash_api'] as JsonObject) : undefined;
      const existingDefault = clashApi !== undefined && typeof clashApi['default_mode'] === 'string' ?
        clashApi['default_mode'] : '';
      const preservedRuleDefault = existingDefault.toLowerCase() === 'rule' ? existingDefault : 'Rule';
      setExperimentalDefaultMode(root, preservedRuleDefault);
    }

    const explicitGlobalTag = findExplicitGlobalRuleOutbound(rules);
    const existingSel = explicitGlobalTag.length > 0 ? findSelectorOutbound(root, explicitGlobalTag) : undefined;
    if (existingSel !== undefined) {
      if (policy.globalOutbound.length > 0) {
        if (existingSel.members.indexOf(policy.globalOutbound) < 0) {
          throw new DerivationError('unsupported:policy.global_outbound');
        }
        setSelectorDefaultOutbound(root, existingSel.index, policy.globalOutbound);
      }
      globalSelectorTag = explicitGlobalTag;
    } else if (explicitGlobalTag.length > 0 && classes.globalCandidates.length > 1 && hotGlobalTarget.length > 0) {
      globalSelectorTag = resolveGlobalSelectorTag(classes.allTags);
      const outbounds = arrayAt(root, 'outbounds', 'outbounds').slice();
      outbounds.push({
        type: 'selector',
        tag: globalSelectorTag,
        outbounds: classes.globalCandidates.slice(),
        default: hotGlobalTarget
      });
      root['outbounds'] = outbounds;
      rules = rewriteExplicitGlobalRule(rules, globalSelectorTag);
    }
  }
  // The VPN DNS address is answered by the core; this rule precedes every profile rule.
  const hijack: JsonObject = { inbound: [tunTag], ip_cidr: [`${VPN_DNS}/32`], port: [53], action: 'hijack-dns' };
  route['rules'] = [hijack as Json].concat(rules);
  root['route'] = route;
  if (policy.routingMode === 'rule' && userRulesEmpty && route['final'] === undefined) {
    notes.push('default:route.final');
  }
  return globalSelectorTag;
}

function deriveExperimental(root: JsonObject, notes: string[]): void {
  const experimental = objectAt(root, 'experimental', 'experimental');
  if (experimental === undefined) {
    return;
  }
  const picked: JsonObject = {};
  Object.keys(experimental).forEach((key: string) => {
    if (key === 'cache_file') {
      const cache = objectAt(experimental, 'cache_file', 'experimental.cache_file');
      if (cache !== undefined) {
        const pickedCache: JsonObject = {};
        Object.keys(cache).forEach((ck: string) => {
          if (CACHE_FILE_ALLOWED.indexOf(ck) >= 0) {
            pickedCache[ck] = cache[ck];
          } else {
            const label = CACHE_FILE_KNOWN_IGNORED.indexOf(ck) >= 0 ? ck : 'unknown_field';
            notes.push(`ignored:experimental.cache_file.${label}`);
          }
        });
        picked['cache_file'] = pickedCache;
      }
    } else if (key === 'clash_api') {
      const clashApi = objectAt(experimental, 'clash_api', 'experimental.clash_api');
      if (clashApi !== undefined) {
        const pickedClash: JsonObject = {};
        Object.keys(clashApi).forEach((ak: string) => {
          if (ak === 'default_mode') {
            pickedClash[ak] = clashApi[ak];
          } else {
            const label = CLASH_API_KNOWN_IGNORED.indexOf(ak) >= 0 ? ak : 'unknown_field';
            notes.push(`ignored:experimental.clash_api.${label}`);
          }
        });
        if (Object.keys(pickedClash).length > 0) {
          picked['clash_api'] = pickedClash;
        }
      }
    } else {
      const label = EXPERIMENTAL_KNOWN_IGNORED.indexOf(key) >= 0 ? key : 'unknown_field';
      notes.push(`ignored:experimental.${label}`);
    }
  });
  if (Object.keys(picked).length > 0) {
    root['experimental'] = picked;
  } else {
    delete root['experimental'];
  }
}

function deriveLog(root: JsonObject, notes: string[]): void {
  const log = objectAt(root, 'log', 'log');
  if (log === undefined) {
    return;
  }
  const picked: JsonObject = {};
  Object.keys(log).forEach((key: string) => {
    if (LOG_ALLOWED.indexOf(key) >= 0) {
      picked[key] = log[key];
    } else {
      const label = LOG_KNOWN_IGNORED.indexOf(key) >= 0 ? key : 'unknown_field';
      notes.push(`ignored:log.${label}`);
    }
  });
  if (Object.keys(picked).length > 0) {
    root['log'] = picked;
  } else {
    delete root['log'];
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

/** Offline capability analysis for routing modes and DNS policy on one sing-box profile. */
export function analyzeSingBoxRouting(body: string): ProfileRoutingCapabilities {
  try {
    deriveSingBox(body);
    const root = JSON.parse(body) as JsonObject;
    const classes = collectOutboundClasses(root);
    const route = isObject(root['route']) ? (root['route'] as JsonObject) : {};
    const rules = Array.isArray(route['rules']) ? (route['rules'] as Json[]) : [];
    const routeFinal = route['final'];
    let defaultGlobal = '';
    if (typeof routeFinal === 'string' && classes.globalCandidates.indexOf(routeFinal) >= 0) {
      defaultGlobal = routeFinal;
    } else if (classes.globalCandidates.length === 1) {
      defaultGlobal = classes.globalCandidates[0];
    }
    const explicitClash = hasExplicitClashMode(rules);
    let globalSupported = classes.globalCandidates.length > 0;
    let globalCandidates = classes.globalCandidates;
    let globalSelectorTag = '';
    let globalSelectorInternal = false;
    if (explicitClash) {
      const explicitGlobalTag = findExplicitGlobalRuleOutbound(rules);
      const existingSel = explicitGlobalTag.length > 0 ? findSelectorOutbound(root, explicitGlobalTag) : undefined;
      if (existingSel !== undefined) {
        globalSupported = true;
        globalCandidates = existingSel.members;
        defaultGlobal = existingSel.defaultTag;
        globalSelectorTag = explicitGlobalTag;
        globalSelectorInternal = false;
      } else if (explicitGlobalTag.length > 0 && classes.globalCandidates.length > 1) {
        globalSelectorTag = resolveGlobalSelectorTag(classes.allTags);
        globalSelectorInternal = true;
      }
    } else if (classes.globalCandidates.length > 1) {
      globalSelectorTag = resolveGlobalSelectorTag(classes.allTags);
      globalSelectorInternal = true;
    }
    const globalReason = !globalSupported ? 'policy_global_no_proxy' :
      defaultGlobal.length > 0 ? 'ok' : 'policy_global_ambiguous_select_required';
    return {
      ruleSupported: true,
      globalSupported: globalSupported,
      globalReason: globalReason,
      globalCandidates: globalCandidates,
      defaultGlobalOutbound: defaultGlobal,
      globalSelectorTag: globalSelectorTag,
      globalSelectorInternal: globalSelectorInternal,
      directSupported: true,
      directReason: 'ok',
      dnsStrategySupported: true,
      dnsReason: 'ok'
    };
  } catch (error) {
    const code = error instanceof DerivationError ? error.code : 'invalid';
    return {
      ruleSupported: false,
      globalSupported: false,
      globalReason: code,
      globalCandidates: [],
      defaultGlobalOutbound: '',
      globalSelectorTag: '',
      globalSelectorInternal: false,
      directSupported: false,
      directReason: code,
      dnsStrategySupported: false,
      dnsReason: code
    };
  }
}

/** Offline extraction of selector and urltest groups from a sing-box JSON profile for preview/pre-selection. */
export function analyzeSingBoxGroups(body: string): NodeGroup[] {
  let parsed: Json;
  try {
    parsed = JSON.parse(body) as Json;
  } catch (_error) {
    return [];
  }
  if (!isObject(parsed) || !Array.isArray(parsed['outbounds'])) {
    return [];
  }
  const outbounds = parsed['outbounds'] as Json[];
  const typeByTag: Record<string, string> = {};
  for (let i = 0; i < outbounds.length; i++) {
    const item = outbounds[i];
    if (!isObject(item)) {
      continue;
    }
    const tag = item['tag'];
    const type = item['type'];
    if (typeof tag === 'string' && tag.length > 0 && typeof type === 'string') {
      typeByTag[tag] = type;
    }
  }
  const groups: NodeGroup[] = [];
  for (let i = 0; i < outbounds.length && groups.length < MAX_GROUPS_LIMIT; i++) {
    const item = outbounds[i];
    if (!isObject(item)) {
      continue;
    }
    const type = item['type'];
    const tag = item['tag'];
    if ((type !== 'selector' && type !== 'urltest') || typeof tag !== 'string' || tag.length === 0) {
      continue;
    }
    const rawMembers = item['outbounds'];
    if (!Array.isArray(rawMembers)) {
      continue;
    }
    const members: GroupMember[] = [];
    for (let j = 0; j < rawMembers.length && members.length < MAX_GROUP_MEMBERS; j++) {
      const mTag = rawMembers[j];
      if (typeof mTag !== 'string' || mTag.length === 0) {
        continue;
      }
      members.push({ id: mTag, type: typeByTag[mTag] ?? '', delayMs: null });
    }
    const defaultTag = typeof item['default'] === 'string' ? item['default'] : '';
    const hasDefault = defaultTag.length > 0 && members.some((m: GroupMember) => m.id === defaultTag);
    const selected = hasDefault ? defaultTag : (members.length > 0 ? members[0].id : '');
    groups.push({
      id: tag,
      type: type,
      selectable: type === 'selector',
      selected: selected,
      members: members
    });
  }
  return groups;
}

/** Throws DerivationError for anything the platform cannot honour or the input cannot be read as. */
export function deriveSingBox(body: string, policy?: SessionPolicy): SingBoxDerivation {
  const effectivePolicy = policy ?? DEFAULT_SESSION_POLICY;
  if (!validSessionPolicy(effectivePolicy)) {
    throw new DerivationError('invalid:policy');
  }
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
  const notes: string[] = [];
  const src: JsonObject = parsed;
  const root: JsonObject = {};
  Object.keys(src).forEach((key: string) => {
    if (TOP_LEVEL_ALLOWED.indexOf(key) >= 0) {
      root[key] = src[key];
    } else {
      const label = KNOWN_STRUCTURAL_KEYS.indexOf(key) >= 0 ? key : 'unknown_field';
      notes.push(`ignored:${label}`);
    }
  });
  deriveLog(root, notes);
  deriveExperimental(root, notes);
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
  arrayAt(root, 'http_clients', 'http_clients').forEach((client: Json, index: number) => {
    if (!isObject(client)) {
      throw new DerivationError(`invalid:http_clients[${index}]`);
    }
  });
  const inbound = deriveInbound(root, notes);
  checkPaths(root, '$');
  checkFilePaths(root);
  checkDial(root, '');
  deriveDns(root, notes, effectivePolicy);
  const nodeCount = countProxyNodes(root);
  const classes = collectOutboundClasses(root);
  const globalSelectorTag = deriveRoute(root, inbound.tag, notes, effectivePolicy, classes);
  const config = JSON.stringify(root);
  if (utf8Length(config) > MAX_CONFIG_BYTES) {
    throw new DerivationError('too_large:config');
  }
  const plan = singBoxTunnelPlan(inbound.apps);
  checkTunnelPlan(plan);
  return { plan: plan, config: config, notes: notes, globalSelectorTag: globalSelectorTag, nodeCount: nodeCount };
}
