import { socket } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import {
  CONTROL_PROTOCOL, ControlMethod, ControlRequest, ControlResponse, encodeFrame, MAX_RESPONSE_BYTES, parseResponse,
  StartArgs, utf8Length
} from '@proxypane/contract';

// Deadline for every request; a timeout leaves the outcome unknown and the caller must resync.
export const REQUEST_TIMEOUT_MS: number = 3000;
// ArkTS LocalSocket instances hold a thread until GC after close: never reconnect faster than this
// (docs/architecture.md, control channel).
export const RECONNECT_INTERVAL_MS: number = 500;

interface Pending {
  resolve: (value: ControlResponse) => void;
  reject: (reason: Error) => void;
  timer: number;
}

/** Accumulates bytes and yields complete lines; undefined once a frame exceeds the byte limit. */
class FrameReader {
  private pending: string = '';
  private decoder: util.TextDecoder = util.TextDecoder.create('utf-8');

  push(chunk: ArrayBuffer): string[] | undefined {
    this.pending += this.decoder.decodeToString(new Uint8Array(chunk), { stream: true });
    const lines: string[] = [];
    let index = this.pending.indexOf('\n');
    while (index >= 0) {
      const line = this.pending.slice(0, index);
      if (utf8Length(line) > MAX_RESPONSE_BYTES) {
        return undefined;
      }
      lines.push(line);
      this.pending = this.pending.slice(index + 1);
      index = this.pending.indexOf('\n');
    }
    return utf8Length(this.pending) > MAX_RESPONSE_BYTES ? undefined : lines;
  }
}

/** UI-side control client (ADR 0007). EOF or a timeout means "state unknown", never that the
 * service died; a connect that fails after EOF means the endpoint is gone (refused or removed).
 */
export class ControlClient {
  private client: socket.LocalSocket | undefined = undefined;
  private reader: FrameReader = new FrameReader();
  private nextId: number = 1;
  private pending: Map<number, Pending> = new Map<number, Pending>();
  private onClosed: (reason: string) => void;
  epoch: string = '';

  constructor(onClosed: (reason: string) => void) {
    this.onClosed = onClosed;
  }

  get connected(): boolean {
    return this.client !== undefined;
  }

  async connect(path: string, revision: string): Promise<ControlResponse> {
    if (this.client) {
      throw new Error('already connected');
    }
    const client = socket.constructLocalSocketInstance();
    this.reader = new FrameReader();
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
    const hello = await this.request('hello', revision);
    if (!hello.ok || !hello.epoch || hello.rev !== revision) {
      await this.close();
      throw new Error('hello refused: ' + (hello.error ?? 'revision mismatch'));
    }
    this.epoch = hello.epoch;
    return hello;
  }

  /** For a service that may still be starting; retries until deadlineMs, at the reconnect interval. */
  async connectWithRetry(path: string, revision: string, deadlineMs: number): Promise<ControlResponse> {
    const until = Date.now() + deadlineMs;
    let last = '';
    while (Date.now() < until) {
      try {
        return await this.connect(path, revision);
      } catch (error) {
        last = (error as Error)?.message ?? 'unknown';
        await this.close();
        await new Promise<void>((resolve: () => void) => {
          setTimeout(resolve, RECONNECT_INTERVAL_MS);
        });
      }
    }
    throw new Error(`no service: ${last}`.slice(0, 120));
  }

  /** hello takes the revision as `argument`; every other method uses the hello epoch. */
  request(method: ControlMethod, argument?: string, start?: StartArgs): Promise<ControlResponse> {
    const client = this.client;
    if (!client) {
      return Promise.reject(new Error('not connected'));
    }
    const id = this.nextId++;
    const request: ControlRequest = { v: CONTROL_PROTOCOL, id: id, m: method };
    if (method === 'hello') {
      request.rev = argument ?? '';
    } else {
      request.epoch = this.epoch;
    }
    if (start !== undefined) {
      request.start = start;
    }
    return new Promise<ControlResponse>((resolve: (value: ControlResponse) => void,
      reject: (reason: Error) => void) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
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
    const pending = this.pending.get(response.id);
    if (pending) {
      clearTimeout(pending.timer);
      this.pending.delete(response.id);
      pending.resolve(response);
    }
    // A reply without a pending request (late after its deadline, or unsolicited) is never taken
    // as a result: the caller already treats the outcome as unknown and re-reads the snapshot.
  }

  // Every path that loses the connection releases the LocalSocket instance it owns.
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
