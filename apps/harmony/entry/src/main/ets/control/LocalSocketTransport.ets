import { socket } from '@kit.NetworkKit';
import { ControlTransport } from '@proxypane/contract';

/** ArkTS LocalSocket implementation of ControlTransport. Each instance owns one LocalSocket
 * (ADR 0007 item 8: discarded on timeout/EOF so a fresh instance is created for reconnect).
 */
export class LocalSocketTransport implements ControlTransport {
  private instance: socket.LocalSocket | undefined = undefined;
  private dataHandler: ((chunk: Uint8Array) => void) | undefined = undefined;
  private closeHandler: ((reason: string) => void) | undefined = undefined;
  private closed: boolean = false;

  onData(handler: (chunk: Uint8Array) => void): void {
    this.dataHandler = handler;
  }

  onClose(handler: (reason: string) => void): void {
    this.closeHandler = handler;
  }

  async connect(path: string, timeoutMs: number): Promise<void> {
    const instance = socket.constructLocalSocketInstance();
    this.instance = instance;
    instance.on('message', (info: socket.LocalSocketMessageInfo) => {
      if (!this.closed && this.dataHandler !== undefined) {
        this.dataHandler(new Uint8Array(info.message));
      }
    });
    instance.on('close', () => {
      if (!this.closed) {
        this.closed = true;
        if (this.closeHandler !== undefined) {
          this.closeHandler('server closed');
        }
      }
    });
    instance.on('error', () => {
      if (!this.closed) {
        this.closed = true;
        if (this.closeHandler !== undefined) {
          this.closeHandler('socket error');
        }
      }
    });
    try {
      await instance.connect({ address: { address: path }, timeout: timeoutMs });
    } catch (error) {
      await this.close();
      throw error as Error;
    }
  }

  async send(data: string): Promise<void> {
    const instance = this.instance;
    if (instance === undefined || this.closed) {
      throw new Error('not connected');
    }
    await instance.send({ data: data });
  }

  async close(): Promise<void> {
    this.closed = true;
    const instance = this.instance;
    this.instance = undefined;
    if (instance === undefined) {
      return;
    }
    instance.off('message');
    instance.off('close');
    instance.off('error');
    await instance.close().catch(() => {});
  }
}
