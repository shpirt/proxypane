import { ConnectionCounts, ConnectionRecord } from './Connections';
import { SessionChangeResult, SessionError, SessionSnapshot, SessionState } from './Session';
import { SessionPolicy, validSessionPolicy } from './RoutingPolicy';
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
export const MAX_REQUEST_BYTES = 48 * 1024;
export const MAX_RESPONSE_BYTES = 256 * 1024;
export const MAX_REVISION_LENGTH = 64;
const MAX_REF_LENGTH = 64;
const MAX_REASON_LENGTH = 64;
export const MAX_LOG_LIMIT = 64;
const MAX_LOG_TEXT_LENGTH = 1024;
export const MAX_GROUPS_LIMIT = 32;
export const MAX_GROUPS_OFFSET = 100000;
export const MAX_GROUP_MEMBERS = 1024;
export const MAX_NODE_ID_LENGTH = 256;
// Each request fits one wave of concurrent probes. Keep in sync with the native adapter.
export const MAX_PROBE_NODES = 8;
export const MIN_PROBE_TIMEOUT_MS = 500;
export const MAX_PROBE_TIMEOUT_MS = 8000;
export const MAX_PROBE_URL_LENGTH = 256;

export type ControlMethod =
  | 'hello'
  | 'snapshot'
  | 'start'
  | 'reload'
  | 'stop'
  | 'subscribe'
  | 'unsubscribe'
  | 'logs'
  | 'groups'
  | 'select'
  | 'connections'
  | 'probe'
  | 'get_mode'
  | 'set_mode';
const METHODS: string[] = [
  'hello', 'snapshot', 'start', 'reload', 'stop', 'subscribe', 'unsubscribe', 'logs', 'groups', 'select', 'probe', 'connections',
  'get_mode', 'set_mode'
];
const STATES: string[] = ['Idle', 'Starting', 'Connected', 'Stopping', 'Failed'];
const ERRORS: string[] = ['none', 'start_failed', 'start_timeout', 'stop_timeout', 'cleanup_failed'];
const LOG_LEVELS: LogLevel[] = ['error', 'warn', 'info', 'debug', 'trace', 'fatal', 'panic'];

/** waiting: the endpoint is open and no start arrived; session: the process's one session exists;
 * ending: the Extension is ending itself (after release settled, idle expiry or stop while waiting). */
export type ServicePhase = 'waiting' | 'session' | 'ending';
const PHASES: string[] = ['waiting', 'session', 'ending'];

export interface ServiceSnapshot {
  phase: ServicePhase;
  session: SessionSnapshot;
  /** Diagnostic code of the last refused or failed start ('' when none); never secret content. */
  reason: string;
  /** Authoritative active or starting profile reference (omitted while waiting). */
  profileRef?: string;
  /** Authoritative effective routing and DNS policy (omitted while waiting or unspecified). */
  policy?: SessionPolicy;
}

export interface StartArgs {
  /** Operation id chosen by the UI (UUID); a repeat returns that session's snapshot. */
  op: string;
  /** Immutable profile revision reference; its exact format is checked by the profile store. */
  profileRef: string;
  /** Optional routing & DNS policy for this session (defaults to rule + profile DNS). */
  policy?: SessionPolicy;
}

export interface SubscribeArgs {
  state: boolean;
  traffic: boolean;
}

export interface LogsArgs {
  clear?: boolean;
  afterSeq: number;
  limit: number;
}

export interface GroupsArgs {
  offset: number;
  limit: number;
}

export interface SelectNodeArgs {
  groupId: string;
  nodeId: string;
}

export interface ProbeArgs {
  nodeIds: string[];
  timeoutMs: number;
  url?: string;
}

export interface SetModeArgs {
  mode: string;
}

export interface ModeState {
  current: string;
  modes: string[];
}

export interface GroupMember {
  id: string;
  type: string;
  delayMs: number | null;
}

export interface NodeGroup {
  id: string;
  type: string;
  selectable: boolean;
  selected: string;
  members: GroupMember[];
}

export interface GroupsPage {
  total: number;
  offset: number;
  hasMore: boolean;
  nextOffset: number;
  groups: NodeGroup[];
}

export interface ProbeNodeResult {
  id: string;
  ok: boolean;
  delayMs: number | null;
  errorCode?: string;
}

