import { utf8Length } from '@proxypane/contract';

// Matches the native bridge's configuration limit (native/bridge/session).
export const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_PROFILE_DEPTH = 64;

const TOP_LEVEL_ALLOWED = ['log', 'dns', 'inbounds', 'outbounds', 'endpoints', 'http_clients', 'route', 'experimental'];

const CACHE_FILE_ALLOWED = ['enabled', 'store_fakeip', 'store_rdrc', 'rdrc_timeout', 'store_dns'];
const LOG_ALLOWED = ['disabled', 'level', 'timestamp'];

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

export function safeSegment(key: string): string {
  return KNOWN_STRUCTURAL_KEYS.indexOf(key) >= 0 ? key : 'unknown_field';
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

export type Json = null | boolean | number | string | Json[] | JsonObject;
export interface JsonObject {
  [key: string]: Json;
}

export function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function objectAt(parent: JsonObject, key: string, path: string): JsonObject | undefined {
  const value = parent[key];
  if (value === undefined) {
    return undefined;
  }
  if (!isObject(value)) {
    throw new DerivationError(`invalid:${path}`);
  }
  return value;
}

export function arrayAt(parent: JsonObject, key: string, path: string): Json[] {
  const value = parent[key];
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new DerivationError(`invalid:${path}`);
  }
  return value;
}

export function copyObject(src: JsonObject): JsonObject {
  // Spread defines own properties without invoking inherited setters.
  return { ...src };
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

// Dial options refused wherever they appear (outbounds, endpoints, DNS servers, ntp, route rule actions,
// nested dialers such as TLS or shadowtls handshakes). With a binding set, the pinned sing-box drops the
// interface control that carries per-socket protection (common/dialer/default.go). The others need
// privileges or helpers an app does not have: routing_mark (SO_MARK, CAP_NET_ADMIN), netns (setns),
// protect_path (an Android VPN service socket).
export const DIAL_REFUSED = ['bind_interface', 'inet4_bind_address', 'inet6_bind_address', 'routing_mark', 'netns',
  'protect_path'];

export const ROUTE_ACTION_FIELDS = ['action', 'outbound', 'override_address', 'override_port', 'network_strategy',
  'fallback_delay', 'udp_disable_domain_unmapping', 'udp_connect', 'udp_timeout', 'tls_fragment',
  'tls_fragment_fallback_delay', 'tls_record_fragment', 'tls_spoof', 'tls_spoof_method'];

// v1.14.12 route/rule/rule_set.go and route/rule_conds.go. Only route and DNS rules have user conditions.
export const RULE_SET_PROCESS_FIELDS = ['process_name', 'process_path', 'process_path_regex', 'package_name',
  'package_name_regex'];
export const PROCESS_RULE_FIELDS = RULE_SET_PROCESS_FIELDS.concat('user', 'user_id');

// Map-valued options across pinned sing-box v1.14.12 (option/*.go at 68c269c0).
// Excludes 'servers' because dns.servers is an array of option objects.
const DATA_MAP_KEYS = new Set<string>([
  'headers', 'extra_headers', 'handshake_for_server_name', 'predefined',
  'torrc', 'interface_address', 'network_interface_address', 'fallback_for_alpn'
]);

const CONTROLLED_FIELDS = new Set<string>(TOP_LEVEL_ALLOWED.concat(KNOWN_STRUCTURAL_KEYS, DIAL_REFUSED,
  ROUTE_ACTION_FIELDS, PROCESS_RULE_FIELDS, Array.from(DATA_MAP_KEYS), [
  'type', 'tag', 'path', 'output', 'rules', 'auto_detect_interface', 'default_interface', 'default_mark',
  'override_android_vpn', 'find_process', 'strategy', 'final', 'mode', 'inbound', 'clash_mode', 'invert',
  'port', 'port_range', 'protocol', 'default', 'default_mode', 'include_package', 'exclude_package',
  'address', 'mtu', 'auto_route', 'strict_route', 'stack', 'interface_name', 'dns_mode', 'disabled', 'level'
]));

export function fileOption(key: string): boolean {
  return key.endsWith('_path') || key.endsWith('_directory') || key.endsWith('_file') ||
    key.endsWith('_files') || key === 'output';
}

// The core matches option names with Go SimpleFold. Only long s and the Kelvin
// sign share a fold class with ASCII letters outside ASCII itself.
export function optionName(key: string): string {
  return key.replace(/\u017f/g, 's').replace(/\u212a/g, 'k').toLowerCase();
}

/** Reject ambiguous options before projecting any fields. Map keys are data,
 * but objects stored under those keys still need validation. */
function checkOptionNames(value: Json, dataKeys: boolean = false, depth: number = 1): void {
  if (value === null || typeof value !== 'object') return;
  if (depth > MAX_PROFILE_DEPTH) {
    throw new DerivationError('too_large:depth');
  }
  if (Array.isArray(value)) {
    value.forEach((item: Json) => checkOptionNames(item, false, depth + 1));
    return;
  }
  const seen = new Set<string>();
  Object.keys(value).forEach((key: string) => {
    if (!dataKeys) {
      const name = optionName(key);
      if (key === '__proto__' || seen.has(name) || (name !== key && (CONTROLLED_FIELDS.has(name) || fileOption(name)))) {
        throw new DerivationError('invalid:field_name');
      }
      seen.add(name);
    }
    const map = !dataKeys && DATA_MAP_KEYS.has(key);
    checkOptionNames(value[key], map, depth + 1);
  });
}

export function parseProfile(body: string, notes: string[]): JsonObject {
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
  checkOptionNames(parsed);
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
    // Tor can launch an external process even with no explicit executable path.
    if (outbound['type'] === 'tor') {
      throw new DerivationError('unsupported:outbound.tor');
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
  return root;
}
