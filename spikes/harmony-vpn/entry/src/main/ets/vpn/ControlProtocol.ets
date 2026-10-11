import { util } from '@kit.ArkTS';

// Control protocol v2 (ADR 0007): newline-delimited JSON over the app-private
// AF_UNIX socket served by the Native engine. UI and Extension ship in the same
// HAP, so there is no version negotiation: hello carries REVISION and either
// side refuses a mismatch. Mutating commands are idempotent by design instead
// of relying on a server-side replay cache.
export const CONTROL_PROTOCOL: number = 2;
export const REVISION: string = 'proxypane-control-2';
export const CONTROL_SOCKET: string = 'vpn-control.sock';
// Must match control_server_engine.h (kMaxRequestFrame / kMaxResponseFrame).
export const MAX_REQUEST_BYTES: number = 16 * 1024;
export const MAX_RESPONSE_BYTES: number = 256 * 1024;

export interface StartArgs {
  op: string;        // Operation id chosen by the UI; a repeat returns the same session.
  outbound?: string; // Spike only: base64 sing-box outbound, validated by the Extension.
  fault?: string;    // Spike only: protect fault injection.
  ipv6?: string;     // Spike only: 'off' (IPv4-only VPN), 'route' (one IPv6 /128 via sing-box), 'block' (::/0 rejected).
  variant?: string;  // Spike only: one VpnConfig change for the IPv6 study (see VARIANTS).
}

export interface ControlRequest {
  v: number;
  id: number;
  m: string;
  epoch?: string;
  rev?: string;      // hello only.
  start?: StartArgs; // start only.
}

export interface ControlResponse {
  v: number;
  id: number;
  ok: boolean;
  error?: string;
  epoch?: string;
  rev?: string;
  serverPid?: number;
  peerPid?: number;
  state?: string;
  // Opening snapshot (subscribe response) and pushed events carry a sequence;
  // events use id 0 and ev = 'state' | 'tick', with the server send time ts.
  seq?: number;
  ev?: string;
  ts?: number;
}

// 'kill' (SIGKILL after replying), 'stress-*' (event flood) and 'slow-snapshot'
// (reply after the client deadline) are spike-only fault injections.
const METHODS: string[] = ['hello', 'snapshot', 'subscribe', 'start', 'stop', 'kill', 'stress-start', 'stress-stop',
  'slow-snapshot'];
const FAULTS: string[] = ['none', 'reject', 'timeout', 'late', 'stall', 'skip'];
// IPv6 study: isBlocking true, isInternal true, a global-style /64 TUN address, or ::/0 without isDefaultRoute.
export const VARIANTS: string[] = ['none', 'blocking', 'internal', 'gua', 'nodefault'];

export function isUuid(value: string | undefined): boolean {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

function isEpoch(value: string | undefined): boolean {
  return isUuid(value);
}

// Accumulates bytes and yields complete lines. Returns undefined once a frame
// exceeds the limit; the caller must then close the connection.
export class FrameReader {
  private pending: string = '';
  private decoder: util.TextDecoder = util.TextDecoder.create('utf-8');
  private limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  push(chunk: ArrayBuffer): string[] | undefined {
    this.pending += this.decoder.decodeToString(new Uint8Array(chunk), { stream: true });
    const lines: string[] = [];
    let index = this.pending.indexOf('\n');
    while (index >= 0) {
      const line = this.pending.slice(0, index);
      if (line.length > this.limit) {
        return undefined;
      }
      lines.push(line);
      this.pending = this.pending.slice(index + 1);
      index = this.pending.indexOf('\n');
    }
    return this.pending.length > this.limit ? undefined : lines;
  }
}

export function encodeFrame(value: ControlRequest | ControlResponse): string {
  return JSON.stringify(value) + '\n';
}

function validStart(value: StartArgs | undefined): boolean {
  return !!value && typeof value === 'object' && isUuid(value.op) &&
    (value.outbound === undefined || (typeof value.outbound === 'string' && value.outbound.length <= 8192)) &&
    (value.fault === undefined || FAULTS.indexOf(value.fault) >= 0) &&
    (value.ipv6 === undefined || value.ipv6 === 'off' || value.ipv6 === 'route' || value.ipv6 === 'block') &&
    (value.variant === undefined || VARIANTS.indexOf(value.variant) >= 0);
}

// Throws on anything but a well-formed v2 request with a known method.
export function parseRequest(line: string): ControlRequest {
  const value = JSON.parse(line) as ControlRequest;
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.v !== CONTROL_PROTOCOL ||
    typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id < 1 ||
    typeof value.m !== 'string' || METHODS.indexOf(value.m) < 0 ||
    (value.m === 'hello' ? (value.epoch !== undefined || typeof value.rev !== 'string') : !isEpoch(value.epoch)) ||
    (value.m === 'start') !== (value.start !== undefined) || (value.m === 'start' && !validStart(value.start))) {
    throw new Error('invalid control request');
  }
  return value;
}

export function parseResponse(line: string): ControlResponse {
  const value = JSON.parse(line) as ControlResponse;
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.v !== CONTROL_PROTOCOL ||
    typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id < 0 ||
    typeof value.ok !== 'boolean' || (value.error !== undefined && typeof value.error !== 'string') ||
    (value.epoch !== undefined && !isEpoch(value.epoch)) ||
    (value.rev !== undefined && typeof value.rev !== 'string') ||
    (value.state !== undefined && typeof value.state !== 'string') ||
    (value.seq !== undefined && (typeof value.seq !== 'number' || !Number.isSafeInteger(value.seq) || value.seq < 0)) ||
    (value.ev !== undefined && value.ev !== 'state' && value.ev !== 'tick') ||
    (value.ts !== undefined && (typeof value.ts !== 'number' || !Number.isSafeInteger(value.ts))) ||
    (value.ev !== undefined && (value.id !== 0 || value.seq === undefined))) {
    throw new Error('invalid control response');
  }
  return value;
}