export interface ProbePage {
  results: ProbeNodeResult[];
}

export type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'fatal' | 'panic';

export type LogMode = LogLevel | 'disabled';

export function isLogMode(value: unknown): value is LogMode {
  return value === 'disabled' || (typeof value === 'string' && LOG_LEVELS.indexOf(value as LogLevel) >= 0);
}

export interface LogEntry {
  seq: number;
  tsMs: number;
  level: LogLevel;
  text: string;
}

export interface LogPage {
  // Captured under the same lock as the page. Older sources may omit the high-water mark.
  latestSeq?: number;
  clearedThrough?: number;
  // Effective setting at read time. Older records may precede a successful reload.
  mode?: LogMode;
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

export interface ControlRequest extends ControlRequestFields {
  v: number;
  id: number;
  m: ControlMethod;
  /** Every method except hello: the epoch from hello. */
  epoch?: string;
}

export interface ControlRequestFields {
  /** Guard an automatic stop or a live policy write against replacement within this epoch. */
  expectedOp?: string;
  /** hello only. */
  rev?: string;
  /** start only. */
  start?: StartArgs;
  /** reload only. */
  reload?: StartArgs;
  /** subscribe only. */
  subscribe?: SubscribeArgs;
  /** logs only. */
  logs?: LogsArgs;
  /** groups only. */
  groups?: GroupsArgs;
  /** select only. */
  select?: SelectNodeArgs;
  /** probe only. */
  probe?: ProbeArgs;
  connections?: ConnectionArgs;
  /** set_mode only. */
  mode?: SetModeArgs;
}

export interface ControlResponse {
  v: number;
  id: number;
  ok: boolean;
  error?: string;
  epoch?: string;
  rev?: string;
  /** Successful reload only. The snapshot describes the running session after the decision. */
  change?: SessionChangeResult;
  snapshot?: ServiceSnapshot;
  subscribed?: SubscribeArgs;
  logs?: LogPage;
  groups?: GroupsPage;
  probe?: ProbePage;
  connections?: ConnectionPage;
  connectionCounts?: ConnectionCounts;
  modeState?: ModeState;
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
  const keys = Object.keys(start);
  if (keys.some((key: string) => key !== 'op' && key !== 'profileRef' && key !== 'policy')) {
    return false;
  }
  return isUuid(start.op) && typeof start.profileRef === 'string' &&
    start.profileRef.length > 0 && start.profileRef.length <= MAX_REF_LENGTH && REF.test(start.profileRef) &&
    (start.policy === undefined || validSessionPolicy(start.policy));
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
  return Object.keys(args).length === (args.clear === true ? 3 : 2) &&
    (args.clear === undefined || args.clear === true) && validId(args.afterSeq, args.clear ? 1 : 0) &&
    validId(args.limit, 1) && args.limit <= MAX_LOG_LIMIT;
}

export function validNodeId(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_NODE_ID_LENGTH &&
    !/[\u0000-\u001f\u007f]/.test(value);
}

export function validProbeUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_PROBE_URL_LENGTH) {
    return false;
  }
  if (/[\u0000-\u0020\u007f]/.test(value) || !value.startsWith('https://') || value.indexOf('#') >= 0) {
    return false;
  }
  const rest = value.slice('https://'.length);
  const slashIdx = rest.indexOf('/');
  const authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
  if (authority.length === 0 || authority.indexOf('@') >= 0 || authority.indexOf('?') >= 0) {
    return false;
  }
  return true;
}

function validGroupsArgs(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const args = value as GroupsArgs;
  return Object.keys(args).length === 2 && validId(args.offset, 0) && args.offset <= MAX_GROUPS_OFFSET &&
    validId(args.limit, 1) && args.limit <= MAX_GROUPS_LIMIT;
}

function validSelectArgs(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const args = value as SelectNodeArgs;
  return Object.keys(args).length === 2 && validNodeId(args.groupId) && validNodeId(args.nodeId);
}

