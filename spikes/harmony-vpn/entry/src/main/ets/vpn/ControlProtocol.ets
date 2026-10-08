import { util } from '@kit.ArkTS';

// M1-004 spike protocol: newline-delimited JSON over an app-private local
// socket. Not the production ControlTransport; limits are experiment values.
export const CONTROL_PROTOCOL: number = 1;
export const CONTROL_SOCKET: string = 'vpn-control.sock';
export const MAX_FRAME_BYTES: number = 2048;
export const MAX_CONNECTIONS: number = 4;

// Requests after hello carry the client instance id `cid` (stable across reconnects). The server
// deduplicates by cid:id within one service epoch for DEDUP_WINDOW_MS / DEDUP_MAX_ENTRIES: a repeat with
// the same method replays the stored response (dup: true) without executing again, the same id with
// another method is refused as a conflict, and an id older than the retained window is answered
// "result unknown". There is no exactly-once promise.
export const DEDUP_WINDOW_MS: number = 30000;
export const DEDUP_MAX_ENTRIES: number = 64;

export interface ControlRequest {
  v: number;
  id: number;
  m: string;
  epoch?: string;
  cid?: string;
}

export interface ControlResponse {
  v: number;
  id: number;
  ok: boolean;
  error?: string;
  epoch?: string;
  serverPid?: number;
  peerPid?: number;
  state?: string;
  // Opening snapshot (subscribe response) and pushed events carry a sequence;
  // events use id 0 and ev = 'state' | 'tick', with the server send time ts.
  seq?: number;
  ev?: string;
  ts?: number;
  // Set when the response is a replay of an already executed request.
  dup?: boolean;
}

// 'kill' is a spike-only fault injection (SIGKILL the service after replying).
// 'close-*' are spike-only server-side close variants for the error-storm study.
export const CLOSE_TESTS: string[] = ['close-reply', 'close-now', 'close-delay', 'close-shutdown'];
// 'subscribe' returns an opening snapshot with seq S; later events carry seq > S.
// 'stress-start'/'stress-stop' are spike-only event floods for backpressure tests.
// 'slow-snapshot' is a spike-only fault injection: the reply is delayed past the client deadline.
const METHODS: string[] = ['hello', 'snapshot', 'stop', 'kill', 'close-reply', 'close-now', 'close-delay',
  'close-shutdown', 'subscribe', 'stress-start', 'stress-stop', 'slow-snapshot'];

function isEpoch(value: string | undefined): boolean {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

// Accumulates bytes and yields complete lines. Returns undefined once a frame
// exceeds the limit; the caller must then close the connection.
export class FrameReader {
  private pending: string = '';
  private decoder: util.TextDecoder = util.TextDecoder.create('utf-8');

  push(chunk: ArrayBuffer): string[] | undefined {
    this.pending += this.decoder.decodeToString(new Uint8Array(chunk), { stream: true });
    const lines: string[] = [];
    let index = this.pending.indexOf('\n');
    while (index >= 0) {
      const line = this.pending.slice(0, index);
      if (line.length > MAX_FRAME_BYTES) {
        return undefined;
      }
      lines.push(line);
      this.pending = this.pending.slice(index + 1);
      index = this.pending.indexOf('\n');
    }
    return this.pending.length > MAX_FRAME_BYTES ? undefined : lines;
  }
}

export function encodeFrame(value: ControlRequest | ControlResponse): string {
  return JSON.stringify(value) + '\n';
}

// Throws on anything but a well-formed v1 request with a known method.
export function parseRequest(line: string): ControlRequest {
  const value = JSON.parse(line) as ControlRequest;
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.v !== CONTROL_PROTOCOL ||
    typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id < 1 ||
    typeof value.m !== 'string' || METHODS.indexOf(value.m) < 0 ||
    (value.m !== 'hello' && !isEpoch(value.epoch)) || (value.m === 'hello' && value.epoch !== undefined) ||
    (value.cid !== undefined && !isEpoch(value.cid))) {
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
    (value.state !== undefined && (typeof value.state !== 'string' || value.state.length > 1200)) ||
    (value.seq !== undefined && (typeof value.seq !== 'number' || !Number.isSafeInteger(value.seq) || value.seq < 0)) ||
    (value.ev !== undefined && value.ev !== 'state' && value.ev !== 'tick') ||
    (value.ts !== undefined && (typeof value.ts !== 'number' || !Number.isSafeInteger(value.ts))) ||
    (value.ev !== undefined && (value.id !== 0 || value.seq === undefined)) ||
    (value.dup !== undefined && typeof value.dup !== 'boolean')) {
    throw new Error('invalid control response');
  }
  return value;
}
