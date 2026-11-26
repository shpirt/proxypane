import {
  CONTROL_PROTOCOL, ControlEvent, ControlMethod, ControlRequest, ControlResponse, encodeFrame, LogPage,
  LogsArgs, MAX_RESPONSE_BYTES, parseServerMessage, ServiceSnapshot, StartArgs, SubscribeArgs, TrafficSnapshot
} from './ControlProtocol';
import { ControlTransport, ControlTransportFactory, isEndpointGoneError } from './ControlTransport';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'syncing' | 'service_ended';

export interface ControlClientOptions {
  requestTimeoutMs?: number;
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

function decodeUtf8(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const cp = ((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f);
      out += String.fromCharCode(cp);
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const cp = ((b0 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f);
      out += String.fromCharCode(cp);
      i += 3;
    } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const cp = ((b0 & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) |
        (bytes[i + 3] & 0x3f);
      const offset = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
      i += 4;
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
  private readonly requestTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly reconnectMinMs: number;
  private readonly reconnectMaxMs: number;

  private transport: ControlTransport | undefined = undefined;
  private generation: number = 0;
  private reader: ByteFrameReader = new ByteFrameReader();
  private nextId: number = 1;
  private pending: Map<number, PendingRequest> = new Map<number, PendingRequest>();

  private status: ConnectionStatus = 'disconnected';
  private endpointPath: string = '';
  private revision: string = '';
  private epoch: string = '';
  private lastEventSeq: number = 0;
  private lastSnapshot: ServiceSnapshot | undefined = undefined;
  private desiredSubscription: SubscribeArgs | undefined = undefined;
  private stopIntent: boolean = false;
  private closed: boolean = false;
  private reconnectTimer: number | undefined = undefined;
  private backoffMs: number;

  constructor(private readonly factory: ControlTransportFactory,
    private readonly observer: ControlClientObserver = {}, options: ControlClientOptions = {}) {
    this.requestTimeoutMs = options.requestTimeoutMs ?? 3000;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 2000;
    this.reconnectMinMs = options.reconnectMinMs ?? 500;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 4000;
    this.backoffMs = this.reconnectMinMs;
  }

  get connected(): boolean {
    return this.transport !== undefined && this.status === 'connected';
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

  private setStatus(next: ConnectionStatus, detail?: string): void {
    this.status = next;
    if (this.observer.onStatus) {
      this.observer.onStatus(next, detail);
    }
  }

  private adoptSnapshot(snapshot: ServiceSnapshot | undefined): void {
    if (snapshot === undefined) {
      return;
    }
    this.lastSnapshot = snapshot;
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

  /** Attaches to an already-running Extension without starting one. Returns undefined if no
   * endpoint exists (service_ended). */
  async attach(path: string, revision: string): Promise<ServiceSnapshot | undefined> {
    this.closed = false;
    this.stopIntent = false;
    this.endpointPath = path;
    this.revision = revision;
    this.clearReconnectTimer();
    if (this.connected) {
      const response = await this.request('snapshot');
      this.adoptSnapshot(response.snapshot);
      return this.lastSnapshot;
    }
    this.setStatus('connecting');
    try {
      const hello = await this.connectOnce(path, revision);
      this.backoffMs = this.reconnectMinMs;
      this.setStatus('connected');
      return hello.snapshot;
    } catch (error) {
      if (isEndpointGoneError(error as Object)) {
        this.epoch = '';
        this.lastEventSeq = 0;
        this.setStatus('service_ended', 'endpoint gone');
        return undefined;
      }
      this.setStatus('disconnected', (error as Error)?.message ?? 'attach failed');
      throw error as Error;
    }
  }

  /** Connects to a starting Extension, retrying until deadlineMs at >= reconnectMinMs. */
  async connectWithRetry(path: string, revision: string, deadlineMs: number): Promise<ServiceSnapshot> {
    this.closed = false;
    this.stopIntent = false;
    this.endpointPath = path;
    this.revision = revision;
    this.clearReconnectTimer();
    this.setStatus('connecting');
    const until = Date.now() + deadlineMs;
    let lastError = '';
    while (!this.closed && Date.now() < until) {
      try {
        const hello = await this.connectOnce(path, revision);
        this.backoffMs = this.reconnectMinMs;
        this.setStatus('connected');
        return hello.snapshot as ServiceSnapshot;
      } catch (error) {
        lastError = (error as Error)?.message ?? 'unknown';
        await new Promise<void>((resolve: () => void) => {
          setTimeout(resolve, this.reconnectMinMs);
        });
      }
    }
    this.setStatus('disconnected', lastError);
    throw new Error(`no service: ${lastError}`.slice(0, 120));
  }

  async start(op: string, profileRef: string): Promise<ServiceSnapshot> {
    this.stopIntent = false;
    const args: StartArgs = { op: op, profileRef: profileRef };
    const response = await this.request('start', undefined, args);
    this.adoptSnapshot(response.snapshot);
    if (!response.ok) {
      throw new Error(response.error ?? 'start_refused');
    }
    return response.snapshot as ServiceSnapshot;
  }

  async subscribe(args: SubscribeArgs): Promise<ServiceSnapshot> {
    this.desiredSubscription = { state: args.state, traffic: args.traffic };
    const response = await this.request('subscribe', undefined, undefined, args);
    this.adoptSnapshot(response.snapshot);
    if (!response.ok) {
      throw new Error(response.error ?? 'subscribe_refused');
    }
    return response.snapshot as ServiceSnapshot;
  }

  async unsubscribe(): Promise<void> {
    this.desiredSubscription = undefined;
    if (!this.connected) {
      return;
    }
    const response = await this.request('unsubscribe');
    this.adoptSnapshot(response.snapshot);
  }

  async pullLogs(afterSeq: number, limit: number): Promise<LogPage> {
    const args: LogsArgs = { afterSeq: afterSeq, limit: limit };
    const response = await this.request('logs', undefined, undefined, undefined, args);
    if (!response.ok || response.logs === undefined) {
      throw new Error(response.error ?? 'logs_failed');
    }
    return response.logs;
  }

  /** Sends stop; if disconnected, reconnects only to an existing endpoint (never starts Extension).
   * If endpoint is gone, confirms service_ended. If stop times out, leaves state unknown ('syncing'). */
  async stop(path?: string, revision?: string): Promise<StopResult> {
    if (path !== undefined && path.length > 0) {
      this.endpointPath = path;
    }
    if (revision !== undefined && revision.length > 0) {
      this.revision = revision;
    }
    this.stopIntent = true;
    this.desiredSubscription = undefined;
    this.clearReconnectTimer();
    if (!this.connected) {
      if (this.endpointPath === '' || this.revision === '') {
        this.setStatus('service_ended', 'no endpoint');
        return { ended: true, snapshot: this.lastSnapshot };
      }
      this.setStatus('syncing', 'reconnecting for stop');
      try {
        await this.connectOnce(this.endpointPath, this.revision);
        this.setStatus('connected');
      } catch (error) {
        if (isEndpointGoneError(error as Object)) {
          this.epoch = '';
          this.lastEventSeq = 0;
          this.setStatus('service_ended', 'endpoint gone');
          if (this.observer.onServiceEnded) {
            this.observer.onServiceEnded(false, this.lastSnapshot);
          }
          return { ended: true, snapshot: this.lastSnapshot };
        }
        this.setStatus('syncing', 'stop reconnect failed');
        throw error as Error;
      }
    }
    const response = await this.request('stop');
    this.adoptSnapshot(response.snapshot);
    if (isTerminalSnapshot(response.snapshot)) {
      await this.dropTransport('stop terminal', false);
      this.setStatus('service_ended', 'stopped');
      if (this.observer.onServiceEnded) {
        this.observer.onServiceEnded(false, this.lastSnapshot);
      }
      return { ended: true, snapshot: response.snapshot };
    }
    return { ended: false, snapshot: response.snapshot };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.desiredSubscription = undefined;
    this.clearReconnectTimer();
    await this.dropTransport('closed by client', false);
    this.setStatus('disconnected', 'closed');
  }

  private async connectOnce(path: string, revision: string): Promise<ControlResponse> {
    await this.dropTransport('replacing transport', false);
    const transport = this.factory();
    const gen = ++this.generation;
    this.reader = new ByteFrameReader();
    transport.onData((chunk: Uint8Array) => {
      if (this.generation !== gen || this.transport !== transport) {
        return;
      }
      const lines = this.reader.push(chunk);
      if (lines === undefined) {
        this.handleConnectionLoss('response frame too large', false);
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
      this.handleConnectionLoss(reason, false);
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
      hello = await this.request('hello', revision);
    } catch (error) {
      await this.dropTransport('hello failed', false);
      throw error as Error;
    }
    if (!hello.ok || !hello.epoch || hello.rev !== revision) {
      await this.dropTransport('hello refused', false);
      throw new Error('hello refused: ' + (hello.error ?? 'revision mismatch'));
    }
    if (this.epoch !== hello.epoch) {
      this.epoch = hello.epoch;
      this.lastEventSeq = 0;
    }
    this.adoptSnapshot(hello.snapshot);
    return hello;
  }

  private request(method: ControlMethod, revision?: string, start?: StartArgs,
    subscribe?: SubscribeArgs, logs?: LogsArgs): Promise<ControlResponse> {
    const transport = this.transport;
    if (transport === undefined) {
      return Promise.reject(new Error('not connected'));
    }
    const id = this.nextId++;
    const req: ControlRequest = { v: CONTROL_PROTOCOL, id: id, m: method };
    if (method === 'hello') {
      req.rev = revision ?? '';
    } else {
      req.epoch = this.epoch;
    }
    if (start !== undefined) {
      req.start = start;
    }
    if (subscribe !== undefined) {
      req.subscribe = subscribe;
    }
    if (logs !== undefined) {
      req.logs = logs;
    }
    return new Promise<ControlResponse>((resolve: (value: ControlResponse) => void,
      reject: (reason: Error) => void) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // ADR 0007 item 8: discard the timed-out transport instance and resync with a fresh one.
        if (method !== 'hello') {
          this.handleConnectionLoss(`${method} timed out`, true);
        }
        reject(new Error(`${method} timed out; state unknown`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      transport.send(encodeFrame(req)).catch((error: Error) => {
        if (this.pending.has(id)) {
          clearTimeout(timer);
          this.pending.delete(id);
          if (method !== 'hello') {
            this.handleConnectionLoss('send failed', false);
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
    let message;
    try {
      message = parseServerMessage(line);
    } catch (_error) {
      this.handleConnectionLoss('invalid response', false);
      return;
    }
    if (message.kind === 'response') {
      const pending = this.pending.get(message.response.id);
      if (pending !== undefined) {
        clearTimeout(pending.timer);
        this.pending.delete(message.response.id);
        pending.resolve(message.response);
      }
      // Late or unsolicited replies without a pending request are never accepted.
      return;
    }
    this.handleEvent(message.event);
  }

  private handleEvent(event: ControlEvent): void {
    if (event.epoch !== this.epoch || event.seq <= this.lastEventSeq) {
      return;
    }
    this.lastEventSeq = event.seq;
    if (event.ev === 'state' && event.snapshot !== undefined) {
      this.adoptSnapshot(event.snapshot);
    } else if (event.ev === 'traffic' && event.traffic !== undefined && this.observer.onTraffic) {
      this.observer.onTraffic(event.traffic);
    }
  }

  private handleConnectionLoss(reason: string, _wasTimeout: boolean): void {
    const hadTransport = this.transport !== undefined || this.pending.size > 0;
    this.dropTransport(reason, true).catch(() => {});
    if (!hadTransport && this.status !== 'connected') {
      return;
    }
    if (isTerminalSnapshot(this.lastSnapshot)) {
      this.setStatus('service_ended', reason);
      if (this.observer.onServiceEnded) {
        this.observer.onServiceEnded(false, this.lastSnapshot);
      }
      return;
    }
    this.setStatus('syncing', reason);
    if (!this.closed && !this.stopIntent && this.endpointPath !== '' && this.revision !== '') {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== undefined || this.closed || this.stopIntent) {
      return;
    }
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.reconnectMaxMs, this.backoffMs * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.tryReconnect().catch(() => {});
    }, delay);
  }

  private async tryReconnect(): Promise<void> {
    if (this.closed || this.stopIntent || this.transport !== undefined) {
      return;
    }
    try {
      await this.connectOnce(this.endpointPath, this.revision);
      if (isTerminalSnapshot(this.lastSnapshot)) {
        await this.dropTransport('service terminal', false);
        this.setStatus('service_ended', 'service ended');
        if (this.observer.onServiceEnded) {
          this.observer.onServiceEnded(false, this.lastSnapshot);
        }
        return;
      }
      this.backoffMs = this.reconnectMinMs;
      this.setStatus('connected');
      if (this.desiredSubscription !== undefined && !this.stopIntent) {
        await this.subscribe(this.desiredSubscription);
      }
    } catch (error) {
      if (this.closed || this.stopIntent) {
        return;
      }
      if (isEndpointGoneError(error as Object)) {
        this.epoch = '';
        this.lastEventSeq = 0;
        this.setStatus('service_ended', 'endpoint gone');
        if (this.observer.onServiceEnded) {
          this.observer.onServiceEnded(true, this.lastSnapshot);
        }
        return;
      }
      this.scheduleReconnect();
    }
  }

  private dropTransport(reason: string, rejectPending: boolean): Promise<void> {
    const transport = this.transport;
    this.transport = undefined;
    this.generation++;
    if (rejectPending || this.pending.size > 0) {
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
