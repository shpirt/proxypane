import { ConnectionCounts, ConnectionRecord } from './Connections';
import {
  ControlRequestFields, ConnectionArgs, CONTROL_PROTOCOL, ControlEvent, ControlMethod, ControlRequest, ControlResponse, encodeFrame, GroupsArgs, GroupsPage,
  isUuid, LogPage, LogsArgs, MAX_RESPONSE_BYTES, ModeState, parseServerMessage, ProbeArgs, ProbePage, SelectNodeArgs,
  ServerMessage, ServiceSnapshot, SetModeArgs, StartArgs, SubscribeArgs, TrafficSnapshot
} from './ControlProtocol';
import { ControlTransport, ControlTransportFactory, isEndpointGoneError } from './ControlTransport';
import { sameAppProxyPolicy, SessionPolicy } from './RoutingPolicy';
import { SessionIdentity } from './Session';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'syncing' | 'service_ended';

export interface ControlClientOptions {
  requestTimeoutMs?: number;
  stopTimeoutMs?: number;
  connectTimeoutMs?: number;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
}

export interface ControlClientObserver {
  onStatus?: (status: ConnectionStatus, detail?: string) => void;
  onSnapshot?: (snapshot: ServiceSnapshot) => void;
  onTraffic?: (traffic: TrafficSnapshot) => void;
  onServiceEnded?: (abnormal: boolean, lastSnapshot: ServiceSnapshot | undefined) => void;
}

export interface StopResult {
  ended: boolean;
  snapshot?: ServiceSnapshot;
}

interface PendingRequest {
  resolve: (value: ControlResponse) => void;
  reject: (reason: Error) => void;
  timer: number;
}

function validPositiveInt(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1 && value <= 2147483647;
}

function isCont(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

function decodeUtf8(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if (b0 >= 0xc2 && b0 <= 0xdf && i + 1 < bytes.length && isCont(bytes[i + 1])) {
      const cp = ((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f);
      out += String.fromCharCode(cp);
      i += 2;
    } else if (b0 >= 0xe0 && b0 <= 0xef && i + 2 < bytes.length && isCont(bytes[i + 1]) && isCont(bytes[i + 2])) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b0 === 0xe0 && b1 < 0xa0) || (b0 === 0xed && b1 >= 0xa0)) {
        out += '\ufffd';
        i += 1;
      } else {
        const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
        out += String.fromCharCode(cp);
        i += 3;
      }
    } else if (b0 >= 0xf0 && b0 <= 0xf4 && i + 3 < bytes.length &&
      isCont(bytes[i + 1]) && isCont(bytes[i + 2]) && isCont(bytes[i + 3])) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if ((b0 === 0xf0 && b1 < 0x90) || (b0 === 0xf4 && b1 > 0x8f)) {
        out += '\ufffd';
        i += 1;
      } else {
        const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
        const offset = cp - 0x10000;
        out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
        i += 4;
      }
    } else {
      out += '\ufffd';
      i += 1;
    }
  }
  return out;
}

/** Accumulates raw bytes and extracts newline-delimited frames within MAX_RESPONSE_BYTES. */
class ByteFrameReader {
  private buffer: Uint8Array = new Uint8Array(0);

  push(chunk: Uint8Array): string[] | undefined {
    const merged = new Uint8Array(this.buffer.length + chunk.length);
    merged.set(this.buffer, 0);
    merged.set(chunk, this.buffer.length);
    const lines: string[] = [];
    let start = 0;
    for (let i = 0; i < merged.length; i++) {
      if (merged[i] === 0x0a) {
        const frameLen = i - start;
        if (frameLen > MAX_RESPONSE_BYTES) {
          return undefined;
        }
        lines.push(decodeUtf8(merged.subarray(start, i)));
        start = i + 1;
      }
    }
    const remaining = merged.length - start;
    if (remaining > MAX_RESPONSE_BYTES) {
      return undefined;
    }
    this.buffer = merged.slice(start);
    return lines;
  }
}

function isTerminalSnapshot(snapshot: ServiceSnapshot | undefined): boolean {
  return snapshot !== undefined && snapshot.phase === 'ending' &&
    (snapshot.session.state === 'Idle' || snapshot.session.state === 'Failed');
}

function isRunning(snapshot: ServiceSnapshot): boolean {
  return snapshot.phase === 'session' && snapshot.session.state === 'Connected' &&
    snapshot.session.operationId !== '' && snapshot.session.error === 'none';
}

function samePolicy(a?: SessionPolicy, b?: SessionPolicy): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.routingMode === b.routingMode && a.dnsStrategy === b.dnsStrategy &&
    a.globalOutbound === b.globalOutbound && sameAppProxyPolicy(a, b);
}

function sameRunningSession(a: ServiceSnapshot, b: ServiceSnapshot): boolean {
  return a.session.operationId === b.session.operationId && a.profileRef === b.profileRef &&
    samePolicy(a.policy, b.policy);
}

/** UI-side control client (ADR 0007): multiplexes requests and state/traffic events, never
 * accepts late/unsolicited replies, drops the transport on timeout/EOF, and recovers with a fresh
 * transport instance and backoff before re-subscribing.
 */
export class ControlSessionClient {
  private static readonly MAX_INITIAL_ATTACH_RETRIES = 3;
  private static readonly MAX_STOP_VERIFY_RETRIES = 4;

  private readonly requestTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly reconnectMinMs: number;
  private readonly reconnectMaxMs: number;

