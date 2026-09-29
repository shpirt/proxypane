import { socket } from '@kit.NetworkKit';
import {
  CONTROL_PROTOCOL, ControlRequest, ControlResponse, FrameReader, encodeFrame, parseResponse
} from './ControlProtocol';

const REQUEST_TIMEOUT_MS: number = 3000;

interface Pending {
  resolve: (value: ControlResponse) => void;
  reject: (reason: Error) => void;
  timer: number;
}

// UI-process spike client. A timeout or EOF means "state unknown / resync",
// never that the service died; the caller decides what to show.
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

  async connect(path: string): Promise<ControlResponse> {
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
    await client.connect({ address: { address: path }, timeout: 2000 });
    this.client = client;
    const hello = await this.request('hello', undefined);
    if (!hello.ok || !hello.epoch) {
      await this.close();
      throw new Error('hello rejected: ' + (hello.error ?? 'no epoch'));
    }
    this.epoch = hello.epoch;
    return hello;
  }

  // epoch undefined uses the handshake epoch; tests may pass a stale one.
  request(method: string, epoch: string | undefined): Promise<ControlResponse> {
    const client = this.client;
    if (!client) {
      return Promise.reject(new Error('not connected'));
    }
    const id = this.nextId++;
    const request: ControlRequest = { v: CONTROL_PROTOCOL, id: id, m: method };
    if (method !== 'hello') {
      request.epoch = epoch ?? this.epoch;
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

  // Test-only: send bytes that are not a valid request.
  async sendRaw(text: string): Promise<void> {
    if (!this.client) {
      throw new Error('not connected');
    }
    await this.client.send({ data: text });
  }

  async close(): Promise<void> {
    const client = this.client;
    this.drop('closed by client');
    if (client) {
      await client.close().catch(() => {});
    }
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
    } else if (response.id === 0 && !response.ok) {
      // Unsolicited server error (identity or framing) precedes its close.
      this.drop('server error: ' + (response.error ?? ''));
    }
  }

  private drop(reason: string): void {
    if (!this.client && this.pending.size === 0) {
      return;
    }
    this.client = undefined;
    const pending = this.pending;
    this.pending = new Map<number, Pending>();
    pending.forEach((item: Pending) => {
      clearTimeout(item.timer);
      item.reject(new Error(reason + '; state unknown'));
    });
    this.onClosed(reason);
  }
}
