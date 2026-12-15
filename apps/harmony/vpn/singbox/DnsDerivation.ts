import { DerivationError, Json, JsonObject, isObject, objectAt, arrayAt } from './ProfileSchema';
import { SessionPolicy } from '@proxypane/contract';

// DNS server types not supported: dhcp and mdns query through a named interface without
// per-socket protection. type="local" is supported via harmonyLocalTransport (pp-box-4) over
// protected sockets using physical network DNS servers injected by HarmonyNetworkMonitor.
const DNS_REFUSED = ['dhcp', 'mdns'];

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

export function deriveDns(root: JsonObject, notes: string[], policy: SessionPolicy): void {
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
