import { socket } from '@kit.NetworkKit';
import {
  CONTROL_PROTOCOL, ControlRequest, ControlResponse, FrameReader, MAX_RESPONSE_BYTES, REVISION, StartArgs, encodeFrame,
  parseResponse
} from './ControlProtocol';

// Deadline for every request/response pair; a timeout leaves the outcome unknown (needsResync).
export const REQUEST_TIMEOUT_MS: number = 3000;
// ArkTS LocalSocket instances hold a thread until GC after close: never reconnect faster than this.
export const RECONNECT_INTERVAL_MS: number = 500;
const TIMED_OUT_MEMORY: number = 64;

interface Pending {
  resolve: (value: ControlResponse) => void;
  reject: (reason: Error) => void;
  timer: number;
}

// UI-process spike client. A timeout or EOF means "state unknown / resync",
// never that the service died; the caller decides what to show.
export class ControlClient {
  private client: socket.LocalSocket | undefined = undefined;
  private reader: FrameReader = new FrameReader(MAX_RESPONSE_BYTES);
  private nextId: number = 1;
  private pending: Map<number, Pending> = new Map<number, Pending>();
  private onClosed: (reason: string) => void;
  epoch: string = '';
  // Subscription continuity: events must arrive with seq = openingSeq + 1, + 2, ...
  private openingSeq: number = -1;
  private lastSeq: number = -1;
  private events: number = 0;
  private gaps: number = 0;
  private duplicates: number = 0;
  private unsolicited: number = 0;
  private stateEvents: number = 0;
  private maxLatencyMs: number = 0;
  private latencySumMs: number = 0;
  // Test-only: a different revision in hello, to exercise the mismatch refusal.
  revisionOverride: string = '';
  // Attempts used by the last connectWithRetry().
  connectAttempts: number = 0;
  // Outcome bookkeeping: ids that timed out, replies that arrived after their deadline, replies with
  // no matching request. Any timeout or unexpected reply means the caller must resynchronize.
  private timedOut: number[] = [];
  timeouts: number = 0;
  lateReplies: number = 0;
  unexpectedReplies: number = 0;
  needsResync: boolean = false;
  lastStateEvent: string = '';
  lastStateEventAt: number = 0;

  constructor(onClosed: (reason: string) => void) {
    this.onClosed = onClosed;
  }

  get connected(): boolean {
    return this.client !== undefined;
  }

  async connect(path: string): Promise<ControlResponse> {
    if (this.client) {
      throw new Error('already connected');
    }
    const client = socket.constructLocalSocketInstance();
    this.reader = new FrameReader(MAX_RESPONSE_BYTES);
    // A new connection is a new subscription: continuity restarts from its opening snapshot.
    this.openingSeq = -1;
    this.lastSeq = -1;
    this.events = 0;
    this.gaps = 0;
    this.duplicates = 0;
    this.unsolicited = 0;
    this.stateEvents = 0;
    this.maxLatencyMs = 0;
    this.latencySumMs = 0;
    client.on('message', (info: socket.LocalSocketMessageInfo) => {
      const lines = this.reader.push(info.message);
      if (lines === undefined) {
        this.drop('response frame too large');
        return;
      }
      for (const line of lines) {
        this.dispatch(line);
      }
    });
    client.on('close', () => {
      this.drop('server closed');
    });
    try {
      await client.connect({ address: { address: path }, timeout: 2000 });
    } catch (error) {
      client.off('message');
      client.off('close');
      await client.close().catch(() => {});
      throw error as Error;
    }
    this.client = client;
    const hello = await this.request('hello', undefined);
    if (!hello.ok || !hello.epoch || hello.rev !== REVISION) {
      await this.close();
      throw new Error('hello rejected: ' + (hello.error ?? (hello.rev !== REVISION ? 'revision mismatch' : 'no epoch')));
    }
    this.epoch = hello.epoch;
    return hello;
  }

  // Connects to a service that may still be starting: retries until `deadlineMs`, never
  // faster than RECONNECT_INTERVAL_MS. Returns the hello response and the attempt count.
  async connectWithRetry(path: string, deadlineMs: number): Promise<ControlResponse> {
    const until = Date.now() + deadlineMs;
    let attempts = 0;
    let last = '';
    while (Date.now() < until) {
      attempts++;
      try {
        const hello = await this.connect(path);
        this.connectAttempts = attempts;
        return hello;
      } catch (error) {
        last = (error as Error)?.message ?? 'unknown';
        await this.close();
        await new Promise<void>((resolve: () => void) => { setTimeout(resolve, RECONNECT_INTERVAL_MS); });
      }
    }
    this.connectAttempts = attempts;
    throw new Error(`no service after ${attempts} attempts: ${last}`.slice(0, 120));
  }

