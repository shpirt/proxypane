import { util } from '@kit.ArkTS';
// Parsers for the bounded TCP protection experiment. The endpoint is injected
// locally for one run as a unicast IPv4 literal (private or public test server)
// and never persisted.

// RFC 5737 address routed only through the probe VPN; nothing answers TCP there.
export const RESERVED_ADDRESS: string = '192.0.2.1';
// Cloudflare trace endpoints (HTTP by IP literal, no DNS): one routed through
// the proxy outbound, one through direct, in the same sing-box session.
export const PROXY_TRACE_ADDRESS: string = '1.1.1.1';
export const DIRECT_TRACE_ADDRESS: string = '1.0.0.1';
// IPv6 trace targets: the first is routed into the VPN in ipv6 'route' mode, the second never is
// (except by the 'block' mode's ::/0), so it shows whether IPv6 bypasses the VPN.
export const DIRECT_TRACE_ADDRESS6: string = '2606:4700:4700::1001';
export const BYPASS_TRACE_ADDRESS6: string = '2606:4700:4700::1111';
// Answers /cdn-cgi/trace over plain HTTP with the client's public address (ip=).
export const TRACE_HOST: string = 'cp.cloudflare.com';
// Performance sampling: two anycast addresses serving speed.cloudflare.com over plain HTTP; the first
// is routed to the proxy outbound, the second to direct.
export const PERF_PROXY_ADDRESS: string = '162.159.140.220';
export const PERF_DIRECT_ADDRESS: string = '172.66.0.218';
export const PERF_HOST: string = 'speed.cloudflare.com';
// IPv6 counterpart of the sing-box TUN /30.
export const TUN_PREFIX6: string = 'fdfe:dcba:9876::';
// DoH server for the protect-coverage run; routed into the TUN so an unprotected dial would loop back.
export const COVERAGE_DOH_ADDRESS: string = '223.5.5.5';

export interface ProbeEndpoint {
  address: string;
  port: number;
}

export interface TcpProbeResult {
  version: number;
  outcome: string;
  localPort: number;
  connectCalls: number;
  sendCalls: number;
  connected: boolean;
  echoed: boolean;
  closed: boolean;
  error: string;
}

export interface TunWatch {
  version: number;
  packets: number;
  syn: number;
  sourcePorts: number[];
  udp: number;
  udpSourcePorts: number[];
}

function count(value: number, maximum: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}

// Accepts "a.b.c.d:port": unicast IPv4 (no 0/8, loopback, link-local, multicast,
// reserved or the probe's own 192.0.2.0/24) and an unprivileged port.
// Ports 1024-65535, plus 443 so a public HTTPS server can serve as a connect-only endpoint (binding
// experiment, 2026-10-13); such an endpoint does not echo, so only `connected` is meaningful.
export function parseEndpoint(raw: string): ProbeEndpoint | undefined {
  if (typeof raw !== 'string' || raw.length > 21) {
    return undefined;
  }
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{3,5})$/.exec(raw);
  if (!match) {
    return undefined;
  }
  const octets: number[] = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  for (const octet of octets) {
    if (octet > 255) {
      return undefined;
    }
  }
  if (octets.some((octet: number, index: number) => String(octet) !== match[index + 1])) {
    return undefined; // No leading zeros.
  }
  const port = Number(match[5]);
  const excluded = octets[0] === 0 || octets[0] === 127 || octets[0] >= 224 ||
    (octets[0] === 169 && octets[1] === 254) || (octets[0] === 192 && octets[1] === 0 && octets[2] === 2);
  if (excluded || octets[3] === 0 || octets[3] === 255 || (port < 1024 && port !== 443) || port > 65535) {
    return undefined;
  }
  return { address: octets.join('.'), port: port };
}

