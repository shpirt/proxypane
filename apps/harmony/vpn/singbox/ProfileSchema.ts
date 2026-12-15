import { utf8Length } from '@proxypane/contract';

// Matches the native bridge's configuration limit (native/bridge/session).
export const MAX_CONFIG_BYTES = 1024 * 1024;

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
  const out: JsonObject = {};
  Object.keys(src).forEach((k: string) => {
    out[k] = src[k];
  });
  return out;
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
  return root;
}
