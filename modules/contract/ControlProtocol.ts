import { SessionError, SessionSnapshot, SessionState } from './Session';
import { utf8Length } from './Text';

/** Control protocol v2 (ADR 0007): one JSON object per line over the app-private AF_UNIX socket
 * served by the native engine. UI and Extension ship in one HAP, so hello carries the build
 * revision and either side refuses a mismatch instead of negotiating. start is idempotent per op;
 * stop is idempotent. Snapshots are pulled; nothing is implied by a missing reply.
 */
export const CONTROL_PROTOCOL = 2;
export const CONTROL_SOCKET = 'vpn-control.sock';
// Must match native/bridge/control/control_server_engine.h (kMaxRequestFrame / kMaxResponseFrame).
export const MAX_REQUEST_BYTES = 16 * 1024;
export const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_REVISION_LENGTH = 64;
const MAX_REF_LENGTH = 64;
const MAX_REASON_LENGTH = 64;

export type ControlMethod = 'hello' | 'snapshot' | 'start' | 'stop';
const METHODS: string[] = ['hello', 'snapshot', 'start', 'stop'];
const STATES: string[] = ['Idle', 'Starting', 'Connected', 'Stopping', 'Failed'];
const ERRORS: string[] = ['none', 'start_failed', 'start_timeout', 'stop_timeout', 'cleanup_failed'];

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
}

export interface ControlResponse {
  v: number;
  id: number;
  ok: boolean;
  error?: string;
  epoch?: string;
  rev?: string;
  snapshot?: ServiceSnapshot;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[a-z0-9_:.-]*$/;
const REF = /^[0-9a-z:-]+$/;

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

export function parseResponse(line: string): ControlResponse {
  if (utf8Length(line) > MAX_RESPONSE_BYTES) {
    throw new Error('invalid_response');
  }
  const value = JSON.parse(line) as ControlResponse;
  if (!isPlainObject(value) || value.v !== CONTROL_PROTOCOL || !validId(value.id, 0) ||
    typeof value.ok !== 'boolean' ||
    (value.error !== undefined && (typeof value.error !== 'string' || value.error.length > MAX_REASON_LENGTH ||
      !CODE.test(value.error))) ||
    (value.epoch !== undefined && !isUuid(value.epoch)) ||
    (value.rev !== undefined && (typeof value.rev !== 'string' || value.rev.length > MAX_REVISION_LENGTH)) ||
    (value.snapshot !== undefined && !validSnapshot(value.snapshot))) {
    throw new Error('invalid_response');
  }
  return value;
}

export function encodeFrame(value: ControlRequest | ControlResponse): string {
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
