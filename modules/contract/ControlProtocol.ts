import { SessionError, SessionSnapshot, SessionState } from './Session';
import { utf8Length } from './Text';

/** Control protocol v2 (ADR 0007): one JSON object per line over the app-private AF_UNIX socket
 * served by the native engine. UI and Extension ship in one HAP, so hello carries the build
 * revision and either side refuses a mismatch instead of negotiating. start is idempotent per op;
 * stop is idempotent. State events are coalesced and delivered to subscribers; traffic is sampled
 * at ~1 Hz; logs are pulled by cursor from the native ring buffer.
 */
export const CONTROL_PROTOCOL = 2;
export const CONTROL_SOCKET = 'vpn-control.sock';
// Must match native/bridge/control/control_server_engine.h (kMaxRequestFrame / kMaxResponseFrame).
export const MAX_REQUEST_BYTES = 16 * 1024;
export const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_REVISION_LENGTH = 64;
const MAX_REF_LENGTH = 64;
const MAX_REASON_LENGTH = 64;
export const MAX_LOG_LIMIT = 64;
const MAX_LOG_TEXT_LENGTH = 1024;

export type ControlMethod = 'hello' | 'snapshot' | 'start' | 'stop' | 'subscribe' | 'unsubscribe' | 'logs';
const METHODS: string[] = ['hello', 'snapshot', 'start', 'stop', 'subscribe', 'unsubscribe', 'logs'];
const STATES: string[] = ['Idle', 'Starting', 'Connected', 'Stopping', 'Failed'];
const ERRORS: string[] = ['none', 'start_failed', 'start_timeout', 'stop_timeout', 'cleanup_failed'];
const LOG_LEVELS: string[] = ['error', 'warn', 'info'];

/** waiting: the endpoint is open and no start arrived; session: the process's one session exists;
 * ending: the Extension is ending itself (after release settled, idle expiry or stop while waiting). */
export type ServicePhase = 'waiting' | 'session' | 'ending';
const PHASES: string[] = ['waiting', 'session', 'ending'];

export interface ServiceSnapshot {
  phase: ServicePhase;
  session: SessionSnapshot;
  /** Diagnostic code of the last refused or failed start ('' when none); never secret content. */
  reason: string;
}

export interface StartArgs {
  /** Operation id chosen by the UI (UUID); a repeat returns that session's snapshot. */
  op: string;
  /** Immutable profile revision reference; its exact format is checked by the profile store. */
  profileRef: string;
}

export interface SubscribeArgs {
  state: boolean;
  traffic: boolean;
}

export interface LogsArgs {
  afterSeq: number;
  limit: number;
}

export type LogLevel = 'error' | 'warn' | 'info';

export interface LogEntry {
  seq: number;
  tsMs: number;
  level: LogLevel;
  text: string;
}

export interface LogPage {
  nextSeq: number;
  dropped: number;
  entries: LogEntry[];
}

export interface TrafficSnapshot {
  /** Lossless 64-bit unsigned decimal strings (docs/architecture.md). */
  rxBytes: string;
  txBytes: string;
  rxRateBps: string;
  txRateBps: string;
  uptimeMs: number;
  available: boolean;
}

export type ControlEventKind = 'state' | 'traffic';

export interface ControlEvent {
  v: number;
  ev: ControlEventKind;
  epoch: string;
  seq: number;
  snapshot?: ServiceSnapshot;
  traffic?: TrafficSnapshot;
}

export interface ControlRequest {
  v: number;
  id: number;
  m: ControlMethod;
  /** Every method except hello: the epoch from hello. */
  epoch?: string;
  /** hello only. */
  rev?: string;
  /** start only. */
  start?: StartArgs;
  /** subscribe only. */
  subscribe?: SubscribeArgs;
  /** logs only. */
  logs?: LogsArgs;
}

export interface ControlResponse {
  v: number;
  id: number;
  ok: boolean;
  error?: string;
  epoch?: string;
  rev?: string;
  snapshot?: ServiceSnapshot;
  subscribed?: SubscribeArgs;
  logs?: LogPage;
}

export type ServerMessage =
  | { kind: 'response'; response: ControlResponse }
  | { kind: 'event'; event: ControlEvent };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[a-z0-9_:.-]*$/;
const REF = /^[0-9a-z:-]+$/;
const UINT64_DECIMAL = /^(0|[1-9][0-9]{0,19})$/;