  private transport: ControlTransport | undefined = undefined;
  private generation: number = 0;
  private handshaking: boolean = false;
  private opToken: number = 0;
  private reader: ByteFrameReader = new ByteFrameReader();
  private nextId: number = 1;
  private pending: Map<number, PendingRequest> = new Map<number, PendingRequest>();

  private status: ConnectionStatus = 'disconnected';
  private endpointPath: string = '';
  private revision: string = '';
  private epoch: string = '';
  private lastEventSeq: number = 0;
  private lastSnapshot: ServiceSnapshot | undefined = undefined;
  private lastSnapshotEpoch: string = '';
  private desiredSubscription: SubscribeArgs | undefined = undefined;
  private stopIntent: 'manual' | SessionIdentity | undefined = undefined;
  private closed: boolean = false;
  private reconnectTimer: number | undefined = undefined;
  private stopVerifyTimer: number | undefined = undefined;
  private stopVerifyRemaining: number = 0;
  private stopVerifyBackoffMs: number = 0;
  private retryTimer: number | undefined = undefined;
  private retryWake: (() => void) | undefined = undefined;
  private verifyInFlight: Promise<ServiceSnapshot | undefined> | undefined = undefined;
  private remainingReconnectAttempts: number | undefined = undefined;
  private backoffMs: number;

