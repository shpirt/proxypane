import { ConnectionCounts, ConnectionRecord } from './Connections';
import {
  ControlRequestFields, ConnectionArgs, CONTROL_PROTOCOL, ControlEvent, ControlMethod, ControlRequest, ControlResponse, encodeFrame, GroupsArgs, GroupsPage,
  LogPage, LogsArgs, MAX_RESPONSE_BYTES, ModeState, parseServerMessage, ProbeArgs, ProbePage, SelectNodeArgs,
  ServerMessage, ServiceSnapshot, SetModeArgs, StartArgs, SubscribeArgs, TrafficSnapshot
} from './ControlProtocol';
import { ControlTransport, ControlTransportFactory, isEndpointGoneError } from './ControlTransport';
import { SessionPolicy } from './RoutingPolicy';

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
  private stopIntent: boolean = false;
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

  // Replies reach the observer before the caller resumes from await reload().
  // A newer operation or revision must not be replaced by a late acknowledgement.
  private adoptReloadSnapshot(
    origin: ServiceSnapshot | undefined, request: StartArgs, ack: ServiceSnapshot, ok: boolean
  ): void {
    if (ok && (ack.session.operationId !== request.op ||
      (ack.profileRef && ack.profileRef !== request.profileRef))) return;
    const current = this.lastSnapshot;
    if (origin && current && current !== origin) {
      const advanced = current.session.operationId !== origin.session.operationId ||
        (current.profileRef !== undefined && origin.profileRef !== undefined && current.profileRef !== origin.profileRef) ||
        current.phase === 'ending' || current.session.state !== 'Connected';
      if (advanced && (ack.session.operationId !== current.session.operationId ||
        (current.profileRef && current.profileRef !== ack.profileRef))) return;
    }
    this.adoptSnapshot(ack);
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
    this.stopIntent = false;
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
    this.stopIntent = false;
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
    this.stopIntent = false;
    const args: StartArgs = policy !== undefined ?
      { op: op, profileRef: profileRef, policy: policy } :
      { op: op, profileRef: profileRef };
    const response = await this.request('start', { start: args });
    if (!response.ok || response.snapshot === undefined) {
      throw new Error(response.error ?? 'start_refused');
    }
    return response.snapshot;
  }

  async reload(op: string, profileRef: string, policy?: SessionPolicy): Promise<ServiceSnapshot> {
    const args: StartArgs = policy !== undefined ?
      { op: op, profileRef: profileRef, policy: policy } :
      { op: op, profileRef: profileRef };
    const response = await this.request('reload', { reload: args });
    if (!response.ok || response.snapshot === undefined) {
      throw new Error(response.error ?? 'reload_failed');
    }
    return response.snapshot;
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

  async selectNode(groupId: string, nodeId: string): Promise<ServiceSnapshot> {
    const args: SelectNodeArgs = { groupId: groupId, nodeId: nodeId };
    const response = await this.request('select', { select: args });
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

  async setMode(mode: string): Promise<void> {
    const args: SetModeArgs = { mode: mode };
    const response = await this.request('set_mode', { mode: args });
    if (!response.ok) {
      throw new Error(response.error ?? 'mode_set_failed');
    }
  }

  /** Sends stop; if disconnected, reconnects only to an existing endpoint (never starts Extension).
   * If endpoint is gone, confirms service_ended. If stop times out, leaves state unknown ('syncing'). */
  async stop(path?: string, revision?: string): Promise<StopResult> {
    if (this.closed) {
      throw new Error('client closed');
    }
    this.bindEndpoint(path ?? this.endpointPath, revision ?? this.revision);
    const token = ++this.opToken;
    this.stopIntent = true;
    this.desiredSubscription = undefined;
    this.cancelRetrySleep();
    this.clearReconnectTimer();
    this.clearStopVerifyTimer();
    this.remainingReconnectAttempts = undefined;
    if (!this.connected) {
      if (this.endpointPath === '' || this.revision === '') {
        this.stopIntent = false;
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
        this.setStatus('connected');
      } catch (error) {
        if (this.closed || token !== this.opToken) {
          throw error as Error;
        }
        if (isEndpointGoneError(error as Object)) {
          this.stopIntent = false;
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
    const response = await this.request('stop');
    if (this.closed || token !== this.opToken) {
      throw new Error('stop aborted');
    }
    if (!response.ok && response.error !== 'already_stopping') {
      throw new Error(response.error ?? 'stop_refused');
    }
    if (response.snapshot !== undefined && isTerminalSnapshot(response.snapshot)) {
      this.stopIntent = false;
      this.clearStopVerifyTimer();
      await this.dropTransport('stop terminal');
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
    const reloadOrigin = method === 'reload' ? this.lastSnapshot : undefined;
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
        } else if (method === 'reload' && fields.reload && response.snapshot) {
          this.adoptReloadSnapshot(reloadOrigin, fields.reload, response.snapshot, response.ok);
        } else if (method === 'subscribe' || method === 'unsubscribe' || method === 'select' || method === 'stop' ||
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
      this.stopIntent = false;
      this.clearStopVerifyTimer();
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
      if (token !== this.opToken || this.closed || !this.stopIntent) {
        if (this.closed || !this.stopIntent) {
          await this.dropTransport('stop verify aborted');
        }
        return this.lastSnapshot;
      }
      await this.dropTransport('stop verify probe');
      const snap = hello.snapshot;
      if (snap !== undefined && (snap.phase === 'ending' || snap.session.state === 'Idle' ||
        snap.session.state === 'Failed')) {
        this.stopIntent = false;
        this.clearStopVerifyTimer();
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
      if (isEndpointGoneError(error as Object)) {
        this.stopIntent = false;
        this.clearStopVerifyTimer();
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