function validProbeArgs(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const args = value as ProbeArgs;
  const keys = Object.keys(args);
  if (keys.some((k: string) => k !== 'nodeIds' && k !== 'timeoutMs' && k !== 'url')) {
    return false;
  }
  if (!Array.isArray(args.nodeIds) || args.nodeIds.length === 0 || args.nodeIds.length > MAX_PROBE_NODES ||
    !args.nodeIds.every((id: unknown) => validNodeId(id))) {
    return false;
  }
  if (!validId(args.timeoutMs, MIN_PROBE_TIMEOUT_MS) || args.timeoutMs > MAX_PROBE_TIMEOUT_MS) {
    return false;
  }
  if (args.url !== undefined && !validProbeUrl(args.url)) {
    return false;
  }
  return true;
}

function validGroupMember(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const member = value as GroupMember;
  return Object.keys(member).length === 3 && validNodeId(member.id) &&
    typeof member.type === 'string' && member.type.length > 0 && member.type.length <= 64 &&
    (member.delayMs === null || (validId(member.delayMs, 0) && member.delayMs <= 65535));
}

function validNodeGroup(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const group = value as NodeGroup;
  return Object.keys(group).length === 5 && validNodeId(group.id) &&
    typeof group.type === 'string' && group.type.length > 0 && group.type.length <= 64 &&
    typeof group.selectable === 'boolean' &&
    typeof group.selected === 'string' && group.selected.length <= MAX_NODE_ID_LENGTH &&
    !/[\u0000-\u001f\u007f]/.test(group.selected) &&
    Array.isArray(group.members) && group.members.length <= MAX_GROUP_MEMBERS &&
    group.members.every((m: unknown) => validGroupMember(m));
}

function validGroupsPage(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const page = value as GroupsPage;
  return Object.keys(page).length === 5 && validId(page.total, 0) && validId(page.offset, 0) &&
    typeof page.hasMore === 'boolean' && validId(page.nextOffset, 0) &&
    Array.isArray(page.groups) && page.groups.length <= MAX_GROUPS_LIMIT &&
    page.groups.every((g: unknown) => validNodeGroup(g));
}

function validProbeNodeResult(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const item = value as ProbeNodeResult;
  const keys = Object.keys(item);
  if (keys.some((k: string) => k !== 'id' && k !== 'ok' && k !== 'delayMs' && k !== 'errorCode')) {
    return false;
  }
  return validNodeId(item.id) && typeof item.ok === 'boolean' &&
    (item.delayMs === null || (validId(item.delayMs, 0) && item.delayMs <= 65535)) &&
    (item.errorCode === undefined || (typeof item.errorCode === 'string' &&
      item.errorCode.length <= MAX_REASON_LENGTH && CODE.test(item.errorCode)));
}

