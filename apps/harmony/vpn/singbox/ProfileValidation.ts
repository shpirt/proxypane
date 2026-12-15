import { safeSegment, DerivationError, Json, JsonObject, isObject } from './ProfileSchema';

// Dial options refused wherever they appear (outbounds, endpoints, DNS servers, ntp, route rule actions,
// nested dialers such as TLS or shadowtls handshakes). With a binding set, the pinned sing-box drops the
// interface control that carries per-socket protection (common/dialer/default.go). The others need
// privileges or helpers an app does not have: routing_mark (SO_MARK, CAP_NET_ADMIN), netns (setns),
// protect_path (an Android VPN service socket).
const DIAL_REFUSED = ['bind_interface', 'inet4_bind_address', 'inet6_bind_address', 'routing_mark', 'netns',
  'protect_path'];

const KNOWN_PATH_LEAF_KEYS = [
  'output', 'certificate_path', 'key_path', 'client_certificate_path', 'client_key_path',
  'config_path', 'cache_path', 'binary_path', 'data_directory_path', 'store_path',
  'public_key_path', 'private_key_path', 'credentials_path', 'ech_config_path',
  'ca_path', 'root_ca_path',
  'data_directory', 'state_directory', 'taildrop_directory', 'mesh_psk_file'
];

function safePathLeaf(key: string): string {
  return KNOWN_PATH_LEAF_KEYS.indexOf(key) >= 0 ? key : 'unknown_path';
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
export function checkPaths(value: Json, path: string): void {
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
export function checkFilePaths(root: JsonObject): void {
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
export function checkDial(value: Json, path: string): void {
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