  constructor(private readonly factory: ControlTransportFactory,
    private readonly observer: ControlClientObserver = {}, options: ControlClientOptions = {}) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 3000;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 11000;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 2000;
    this.reconnectMinMs = options.reconnectMinMs ?? 500;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 4000;
    if (!validPositiveInt(this.requestTimeoutMs) || !validPositiveInt(this.stopTimeoutMs) ||
      !validPositiveInt(this.connectTimeoutMs) || !validPositiveInt(this.reconnectMinMs) ||
      !validPositiveInt(this.reconnectMaxMs) || this.reconnectMaxMs < this.reconnectMinMs) {
      throw new Error('invalid_client_options');
    }
    this.backoffMs = this.reconnectMinMs;
  }

  get connected(): boolean {
    return this.transport !== undefined && !this.handshaking && this.status === 'connected';
  }

  get connectionStatus(): ConnectionStatus {
    return this.status;
  }

  get currentEpoch(): string {
    return this.epoch;
  }

  get snapshot(): ServiceSnapshot | undefined {
    return this.lastSnapshot;
  }

  private isCurrentSessionTerminal(): boolean {
    return this.epoch !== '' && this.lastSnapshotEpoch === this.epoch && isTerminalSnapshot(this.lastSnapshot);
  }

  private clearSessionIdentity(): void {
    this.epoch = '';
    this.lastEventSeq = 0;
    this.lastSnapshotEpoch = '';
  }

  private setStatus(next: ConnectionStatus, detail?: string): void {
    this.status = next;
    if (this.observer.onStatus) {
      this.observer.onStatus(next, detail);
    }
  }

  // Check the reply before publishing it or resolving the caller's promise.
  // An event may already have confirmed this reload in the same transport read.
  private writeReplyError(
    origin: ServiceSnapshot | undefined, request: ControlRequest, response: ControlResponse
  ): string {
    const current = this.lastSnapshot;
    if (this.stopIntent || !origin || !current || !isRunning(origin) || !isRunning(current)) {
      return 'stale_operation';
    }
    if (response.epoch !== this.epoch) return 'invalid_response';
    const advanced = current.session.operationId !== origin.session.operationId ||
      current.profileRef !== origin.profileRef;
    const ack = response.snapshot;
    const reload = request.reload;
    if (!reload) {
      if (advanced) return 'stale_operation';
      if (ack && (!isRunning(ack) || ack.session.operationId !== origin.session.operationId ||
        ack.profileRef !== origin.profileRef)) return 'invalid_response';
      return '';
    }
    const change = response.change;
    // The first groups read may discover the live member after we sent reload.
    // Only a state update for the original operation can fill that blank, never the reply itself.
    const baseline = !advanced && origin.policy?.globalOutbound === '' && current.policy?.globalOutbound ?
      { ...origin.policy, globalOutbound: current.policy.globalOutbound } : origin.policy;
    let expectedPolicy = change === 'rebuild' ? baseline : reload.policy;
    if (change === 'unchanged' && expectedPolicy && baseline && expectedPolicy.routingMode === baseline.routingMode &&
      (expectedPolicy.routingMode !== 'global' || !expectedPolicy.globalOutbound)) {
      expectedPolicy = { ...expectedPolicy, globalOutbound: baseline.globalOutbound };
    }
    if (!change || !ack || !isRunning(ack) || !ack.profileRef ||
      ack.session.operationId !== (change === 'applied' ? reload.op : origin.session.operationId) ||
      ack.profileRef !== (change === 'rebuild' ? origin.profileRef : reload.profileRef) ||
      (change === 'unchanged' && ack.profileRef !== origin.profileRef) ||
      !samePolicy(ack.policy, expectedPolicy)) {
      return 'invalid_response';
    }
    if ((advanced || (change !== 'applied' && !samePolicy(current.policy, baseline))) &&
      !sameRunningSession(current, ack)) return 'stale_operation';
    return '';
  }

  private adoptSnapshot(snapshot: ServiceSnapshot | undefined, epochForSnapshot: string = this.epoch): void {
    if (snapshot === undefined) {
      return;
    }
    const current = this.lastSnapshot;
    if (current !== undefined && epochForSnapshot !== '' && this.lastSnapshotEpoch === epochForSnapshot &&
      current.session.operationId !== '' && current.session.operationId === snapshot.session.operationId) {
      const currentTerminal = current.phase === 'ending' ||
        current.session.state === 'Idle' || current.session.state === 'Failed';
      const nextTerminal = snapshot.phase === 'ending' ||
        snapshot.session.state === 'Idle' || snapshot.session.state === 'Failed';
      if (currentTerminal && !nextTerminal) {
        return;
      }
      if ((current.session.state === 'Stopping' || current.session.state === 'Failed') &&
        (snapshot.session.state === 'Starting' || snapshot.session.state === 'Connected')) {
        return;
      }
    }
    this.lastSnapshot = snapshot;
    this.lastSnapshotEpoch = epochForSnapshot;
    if (this.observer.onSnapshot) {
      this.observer.onSnapshot(snapshot);
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }

  private clearStopVerifyTimer(): void {
    if (this.stopVerifyTimer !== undefined) {
      clearTimeout(this.stopVerifyTimer);
      this.stopVerifyTimer = undefined;
    }
  }

  private cancelRetrySleep(): void {
    if (this.retryTimer !== undefined) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
    if (this.retryWake !== undefined) {
      const wake = this.retryWake;
      this.retryWake = undefined;
      wake();
    }
  }

  private sleepRetry(ms: number): Promise<void> {
    this.cancelRetrySleep();
    return new Promise<void>((resolve: () => void) => {
      this.retryWake = resolve;
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        this.retryWake = undefined;
        resolve();
      }, ms);
    });
  }

  // One client belongs to one installation and core. Validate before cancelling
  // pending work or reusing an already authenticated connection.
  private bindEndpoint(path: string, revision: string): void {
    if ((this.endpointPath !== '' && path !== this.endpointPath) ||
      (this.revision !== '' && revision !== this.revision)) {
      throw new Error('control identity mismatch');
    }
    this.endpointPath = path;
    this.revision = revision;
  }

  /** Attaches to an already-running Extension without starting one. Returns undefined if no
   * endpoint exists (service_ended). */
  async attach(path: string, revision: string): Promise<ServiceSnapshot | undefined> {
    if (this.closed) {
      throw new Error('client closed');
    }
    this.bindEndpoint(path, revision);
    const token = ++this.opToken;
    const wasSyncing = this.status === 'syncing';
    this.stopIntent = undefined;
    this.cancelRetrySleep();
    this.clearReconnectTimer();
    this.clearStopVerifyTimer();
    if (this.connected) {
      const response = await this.request('snapshot');
      if (!response.ok || response.snapshot === undefined) {
        throw new Error(response.error ?? 'snapshot_failed');
      }
      return this.lastSnapshot;
    }
    this.setStatus('connecting');
    try {
      const hello = await this.connectOnce(path, revision);
      if (token !== this.opToken) {
        throw new Error('attach aborted');
      }
      if (this.closed || this.stopIntent) {
        await this.dropTransport('attach aborted');
        throw new Error('attach aborted');
      }
      this.backoffMs = this.reconnectMinMs;
      this.remainingReconnectAttempts = undefined;
      this.setStatus('connected');
      return hello.snapshot;
    } catch (error) {
      if (this.closed || this.stopIntent || token !== this.opToken) {
        throw error as Error;
      }
      if (isEndpointGoneError(error as Object)) {
        this.remainingReconnectAttempts = undefined;
        this.clearSessionIdentity();
        this.setStatus('service_ended', 'endpoint gone');
        return undefined;
      }
      const message = (error as Error)?.message ?? 'attach failed';
      if (!wasSyncing) {
        this.remainingReconnectAttempts = ControlSessionClient.MAX_INITIAL_ATTACH_RETRIES;
      }
      this.setStatus('syncing', message);
      this.scheduleReconnect();
      throw error as Error;
    }
  }

  /** Permission denial ends the startup handshake without issuing a service stop. */
  cancelConnectRetry(): void {
    if (this.closed || this.stopIntent || this.status !== 'connecting') {
      return;
    }
    this.opToken++;
    this.cancelRetrySleep();
    this.dropTransport('authorization denied').catch(() => {});
    this.setStatus('disconnected');
  }

  /** Connects to a starting Extension, retrying until deadlineMs at >= reconnectMinMs. */
  async connectWithRetry(path: string, revision: string, deadlineMs: number): Promise<ServiceSnapshot> {
    if (this.closed) {
      throw new Error('client closed');
    }
    this.bindEndpoint(path, revision);
    const token = ++this.opToken;
    this.stopIntent = undefined;
    this.lastSnapshot = undefined;
    this.clearSessionIdentity();
    this.cancelRetrySleep();
    this.clearReconnectTimer();
    this.clearStopVerifyTimer();
    this.remainingReconnectAttempts = undefined;
    this.setStatus('connecting');
    const until = Date.now() + deadlineMs;
    let lastError = '';
    while (!this.closed && !this.stopIntent && token === this.opToken && Date.now() < until) {
      try {
        const hello = await this.connectOnce(path, revision);
        if (token !== this.opToken) {
          throw new Error('connect aborted');
        }
        if (this.closed || this.stopIntent) {
          await this.dropTransport('connect aborted');
          throw new Error('connect aborted');
        }
        this.backoffMs = this.reconnectMinMs;
        this.setStatus('connected');
        return hello.snapshot as ServiceSnapshot;
      } catch (error) {
        lastError = (error as Error)?.message ?? 'unknown';
        if (this.closed || this.stopIntent || token !== this.opToken) {
          break;
        }
        await this.sleepRetry(this.reconnectMinMs);
      }
    }
    if (!this.closed && !this.stopIntent && token === this.opToken) {
      this.setStatus('disconnected', lastError);
    }
    throw new Error(`no service: ${lastError}`.slice(0, 120));
  }

  /** Probes an existing connection or stalled reconnect on foreground resume so a killed service
   * does not leave the UI stuck in Connected or syncing. Deduplicates concurrent calls (e.g.
   * onPageShow + onForeground firing back-to-back). */
  verifyConnection(): Promise<ServiceSnapshot | undefined> {
    if (this.closed || (this.stopIntent && this.status !== 'syncing')) {
      return Promise.resolve(undefined);
    }
    if (this.verifyInFlight !== undefined) {
      return this.verifyInFlight;
    }
    const run = this.runVerifyConnection().finally(() => {
      if (this.verifyInFlight === run) {
        this.verifyInFlight = undefined;
      }
    });
    this.verifyInFlight = run;
    return run;
  }

  private async runVerifyConnection(): Promise<ServiceSnapshot | undefined> {
    if (this.closed || (this.stopIntent && this.status !== 'syncing')) {
      return undefined;
    }
    if (this.stopIntent && this.status === 'syncing') {
      if (!this.handshaking && this.endpointPath !== '' && this.revision !== '') {
        this.clearStopVerifyTimer();
        return await this.probeStopTermination();
      }
      return this.lastSnapshot;
    }
    if (this.connected) {
      try {
        const response = await this.request('snapshot');
        if (!response.ok || response.snapshot === undefined) {
          throw new Error(response.error ?? 'snapshot_failed');
        }
        return this.lastSnapshot;
      } catch (_error) {
        if (!this.closed && !this.stopIntent && this.endpointPath !== '' && this.revision !== '') {
          this.clearReconnectTimer();
          await this.tryReconnect();
        }
        return this.lastSnapshot;
      }
    }
    if (this.status === 'syncing' && !this.handshaking && this.endpointPath !== '' && this.revision !== '') {
      this.clearReconnectTimer();
      await this.tryReconnect();
      return this.lastSnapshot;
    }
    return undefined;
  }

  async start(op: string, profileRef: string, policy?: SessionPolicy): Promise<ServiceSnapshot> {
    this.stopIntent = undefined;
    const args: StartArgs = policy !== undefined ?
      { op: op, profileRef: profileRef, policy: policy } :
      { op: op, profileRef: profileRef };
    const response = await this.request('start', { start: args });
    if (!response.ok || response.snapshot === undefined) {
      throw new Error(response.error ?? 'start_refused');
    }
    return response.snapshot;
  }

  async reload(op: string, profileRef: string, policy?: SessionPolicy, expectedOp?: string):
    Promise<ServiceSnapshot | 'rebuild' | 'unchanged'> {
    const args: StartArgs = policy !== undefined ?
      { op: op, profileRef: profileRef, policy: policy } :
      { op: op, profileRef: profileRef };
    const response = await this.request('reload', { reload: args, expectedOp });
    if (!response.ok || response.snapshot === undefined) {
      throw new Error(response.error ?? 'reload_failed');
    }
    return response.change === 'rebuild' || response.change === 'unchanged' ? response.change : response.snapshot;
  }

  async subscribe(args: SubscribeArgs): Promise<ServiceSnapshot> {
    this.desiredSubscription = { state: args.state, traffic: args.traffic };
    const response = await this.request('subscribe', { subscribe: args });
    if (!response.ok || response.snapshot === undefined) {
      throw new Error(response.error ?? 'subscribe_refused');
    }
    return response.snapshot;
  }

  async unsubscribe(): Promise<void> {
    this.desiredSubscription = undefined;
    if (!this.connected) {
      return;
    }
    await this.request('unsubscribe');
  }

  async pullLogs(afterSeq: number, limit: number, clear: boolean = false): Promise<LogPage> {
    const args: LogsArgs = { afterSeq: afterSeq, limit: limit };
    if (clear) args.clear = true;
    const response = await this.request('logs', { logs: args });
    if (!response.ok || response.logs === undefined) {
      throw new Error(response.error ?? 'logs_failed');
    }
    return response.logs;
  }

  async listGroups(offset: number = 0, limit: number = 16): Promise<GroupsPage> {
    const args: GroupsArgs = { offset: offset, limit: limit };
    const response = await this.request('groups', { groups: args });
    if (!response.ok || response.groups === undefined) {
      throw new Error(response.error ?? 'groups_failed');
    }
    return response.groups;
  }

  async selectNode(groupId: string, nodeId: string, expectedOp?: string): Promise<ServiceSnapshot> {
    const args: SelectNodeArgs = { groupId: groupId, nodeId: nodeId };
    const response = await this.request('select', { select: args, expectedOp });
    if (!response.ok) {
      throw new Error(response.error ?? 'select_failed');
    }
    return (response.snapshot ?? this.lastSnapshot) as ServiceSnapshot;
  }

  async connectionCounts(): Promise<ConnectionCounts> {
    const response = await this.request('connections', { connections: { action: 'counts' } });
    if (!response.ok || !response.connectionCounts) throw new Error(response.error ?? 'connections_failed');
    return response.connectionCounts;
  }

  async listConnections(current?: () => boolean): Promise<ConnectionRecord[]> {
    let args: ConnectionArgs = { action: 'list' };
    const records: ConnectionRecord[] = [];
    while (true) {
      const response = await this.request('connections', { connections: args });
      const page = response.connections;
      if (!response.ok || !page) throw new Error(response.error ?? 'connections_failed');
      if ((args.cursor !== undefined && page.cursor !== args.cursor) ||
        (page.next !== -1 && page.next !== (args.page ?? 0) + 1)) throw new Error('invalid_cursor');
      records.push(...page.records);
      if (page.next === -1) return records;
      if (current !== undefined && !current()) throw new Error('connections_cancelled');
      args = { action: 'list', cursor: page.cursor, page: page.next };
    }
  }

  async changeConnections(args: ConnectionArgs): Promise<void> {
    const response = await this.request('connections', { connections: args });
    if (!response.ok) throw new Error(response.error ?? 'connections_failed');
  }

  async probeNodes(args: ProbeArgs): Promise<ProbePage> {
    const response = await this.request('probe', { probe: args });
    if (!response.ok || response.probe === undefined) {
      throw new Error(response.error ?? 'probe_failed');
    }
    return response.probe;
  }

  async getMode(): Promise<ModeState> {
    const response = await this.request('get_mode');
    if (!response.ok || response.modeState === undefined) {
      throw new Error(response.error ?? 'mode_unavailable');
    }
    return response.modeState;
  }

  async setMode(mode: string, expectedOp?: string): Promise<void> {
    const args: SetModeArgs = { mode: mode };
    const response = await this.request('set_mode', { mode: args, expectedOp });
    if (!response.ok) {
      throw new Error(response.error ?? 'mode_set_failed');
    }
  }

  private matchesStopTarget(target: SessionIdentity): boolean {
    return this.epoch === target.epoch && this.lastSnapshotEpoch === target.epoch &&
      this.lastSnapshot?.session.operationId === target.operationId;
  }

  private finishStop(): void {
    this.stopIntent = undefined;
    this.desiredSubscription = undefined;
    this.clearStopVerifyTimer();
  }

  // A replacement owns the open connection. A new transport needs its own
  // subscription, while an already subscribed connection can continue as is.
  private async resumeAfterRefusedStop(token: number, reconnected: boolean): Promise<void> {
    if (this.closed || token !== this.opToken) return;
    this.stopIntent = undefined;
    this.clearStopVerifyTimer();
    if (this.transport === undefined) {
      this.scheduleReconnect();
      return;
    }
    if (reconnected && this.desiredSubscription && this.lastSnapshot?.phase !== 'ending') {
      try {
        await this.subscribe(this.desiredSubscription);
      } catch (_error) {
        if (token === this.opToken && this.transport) this.handleConnectionLoss('resubscribe failed');
        return;
      }
    }
    if (token === this.opToken && this.transport && !this.connected) this.setStatus('connected');
  }

  /** An automatic stop stays bound to the process and operation captured by the caller.
   * An explicit disconnect can still stop whichever session answers the handshake. */
  async stop(path?: string, revision?: string, expected?: SessionIdentity): Promise<StopResult> {
    if (this.closed) {
      throw new Error('client closed');
    }
    this.bindEndpoint(path ?? this.endpointPath, revision ?? this.revision);
    const target = expected === undefined ? undefined : { ...expected };
    if (target && (!isUuid(target.epoch) || !isUuid(target.operationId) || !this.endpointPath || !this.revision ||
      this.status === 'connecting' || this.stopIntent === 'manual' ||
      (this.epoch !== '' && !this.matchesStopTarget(target)))) {
      throw new Error('stale_operation');
    }
    const token = ++this.opToken;
    this.stopIntent = target ?? 'manual';
    if (!target) this.desiredSubscription = undefined;
    this.cancelRetrySleep();
    this.clearReconnectTimer();
    this.clearStopVerifyTimer();
    this.remainingReconnectAttempts = undefined;
    const reconnecting = !this.connected;
    if (reconnecting) {
      if (this.endpointPath === '' || this.revision === '') {
        this.finishStop();
        this.clearSessionIdentity();
        this.setStatus('service_ended', 'no endpoint');
        return { ended: true, snapshot: this.lastSnapshot };
      }
      this.setStatus('syncing', 'reconnecting for stop');
      try {
        await this.connectOnce(this.endpointPath, this.revision);
        if (this.closed || token !== this.opToken) {
          throw new Error('stop aborted');
        }
        if (!target || this.matchesStopTarget(target)) this.setStatus('connected');
      } catch (error) {
        if (this.closed || token !== this.opToken) {
          throw error as Error;
        }
        if (isEndpointGoneError(error as Object)) {
          this.finishStop();
          this.clearSessionIdentity();
          this.setStatus('service_ended', 'endpoint gone');
          if (this.observer.onServiceEnded) {
            this.observer.onServiceEnded(false, this.lastSnapshot);
          }
          return { ended: true, snapshot: this.lastSnapshot };
        }
        this.setStatus('syncing', 'stop reconnect failed');
        this.startStopVerify();
        throw error as Error;
      }
    }
    let response: ControlResponse;
    try {
      if (this.closed || token !== this.opToken) throw new Error('stop aborted');
      if (target && !this.matchesStopTarget(target)) throw new Error('stale_operation');
      response = await this.request('stop', { expectedOp: target?.operationId });
      if (this.closed || token !== this.opToken) throw new Error('stop aborted');
      if (!response.ok && response.error !== 'already_stopping') {
        throw new Error(response.error ?? 'stop_refused');
      }
      // EOF can publish the terminal state and clear the epoch in this same
      // read, before the continuation of the already validated reply runs.
      if (this.status === 'service_ended' && isTerminalSnapshot(this.lastSnapshot) &&
        response.snapshot?.session.operationId === this.lastSnapshot?.session.operationId) {
        return { ended: true, snapshot: this.lastSnapshot };
      }
      if (target && !this.matchesStopTarget(target)) throw new Error('stale_operation');
    } catch (error) {
      // A lost transport continues bounded verification of this exact target.
      if (target && this.transport) await this.resumeAfterRefusedStop(token, reconnecting);
      throw error as Error;
    }
    if (response.snapshot !== undefined && isTerminalSnapshot(response.snapshot)) {
      this.finishStop();
      await this.dropTransport('stop terminal');
      if (this.closed || token !== this.opToken) throw new Error('stop aborted');
      this.clearSessionIdentity();
      this.setStatus('service_ended', 'stopped');
      if (this.observer.onServiceEnded) {
        this.observer.onServiceEnded(false, this.lastSnapshot);
      }
      return { ended: true, snapshot: response.snapshot };
    }
    // Stopping (including already_stopping) may be the last frame we receive.
    // Retire this transport and use the same bounded hello probes as a stop timeout.
    if (this.stopIntent && this.status === 'connected') {
      this.handleConnectionLoss('stop pending');
    }
    return { ended: false, snapshot: response.snapshot };
  }

  async close(): Promise<void> {
    this.opToken++;
    this.closed = true;
    this.desiredSubscription = undefined;
    this.remainingReconnectAttempts = undefined;
    this.cancelRetrySleep();
    this.clearReconnectTimer();
    this.clearStopVerifyTimer();
    await this.dropTransport('closed by client');
    this.setStatus('disconnected', 'closed');
  }

  private async connectOnce(path: string, revision: string): Promise<ControlResponse> {
    const token = this.opToken;
    await this.dropTransport('replacing transport');
    if (this.closed || token !== this.opToken) {
      throw new Error('connect aborted');
    }
    const transport = this.factory();
    const gen = ++this.generation;
    this.reader = new ByteFrameReader();
    this.handshaking = true;
    try {
      transport.onData((chunk: Uint8Array) => {
        if (this.generation !== gen || this.transport !== transport) {
          return;
        }
        const lines = this.reader.push(chunk);
        if (lines === undefined) {
          if (this.handshaking) {
            this.dropTransport('response frame too large').catch(() => {});
          } else {
            this.handleConnectionLoss('response frame too large');
          }
          return;
        }
        for (const line of lines) {
          this.dispatch(line, gen);
        }
      });
      transport.onClose((reason: string) => {
        if (this.generation !== gen || this.transport !== transport) {
          return;
        }
        if (this.handshaking) {
          this.dropTransport(reason).catch(() => {});
        } else {
          this.handleConnectionLoss(reason);
        }
      });
      try {
        await transport.connect(path, this.connectTimeoutMs);
      } catch (error) {
        await transport.close().catch(() => {});
        throw error as Error;
      }
      if (this.closed || this.generation !== gen) {
        await transport.close().catch(() => {});
        throw new Error('client closed');
      }
      this.transport = transport;
      let hello: ControlResponse;
      try {
        hello = await this.request('hello', { rev: revision });
      } catch (error) {
        if (this.generation === gen) {
          await this.dropTransport('hello failed');
        }
        throw error as Error;
      }
      if (this.generation !== gen || this.opToken !== token) {
        throw new Error('connect aborted');
      }
      if (!hello.ok || !hello.epoch || hello.rev !== revision || hello.snapshot === undefined) {
        if (this.generation === gen) {
          await this.dropTransport('hello refused');
        }
        throw new Error('hello refused: ' + (hello.error ?? 'revision mismatch'));
      }
      if (this.epoch !== hello.epoch) {
        this.epoch = hello.epoch;
        this.lastEventSeq = 0;
      }
      this.adoptSnapshot(hello.snapshot, hello.epoch);
      return hello;
    } finally {
      if (this.generation === gen) {
        this.handshaking = false;
      }
    }
  }

  private request(method: ControlMethod, fields: ControlRequestFields = {}): Promise<ControlResponse> {
    if (this.closed) {
      return Promise.reject(new Error('client closed'));
    }
    const transport = this.transport;
    if (transport === undefined) {
      return Promise.reject(new Error('not connected'));
    }
    const id = this.nextId++;
    const req: ControlRequest = { v: CONTROL_PROTOCOL, id: id, m: method };
    if (method === 'hello') {
      req.rev = fields.rev ?? '';
    } else {
      req.epoch = this.epoch;
    }
    req.connections = fields.connections;
    req.start = fields.start;
    req.subscribe = fields.subscribe;
    req.logs = fields.logs;
    req.groups = fields.groups;
    req.select = fields.select;
    req.probe = fields.probe;
    req.mode = fields.mode;
    req.reload = fields.reload;
    const writing = method === 'reload' || method === 'select' || method === 'set_mode';
    const origin = writing ? this.lastSnapshot : undefined;
    if (writing && (this.stopIntent || (fields.expectedOp !== undefined &&
      (!origin || !isRunning(origin) || origin.session.operationId !== fields.expectedOp)))) {
      return Promise.reject(new Error('stale_operation'));
    }
    req.expectedOp = fields.expectedOp;
    const probe = fields.probe;
    const timeoutMs = (method === 'stop' || method === 'reload') ? this.stopTimeoutMs :
      method === 'probe' && probe !== undefined ?
        Math.max(this.requestTimeoutMs, Math.min(20000, probe.timeoutMs * 3 + 3000)) :
        this.requestTimeoutMs;
    return new Promise<ControlResponse>((resolve: (value: ControlResponse) => void,
      reject: (reason: Error) => void) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // ADR 0007 item 8: discard the timed-out transport instance and resync with a fresh one.
        if (method !== 'hello' && !this.handshaking) {
          this.handleConnectionLoss(`${method} timed out`);
        }
        reject(new Error(`${method} timed out; state unknown`));
      }, timeoutMs);
      const accept = (response: ControlResponse): void => {
        if (response.change !== undefined && method !== 'reload') {
          reject(new Error('invalid_response'));
          return;
        }
        if (writing && response.ok) {
          const error = this.writeReplyError(origin, req, response);
          if (error) {
            reject(new Error(error));
            return;
          }
        }
        if (method === 'stop' && req.expectedOp !== undefined &&
          (response.epoch !== req.epoch || this.lastSnapshot?.session.operationId !== req.expectedOp ||
            ((response.ok || response.error === 'already_stopping') &&
              response.snapshot?.session.operationId !== req.expectedOp))) {
          reject(new Error('stale_operation'));
          return;
        }
        resolve(response);
        // Adopt replies in frame order, not in a later continuation. If an event for this
        // op already advanced the session, do not replay a stale Starting acknowledgement.
        if (method === 'start') {
          const ack = response.snapshot;
          const current = this.lastSnapshot;
          const staleAdmission = ack !== undefined && current !== undefined &&
            current.session.operationId === ack.session.operationId && ack.phase === 'session' &&
            (ack.session.state === 'Starting' || ack.session.state === 'Connected') &&
            (current.phase === 'ending' || current.session.state === 'Failed' || current.session.state === 'Stopping' ||
              (current.session.state === 'Connected' && ack.session.state === 'Starting'));
          if (!staleAdmission) { this.adoptSnapshot(ack); }
        } else if (writing) {
          const ack = response.snapshot;
          if (response.ok && ack && response.change !== 'rebuild') {
            const current = this.lastSnapshot;
            if (method !== 'reload' || !current || !sameRunningSession(current, ack)) this.adoptSnapshot(ack);
          } else if (!response.ok && ack && (ack.session.state === 'Stopping' || isTerminalSnapshot(ack)) &&
            response.epoch === this.epoch && origin && origin === this.lastSnapshot &&
            ack.session.operationId === origin.session.operationId && ack.profileRef === origin.profileRef) {
            this.adoptSnapshot(ack);
          }
        } else if (method === 'subscribe' || method === 'unsubscribe' || method === 'stop' ||
          method === 'snapshot') {
          this.adoptSnapshot(response.snapshot);
        }
      };
      this.pending.set(id, { resolve: accept, reject: reject, timer: timer });
      transport.send(encodeFrame(req)).catch((error: Error) => {
        if (this.pending.has(id)) {
          clearTimeout(timer);
          this.pending.delete(id);
          if (method !== 'hello' && !this.handshaking) {
            this.handleConnectionLoss('send failed');
          }
          reject(new Error('send failed: ' + (error?.message ?? 'unknown')));
        }
      });
    });
  }

  private dispatch(line: string, gen: number): void {
    if (this.generation !== gen) {
      return;
    }
    let message: ServerMessage;
    try {
      message = parseServerMessage(line);
    } catch (_error) {
      if (this.handshaking) {
        this.dropTransport('invalid response').catch(() => {});
      } else {
        this.handleConnectionLoss('invalid response');
      }
      return;
    }
    if (message.kind === 'response') {
      if (!this.handshaking && message.response.epoch !== undefined && message.response.epoch !== this.epoch) {
        this.handleConnectionLoss('epoch mismatch');
        return;
      }
      const pending = this.pending.get(message.response.id);
      if (pending !== undefined) {
        clearTimeout(pending.timer);
        this.pending.delete(message.response.id);
        pending.resolve(message.response);
      }
      // Late or unsolicited replies without a pending request are never accepted.
      return;
    }
    if (!this.handshaking) {
      this.handleEvent(message.event);
    }
  }

  private handleEvent(event: ControlEvent): void {
    if (event.epoch !== this.epoch || event.seq <= this.lastEventSeq) {
      return;
    }
    this.lastEventSeq = event.seq;
    if (event.ev === 'state' && event.snapshot !== undefined) {
      this.adoptSnapshot(event.snapshot, event.epoch);
    } else if (event.ev === 'traffic' && event.traffic !== undefined && this.observer.onTraffic) {
      this.observer.onTraffic(event.traffic);
    }
  }

  private handleConnectionLoss(reason: string): void {
    const hadTransport = this.transport !== undefined || this.pending.size > 0;
    this.dropTransport(reason).catch(() => {});
    if (!hadTransport && this.status !== 'connected') {
      return;
    }
    if (this.isCurrentSessionTerminal()) {
      this.finishStop();
      this.clearSessionIdentity();
      this.setStatus('service_ended', reason);
      if (this.observer.onServiceEnded) {
        this.observer.onServiceEnded(false, this.lastSnapshot);
      }
      return;
    }
    this.setStatus('syncing', reason);
    if (!this.closed && this.endpointPath !== '' && this.revision !== '') {
      if (this.stopIntent) {
        this.startStopVerify();
      } else {
        this.scheduleReconnect();
      }
    }
  }

  private startStopVerify(): void {
    if (this.closed || !this.stopIntent || this.endpointPath === '' || this.revision === '') {
      return;
    }
    this.stopVerifyRemaining = ControlSessionClient.MAX_STOP_VERIFY_RETRIES;
    this.stopVerifyBackoffMs = this.reconnectMinMs;
    this.scheduleStopVerify();
  }

  private scheduleStopVerify(): void {
    if (this.stopVerifyTimer !== undefined || this.closed || !this.stopIntent || this.stopVerifyRemaining <= 0) {
      return;
    }
    this.stopVerifyRemaining -= 1;
    const delay = this.stopVerifyBackoffMs;
    this.stopVerifyBackoffMs = Math.min(this.reconnectMaxMs, this.stopVerifyBackoffMs * 2);
    this.stopVerifyTimer = setTimeout(() => {
      this.stopVerifyTimer = undefined;
      this.probeStopTermination().catch(() => {});
    }, delay);
  }

  private async probeStopTermination(): Promise<ServiceSnapshot | undefined> {
    if (this.closed || !this.stopIntent || this.transport !== undefined || this.handshaking ||
      this.endpointPath === '' || this.revision === '') {
      return this.lastSnapshot;
    }
    const token = this.opToken;
    try {
      const hello = await this.connectOnce(this.endpointPath, this.revision);
      if (token !== this.opToken || this.closed || !this.stopIntent) return this.lastSnapshot;
      if (this.stopIntent !== 'manual' && !this.matchesStopTarget(this.stopIntent)) {
        await this.resumeAfterRefusedStop(token, true);
        return this.lastSnapshot;
      }
      await this.dropTransport('stop verify probe');
      if (token !== this.opToken || this.closed || !this.stopIntent) return this.lastSnapshot;
      const snap = hello.snapshot;
      if (snap !== undefined && (snap.phase === 'ending' || snap.session.state === 'Idle' ||
        snap.session.state === 'Failed')) {
        this.finishStop();
        this.clearSessionIdentity();
        this.setStatus('service_ended', 'stopped');
        if (this.observer.onServiceEnded) {
          this.observer.onServiceEnded(false, this.lastSnapshot);
        }
        return this.lastSnapshot;
      }
      this.setStatus('syncing', 'stop still pending');
      this.scheduleStopVerify();
      return this.lastSnapshot;
    } catch (error) {
      if (this.closed || !this.stopIntent || token !== this.opToken) {
        return this.lastSnapshot;
      }
      await this.dropTransport('stop verify failed');
      if (token !== this.opToken || this.closed || !this.stopIntent) return this.lastSnapshot;
      if (isEndpointGoneError(error as Object)) {
        this.finishStop();
        this.clearSessionIdentity();
        this.setStatus('service_ended', 'endpoint gone');
        if (this.observer.onServiceEnded) {
          this.observer.onServiceEnded(false, this.lastSnapshot);
        }
        return this.lastSnapshot;
      }
      this.setStatus('syncing', (error as Error)?.message ?? 'stop verify failed');
      this.scheduleStopVerify();
      return this.lastSnapshot;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== undefined || this.closed || this.stopIntent) {
      return;
    }
    if (this.remainingReconnectAttempts !== undefined) {
      if (this.remainingReconnectAttempts <= 0) {
        return;
      }
      this.remainingReconnectAttempts -= 1;
    }
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.reconnectMaxMs, this.backoffMs * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.tryReconnect().catch(() => {});
    }, delay);
  }

  private async tryReconnect(): Promise<void> {
    if (this.closed || this.stopIntent || this.transport !== undefined || this.handshaking) {
      return;
    }
    const token = this.opToken;
    try {
      await this.connectOnce(this.endpointPath, this.revision);
      if (token !== this.opToken) {
        return;
      }
      if (this.closed || this.stopIntent) {
        await this.dropTransport('reconnect aborted');
        return;
      }
      if (isTerminalSnapshot(this.lastSnapshot)) {
        await this.dropTransport('service terminal');
        this.remainingReconnectAttempts = undefined;
        this.clearSessionIdentity();
        this.setStatus('service_ended', 'service ended');
        if (this.observer.onServiceEnded) {
          this.observer.onServiceEnded(false, this.lastSnapshot);
        }
        return;
      }
      if (this.desiredSubscription !== undefined && !this.stopIntent) {
        await this.subscribe(this.desiredSubscription);
      }
      if (token !== this.opToken) {
        return;
      }
      if (this.closed || this.stopIntent) {
        await this.dropTransport('reconnect aborted');
        return;
      }
      this.backoffMs = this.reconnectMinMs;
      this.remainingReconnectAttempts = undefined;
      this.setStatus('connected');
    } catch (error) {
      if (this.closed || this.stopIntent || token !== this.opToken) {
        return;
      }
      if (this.isCurrentSessionTerminal()) {
        await this.dropTransport('service terminal');
        this.remainingReconnectAttempts = undefined;
        this.clearSessionIdentity();
        this.setStatus('service_ended', 'service ended');
        if (this.observer.onServiceEnded) {
          this.observer.onServiceEnded(false, this.lastSnapshot);
        }
        return;
      }
      if (isEndpointGoneError(error as Object)) {
        this.remainingReconnectAttempts = undefined;
        this.clearSessionIdentity();
        this.setStatus('service_ended', 'endpoint gone');
        if (this.observer.onServiceEnded) {
          this.observer.onServiceEnded(true, this.lastSnapshot);
        }
        return;
      }
      await this.dropTransport('reconnect failed');
      this.setStatus('syncing', (error as Error)?.message ?? 'reconnect failed');
      this.scheduleReconnect();
    }
  }

  private dropTransport(reason: string): Promise<void> {
    const transport = this.transport;
    this.transport = undefined;
    this.handshaking = false;
    this.generation++;
    if (this.pending.size > 0) {
      const pending = this.pending;
      this.pending = new Map<number, PendingRequest>();
      pending.forEach((item: PendingRequest) => {
        clearTimeout(item.timer);
        item.reject(new Error(reason + '; state unknown'));
      });
    }
    if (transport === undefined) {
      return Promise.resolve();
    }
    return transport.close().catch(() => {});
  }
}