function validProbePage(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const page = value as ProbePage;
  return Object.keys(page).length === 1 && Array.isArray(page.results) &&
    page.results.length <= MAX_PROBE_NODES &&
    page.results.every((r: unknown) => validProbeNodeResult(r));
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
  const hasEnd = page.latestSeq !== undefined;
  return Object.keys(page).length === (hasEnd ? 4 : 3) + (page.clearedThrough === undefined ? 0 : 1) +
    (page.mode === undefined ? 0 : 1) && (page.mode === undefined || isLogMode(page.mode)) &&
    (page.clearedThrough === undefined || (validId(page.clearedThrough, 1) && page.clearedThrough <= page.nextSeq)) &&
    validId(page.nextSeq, 0) && validId(page.dropped, 0) &&
    (page.latestSeq === undefined || validId(page.latestSeq, page.nextSeq)) &&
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
  if (value.m === 'stop' || value.m === 'reload' || value.m === 'select' || value.m === 'set_mode') {
    allowed.push('expectedOp');
    if (value.expectedOp !== undefined && !isUuid(value.expectedOp)) {
      throw new Error('invalid_request');
    }
  }
  if (value.m === 'start') {
    allowed.push('start');
  } else if (value.m === 'reload') {
    allowed.push('reload');
  } else if (value.m === 'subscribe') {
    allowed.push('subscribe');
  } else if (value.m === 'logs') {
    allowed.push('logs');
  } else if (value.m === 'groups') {
    allowed.push('groups');
  } else if (value.m === 'select') {
    allowed.push('select');
  } else if (value.m === 'connections') {
    allowed.push('connections');
    if (!validConnectionArgs(value.connections)) throw new Error('invalid_request');
  } else if (value.m === 'probe') {
    allowed.push('probe');
  } else if (value.m === 'set_mode') {
    allowed.push('mode');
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
  if (value.m === 'reload' && !validStart(value.reload)) {
    throw new Error('invalid_request');
  }
  if (value.m === 'subscribe' && !validSubscribe(value.subscribe)) {
    throw new Error('invalid_request');
  }
  if (value.m === 'logs' && !validLogsArgs(value.logs)) {
    throw new Error('invalid_request');
  }
  if (value.m === 'groups' && !validGroupsArgs(value.groups)) {
    throw new Error('invalid_request');
  }
  if (value.m === 'select' && !validSelectArgs(value.select)) {
    throw new Error('invalid_request');
  }
  if (value.m === 'probe' && !validProbeArgs(value.probe)) {
    throw new Error('invalid_request');
  }
  if (value.m === 'set_mode' && !validSetModeArgs(value.mode)) {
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
    ERRORS.indexOf(session.error) >= 0 &&
    (snapshot.profileRef === undefined ||
      (typeof snapshot.profileRef === 'string' && snapshot.profileRef.length > 0 &&
        snapshot.profileRef.length <= MAX_REF_LENGTH && REF.test(snapshot.profileRef))) &&
    (snapshot.policy === undefined || validSessionPolicy(snapshot.policy));
}

function validateResponseObject(value: ControlResponse): ControlResponse {
  if (!isPlainObject(value) || value.v !== CONTROL_PROTOCOL || !validId(value.id, 0) ||
    typeof value.ok !== 'boolean' ||
    (value.error !== undefined && (typeof value.error !== 'string' || value.error.length > MAX_REASON_LENGTH ||
      !CODE.test(value.error))) ||
    (value.epoch !== undefined && !isUuid(value.epoch)) ||
    (value.rev !== undefined && (typeof value.rev !== 'string' || value.rev.length > MAX_REVISION_LENGTH)) ||
    (value.snapshot !== undefined && !validSnapshot(value.snapshot)) ||
    (value.change !== undefined && (!value.ok || value.error !== undefined || value.epoch === undefined ||
      value.snapshot === undefined || (value.change !== 'applied' && value.change !== 'rebuild' &&
        value.change !== 'unchanged'))) ||
    (value.subscribed !== undefined && !validSubscribe(value.subscribed)) ||
    (value.logs !== undefined && !validLogPage(value.logs)) ||
    (value.groups !== undefined && !validGroupsPage(value.groups)) ||
    (value.connectionCounts !== undefined && !validConnectionCounts(value.connectionCounts)) ||
    (value.connections !== undefined && !validConnectionPage(value.connections)) ||
    (value.probe !== undefined && !validProbePage(value.probe)) ||
    (value.modeState !== undefined && !validModeState(value.modeState))) {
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
  if (raw['latestSeq'] !== undefined) page.latestSeq = raw['latestSeq'] as number;
  if (!validLogPage(page)) {
    throw new Error('invalid_log_page');
  }
  return page;
}

/** Validates JSON produced by native sessionGroups(offset, limit) at the Extension boundary. */
export function parseGroupsPageJson(text: string): GroupsPage {
  if (utf8Length(text) > MAX_RESPONSE_BYTES) {
    throw new Error('invalid_groups_page');
  }
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (!isPlainObject(raw) || raw['version'] !== 1) {
    throw new Error('invalid_groups_page');
  }
  const page: GroupsPage = {
    total: raw['total'] as number,
    offset: raw['offset'] as number,
    hasMore: raw['hasMore'] as boolean,
    nextOffset: raw['nextOffset'] as number,
    groups: raw['groups'] as NodeGroup[]
  };
  if (!validGroupsPage(page)) {
    throw new Error('invalid_groups_page');
  }
  return page;
}

/** Validates JSON produced by native sessionProbe(reqJson) at the Extension boundary. */
export function parseProbePageJson(text: string): ProbePage {
  if (utf8Length(text) > MAX_RESPONSE_BYTES) {
    throw new Error('invalid_probe_page');
  }
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (!isPlainObject(raw) || raw['version'] !== 1) {
    throw new Error('invalid_probe_page');
  }
  const page: ProbePage = {
    results: raw['results'] as ProbeNodeResult[]
  };
  if (!validProbePage(page)) {
    throw new Error('invalid_probe_page');
  }
  return page;
}

const MODE_NAME = /^[a-zA-Z0-9_-]{1,32}$/;

export function validSetModeArgs(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const args = value as SetModeArgs;
  return typeof args.mode === 'string' && MODE_NAME.test(args.mode) && Object.keys(value as Object).length === 1;
}

function validModeState(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const state = value as ModeState;
  return typeof state.current === 'string' && (state.current === '' || MODE_NAME.test(state.current)) &&
    Array.isArray(state.modes) && state.modes.length <= 32 &&
    state.modes.every((m: unknown) => typeof m === 'string' && MODE_NAME.test(m));
}

/** Validates JSON produced by native sessionGetMode() at the Extension boundary. */
export function parseModeStateJson(text: string): ModeState {
  if (utf8Length(text) > MAX_RESPONSE_BYTES) {
    throw new Error('invalid_mode_state');
  }
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (!isPlainObject(raw) || raw['version'] !== 1) {
    throw new Error('invalid_mode_state');
  }
  const state: ModeState = {
    current: raw['current'] as string,
    modes: raw['modes'] as string[]
  };
  if (!validModeState(state)) {
    throw new Error('invalid_mode_state');
  }
  return state;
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

export interface ConnectionArgs {
  action: 'counts' | 'list' | 'close' | 'close_all' | 'clear_closed';
  id?: string;
  page?: number;
  cursor?: string;
}

export interface ConnectionPage {
  records: ConnectionRecord[];
  cursor: string;
  next: number;
}

function validConnectionArgs(args?: ConnectionArgs): boolean {
  if (!args || !isPlainObject(args)) return false;
  const keys = Object.keys(args).length;
  if (args.action === 'list') {
    return keys === 1 || (keys === 3 && validId(args.page, 1) && isUuid(args.cursor));
  }
  if (args.action === 'close') return keys === 2 && isUuid(args.id);
  return keys === 1 && (args.action === 'counts' || args.action === 'close_all' || args.action === 'clear_closed');
}

function validRecord(r: ConnectionRecord): boolean {
  if (!isPlainObject(r) || !isUuid(r.id)) return false;
  const strings = [r.domain, r.destination, r.source, r.network, r.protocol, r.inbound,
    r.inboundType, r.rule, r.outbound, r.outboundType];
  const counters = [r.uploadBytes, r.downloadBytes, r.uploadRate, r.downloadRate];
  return strings.every((s: string) => typeof s === 'string') &&
    counters.every((s: string) => typeof s === 'string' && UINT64_DECIMAL.test(s) &&
      (s.length < 20 || s <= '18446744073709551615')) &&
    (r.ipVersion === 0 || r.ipVersion === 4 || r.ipVersion === 6) &&
    validId(r.createdAtMs, 0) && (r.closedAtMs === null || validId(r.closedAtMs, 0)) &&
    Array.isArray(r.chain) && r.chain.every((s: string) => typeof s === 'string');
}

function validConnectionPage(p: ConnectionPage): boolean {
  return isPlainObject(p) && isUuid(p.cursor) && (p.next === -1 || validId(p.next, 1)) &&
    Array.isArray(p.records) && p.records.length <= 128 && p.records.every(validRecord);
}

export function parseConnectionPageJson(text: string): ConnectionPage {
  if (utf8Length(text) > MAX_RESPONSE_BYTES) throw new Error('response_too_large');
  const page = JSON.parse(text) as ConnectionPage;
  if (!validConnectionPage(page)) throw new Error('invalid_connection_page');
  return page;
}

function validConnectionCounts(counts: ConnectionCounts): boolean {
  return isPlainObject(counts) && Object.keys(counts).length === 3 && validId(counts.active, 0) &&
    validId(counts.closed, 0) && validId(counts.all, 0) && counts.active + counts.closed === counts.all;
}

export function parseConnectionCountsJson(text: string): ConnectionCounts {
  if (text.length > 128) throw new Error('invalid_connection_counts');
  const counts = JSON.parse(text) as ConnectionCounts;
  if (!validConnectionCounts(counts)) throw new Error('invalid_connection_counts');
  return counts;
}