  // epoch undefined uses the handshake epoch; tests may pass a stale one.
  request(method: string, epoch: string | undefined, start?: StartArgs): Promise<ControlResponse> {
    const client = this.client;
    if (!client) {
      return Promise.reject(new Error('not connected'));
    }
    const id = this.nextId++;
    const request: ControlRequest = { v: CONTROL_PROTOCOL, id: id, m: method };
    if (method === 'hello') {
      request.rev = this.revisionOverride || REVISION;
    } else {
      request.epoch = epoch ?? this.epoch;
    }
    if (start !== undefined) {
      request.start = start;
    }
    return new Promise<ControlResponse>((resolve: (value: ControlResponse) => void,
      reject: (reason: Error) => void) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.timeouts++;
        this.needsResync = true;
        this.timedOut.push(id);
        if (this.timedOut.length > TIMED_OUT_MEMORY) {
          this.timedOut.shift();
        }
        reject(new Error(`${method} timed out; state unknown`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      client.send({ data: encodeFrame(request) }).catch((error: Error) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('send failed: ' + (error?.message ?? 'unknown')));
      });
    });
  }

  async subscribe(): Promise<ControlResponse> {
    const response = await this.request('subscribe', undefined);
    if (response.ok && response.seq !== undefined) {
      this.openingSeq = response.seq;
      this.lastSeq = response.seq;
    }
    return response;
  }

  subscriptionStats(): string {
    const average = this.events > 0 ? Math.round(this.latencySumMs / this.events) : 0;
    return `opening=${this.openingSeq} last=${this.lastSeq} events=${this.events} state=${this.stateEvents} ` +
      `gaps=${this.gaps} dups=${this.duplicates} unsolicited=${this.unsolicited} ` +
      `latencyAvg=${average}ms max=${this.maxLatencyMs}ms; timeouts=${this.timeouts} late=${this.lateReplies} ` +
      `unexpected=${this.unexpectedReplies} resync=${this.needsResync ? 1 : 0}`;
  }

  // Test-only: send bytes that are not a valid request.
  async sendRaw(text: string): Promise<void> {
    if (!this.client) {
      throw new Error('not connected');
    }
    await this.client.send({ data: text });
  }

  async close(): Promise<void> {
    await this.drop('closed by client');
  }

  private dispatch(line: string): void {
    let response: ControlResponse;
    try {
      response = parseResponse(line);
    } catch (error) {
      this.drop('invalid response');
      return;
    }
    if (response.ev !== undefined && response.seq !== undefined) {
      if (response.ev === 'state' && response.state !== undefined) {
        this.lastStateEvent = response.state;
        this.lastStateEventAt = Date.now();
      }
      this.onEvent(response.ev, response.seq, response.ts ?? 0);
      return;
    }
    const pending = this.pending.get(response.id);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(response.id);
      pending.resolve(response);
    } else if (response.id === 0 && !response.ok) {
      // Unsolicited server error (identity or framing) precedes its close.
      this.drop('server error: ' + (response.error ?? ''));
    } else if (this.timedOut.indexOf(response.id) >= 0) {
      // A reply after its deadline is never taken as the result; the caller already resynchronizes.
      this.lateReplies++;
    } else {
      // No request with this id: a stop confirmation or result nobody asked for. Reject it.
      this.unexpectedReplies++;
      this.needsResync = true;
    }
  }

  private onEvent(ev: string, seq: number, ts: number): void {
    if (this.openingSeq < 0) {
      this.unsolicited++;
      return;
    }
    if (seq === this.lastSeq + 1) {
      this.events++;
    } else if (seq <= this.lastSeq) {
      this.duplicates++;
      return;
    } else {
      this.gaps += seq - this.lastSeq - 1;
      this.events++;
    }
    this.lastSeq = seq;
    if (ev === 'state') {
      this.stateEvents++;
    }
    const latency = Math.max(0, Date.now() - ts);
    this.latencySumMs += latency;
    this.maxLatencyMs = Math.max(this.maxLatencyMs, latency);
  }

  // Every path that loses the connection (server close, oversized frame, client close) releases the
  // LocalSocket instance it owns; dropping only the reference leaked one descriptor per connection.
  private drop(reason: string): Promise<void> {
    const client = this.client;
    if (!client && this.pending.size === 0) {
      return Promise.resolve();
    }
    this.client = undefined;
    const pending = this.pending;
    this.pending = new Map<number, Pending>();
    pending.forEach((item: Pending) => {
      clearTimeout(item.timer);
      item.reject(new Error(reason + '; state unknown'));
    });
    this.onClosed(reason);
    if (!client) {
      return Promise.resolve();
    }
    client.off('message');
    client.off('close');
    return client.close().catch(() => {});
  }
}