export function parseTcpProbeResult(raw: string): TcpProbeResult {
  if (typeof raw !== 'string' || raw.length < 2 || raw.length > 400) {
    throw new Error('TCP probe result size invalid');
  }
  const value = JSON.parse(raw) as TcpProbeResult;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 9 ||
    value.version !== 1 || (value.outcome !== 'protected' && value.outcome !== 'unprotected' &&
      value.outcome !== 'rejected' && value.outcome !== 'pending') ||
    !count(value.localPort, 65535) || !count(value.connectCalls, 1) || !count(value.sendCalls, 1000) ||
    typeof value.connected !== 'boolean' || typeof value.echoed !== 'boolean' ||
    typeof value.closed !== 'boolean' || typeof value.error !== 'string' || value.error.length > 120 ||
    (value.connected && value.connectCalls !== 1) || (value.echoed && !value.connected) ||
    (value.sendCalls > 0 && !value.connected)) {
    throw new Error('TCP probe result shape invalid');
  }
  return value;
}

export function parseTunWatch(raw: string): TunWatch {
  if (typeof raw !== 'string' || raw.length < 2 || raw.length > 300) {
    throw new Error('TUN watch size invalid');
  }
  const value = JSON.parse(raw) as TunWatch;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 6 ||
    value.version !== 1 || !count(value.packets, Number.MAX_SAFE_INTEGER) ||
    !count(value.syn, value.packets) || !Array.isArray(value.sourcePorts) || value.sourcePorts.length > 8 ||
    value.sourcePorts.some((port: number) => !count(port, 65535)) ||
    (value.packets === 0) !== (value.sourcePorts.length === 0) || !count(value.udp, Number.MAX_SAFE_INTEGER) ||
    !Array.isArray(value.udpSourcePorts) || value.udpSourcePorts.length > 8 ||
    value.udpSourcePorts.some((port: number) => !count(port, 65535)) ||
    (value.udp === 0) !== (value.udpSourcePorts.length === 0)) {
    throw new Error('TUN watch shape invalid');
  }
  return value;
}

interface OutboundHead {
  type: string;
  tag: string;
  server: string;
  server_port: number;
  detour?: string;
  bind_interface?: string;
  inet4_bind_address?: string;
  inet6_bind_address?: string;
}

// Decodes a locally injected base64 sing-box outbound (credentials never
// logged or persisted). Returns the compact JSON text, or undefined. Only a
// single vless/shadowsocks outbound tagged "proxy" without detour or bind
// options is accepted, so every dial stays on the protected default dialer.
export function parseOutbound(raw: string): string | undefined {
  if (typeof raw !== 'string' || raw.length < 16 || raw.length > 6000 || !/^[A-Za-z0-9+/=]+$/.test(raw)) {
    return undefined;
  }
  try {
    const bytes = new util.Base64Helper().decodeSync(raw);
    const text = util.TextDecoder.create('utf-8').decodeToString(bytes);
    const head = JSON.parse(text) as OutboundHead;
    if (!head || typeof head !== 'object' || Array.isArray(head) || head.tag !== 'proxy' ||
      (head.type !== 'vless' && head.type !== 'shadowsocks') || typeof head.server !== 'string' ||
      typeof head.server_port !== 'number' || head.detour !== undefined || head.bind_interface !== undefined ||
      head.inet4_bind_address !== undefined || head.inet6_bind_address !== undefined) {
      return undefined;
    }
    return text.trim(); // Already parsed as one JSON object above.
  } catch (error) {
    return undefined;
  }
}

// VPN DNS 'fake' mode: sing-box answers these per-epoch names with FAKE_DNS_ADDRESS, while public DNS
// (nip.io) answers 10.11.12.13; the address an app receives shows which resolver answered.
export const FAKE_DNS_ADDRESS: string = '10.99.99.99';
export function fakeDnsNames(epoch: string): string[] {
  const tag = epoch.slice(0, 8);
  return [`${tag}a.10.11.12.13.nip.io`, `${tag}n.10.11.12.13.nip.io`];
}