export function isUuid(value: unknown): boolean {
  return typeof value === 'string' && UUID.test(value);
}

function isPlainObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validId(value: unknown, minimum: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

function validStart(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const start = value as StartArgs;
  return Object.keys(start).length === 2 && isUuid(start.op) && typeof start.profileRef === 'string' &&
    start.profileRef.length > 0 && start.profileRef.length <= MAX_REF_LENGTH && REF.test(start.profileRef);
}

function validSubscribe(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const sub = value as SubscribeArgs;
  return Object.keys(sub).length === 2 && typeof sub.state === 'boolean' && typeof sub.traffic === 'boolean';
}

function validLogsArgs(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const args = value as LogsArgs;
  return Object.keys(args).length === 2 && validId(args.afterSeq, 0) &&
    validId(args.limit, 1) && args.limit <= MAX_LOG_LIMIT;
}

function validLogEntry(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const entry = value as LogEntry;
  return Object.keys(entry).length === 4 && validId(entry.seq, 1) &&
    typeof entry.tsMs === 'number' && Number.isSafeInteger(entry.tsMs) && entry.tsMs >= 0 &&
    typeof entry.level === 'string' && LOG_LEVELS.indexOf(entry.level) >= 0 &&
    typeof entry.text === 'string' && entry.text.length <= MAX_LOG_TEXT_LENGTH;
}

function validLogPage(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const page = value as LogPage;
  return Object.keys(page).length === 3 && validId(page.nextSeq, 0) && validId(page.dropped, 0) &&
    Array.isArray(page.entries) && page.entries.length <= MAX_LOG_LIMIT &&
    page.entries.every((item: unknown) => validLogEntry(item));
}

function validTraffic(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const traffic = value as TrafficSnapshot;
  return Object.keys(traffic).length === 6 &&
    typeof traffic.rxBytes === 'string' && UINT64_DECIMAL.test(traffic.rxBytes) &&
    typeof traffic.txBytes === 'string' && UINT64_DECIMAL.test(traffic.txBytes) &&
    typeof traffic.rxRateBps === 'string' && UINT64_DECIMAL.test(traffic.rxRateBps) &&
    typeof traffic.txRateBps === 'string' && UINT64_DECIMAL.test(traffic.txRateBps) &&
    validId(traffic.uptimeMs, 0) && typeof traffic.available === 'boolean';
}

/** Throws on anything but a well-formed v2 request with a known method and only its fields. */
export function parseRequest(line: string): ControlRequest {
  if (utf8Length(line) > MAX_REQUEST_BYTES) {
    throw new Error('invalid_request');
  }
  const value = JSON.parse(line) as ControlRequest;
  if (!isPlainObject(value) || value.v !== CONTROL_PROTOCOL || !validId(value.id, 1) ||
    typeof value.m !== 'string' || METHODS.indexOf(value.m) < 0) {
    throw new Error('invalid_request');
  }
  const allowed = ['v', 'id', 'm', value.m === 'hello' ? 'rev' : 'epoch'];
  if (value.m === 'start') {
    allowed.push('start');
  } else if (value.m === 'subscribe') {
    allowed.push('subscribe');
  } else if (value.m === 'logs') {
    allowed.push('logs');
  }
  if (Object.keys(value).some((key: string) => allowed.indexOf(key) < 0)) {
    throw new Error('invalid_request');
  }
  if (value.m === 'hello' ? (typeof value.rev !== 'string' || value.rev.length > MAX_REVISION_LENGTH) :
    !isUuid(value.epoch)) {
    throw new Error('invalid_request');
  }
  if (value.m === 'start' && !validStart(value.start)) {
    throw new Error('invalid_request');
  }
  if (value.m === 'subscribe' && !validSubscribe(value.subscribe)) {
    throw new Error('invalid_request');
  }
  if (value.m === 'logs' && !validLogsArgs(value.logs)) {
    throw new Error('invalid_request');
  }
  return value;
}

function validSnapshot(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const snapshot = value as ServiceSnapshot;
  const session = snapshot.session as SessionSnapshot;
  return PHASES.indexOf(snapshot.phase) >= 0 && typeof snapshot.reason === 'string' &&
    snapshot.reason.length <= MAX_REASON_LENGTH && CODE.test(snapshot.reason) && isPlainObject(session) &&
    (session.operationId === '' || isUuid(session.operationId)) && STATES.indexOf(session.state) >= 0 &&
    ERRORS.indexOf(session.error) >= 0;
}

function validateResponseObject(value: ControlResponse): ControlResponse {
  if (!isPlainObject(value) || value.v !== CONTROL_PROTOCOL || !validId(value.id, 0) ||
    typeof value.ok !== 'boolean' ||
    (value.error !== undefined && (typeof value.error !== 'string' || value.error.length > MAX_REASON_LENGTH ||
      !CODE.test(value.error))) ||
    (value.epoch !== undefined && !isUuid(value.epoch)) ||
    (value.rev !== undefined && (typeof value.rev !== 'string' || value.rev.length > MAX_REVISION_LENGTH)) ||
    (value.snapshot !== undefined && !validSnapshot(value.snapshot)) ||
    (value.subscribed !== undefined && !validSubscribe(value.subscribed)) ||
    (value.logs !== undefined && !validLogPage(value.logs))) {
    throw new Error('invalid_response');
  }
  return value;
}

export function parseResponse(line: string): ControlResponse {
  if (utf8Length(line) > MAX_RESPONSE_BYTES) {
    throw new Error('invalid_response');
  }
  return validateResponseObject(JSON.parse(line) as ControlResponse);
}

function validateEventObject(value: ControlEvent): ControlEvent {
  if (!isPlainObject(value) || value.v !== CONTROL_PROTOCOL ||
    (value.ev !== 'state' && value.ev !== 'traffic') ||
    !isUuid(value.epoch) || !validId(value.seq, 1)) {
    throw new Error('invalid_event');
  }
  const payloadKey = value.ev === 'state' ? 'snapshot' : 'traffic';
  const allowed = ['v', 'ev', 'epoch', 'seq', payloadKey];
  if (Object.keys(value).some((key: string) => allowed.indexOf(key) < 0)) {
    throw new Error('invalid_event');
  }
  if (value.ev === 'state' ? !validSnapshot(value.snapshot) : !validTraffic(value.traffic)) {
    throw new Error('invalid_event');
  }
  return value;
}

export function parseEvent(line: string): ControlEvent {
  if (utf8Length(line) > MAX_RESPONSE_BYTES) {
    throw new Error('invalid_event');
  }
  return validateEventObject(JSON.parse(line) as ControlEvent);
}

export function parseServerMessage(line: string): ServerMessage {
  if (utf8Length(line) > MAX_RESPONSE_BYTES) {
    throw new Error('invalid_response');
  }
  const raw = JSON.parse(line) as Record<string, unknown>;
  if (!isPlainObject(raw)) {
    throw new Error('invalid_response');
  }
  const hasEvent = raw['ev'] !== undefined;
  const hasResponse = raw['id'] !== undefined || raw['ok'] !== undefined;
  if (hasEvent === hasResponse) {
    throw new Error('invalid_response');
  }
  return hasEvent ?
    { kind: 'event', event: validateEventObject(raw as unknown as ControlEvent) } :
    { kind: 'response', response: validateResponseObject(raw as unknown as ControlResponse) };
}

/** Validates JSON produced by native sessionLogs(afterSeq, limit) at the Extension boundary. */
export function parseLogPageJson(text: string): LogPage {
  if (utf8Length(text) > MAX_RESPONSE_BYTES) {
    throw new Error('invalid_log_page');
  }
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (!isPlainObject(raw) || raw['version'] !== 1) {
    throw new Error('invalid_log_page');
  }
  const page: LogPage = {
    nextSeq: raw['nextSeq'] as number,
    dropped: raw['dropped'] as number,
    entries: raw['entries'] as LogEntry[]
  };
  if (!validLogPage(page)) {
    throw new Error('invalid_log_page');
  }
  return page;
}

export function encodeFrame(value: ControlRequest | ControlResponse | ControlEvent): string {
  return JSON.stringify(value) + '\n';
}

/** Bounded diagnostic codes only: anything else becomes 'unexpected'. */
export function diagnosticCode(value: string): string {
  return value.length > 0 && value.length <= MAX_REASON_LENGTH && CODE.test(value) ? value : 'unexpected';
}

export function idleSession(): SessionSnapshot {
  const state: SessionState = 'Idle';
  const error: SessionError = 'none';
  return { operationId: '', state: state, error: error };
}
