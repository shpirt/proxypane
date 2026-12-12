import { socket } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { ControlTransport } from '@proxypane/contract';

// A failing listener removal must never prevent the remaining removals or native close.
function detach(remove: () => void): void {
  try {
    remove();
  } catch (_error) {
    hilog.warn(0x0000, 'ProxyPaneUI', 'LocalSocket listener removal failed');
  }
}

/** ArkTS LocalSocket implementation of ControlTransport. Each instance owns one LocalSocket
 * (ADR 0007 item 8: discarded on timeout/EOF so a fresh instance is created for reconnect).
 */
export class LocalSocketTransport implements ControlTransport {
  private instance: socket.LocalSocket | undefined = undefined;
  private dataHandler: ((chunk: Uint8Array) => void) | undefined = undefined;
  private closeHandler: ((reason: string) => void) | undefined = undefined;
  private closed: boolean = false;
  private closing?: Promise<void>;

  onData(handler: (chunk: Uint8Array) => void): void {
    this.dataHandler = handler;
  }

  onClose(handler: (reason: string) => void): void {
    this.closeHandler = handler;
  }

  async connect(path: string, timeoutMs: number): Promise<void> {
    if (this.closed || this.instance !== undefined) throw new Error('transport already used');
    const instance = socket.constructLocalSocketInstance();
    this.instance = instance;
    try {
      this.listen(instance);
      await instance.connect({ address: { address: path }, timeout: timeoutMs });
      if (this.closed) throw new Error('socket closed during connect');
    } catch (error) {
      const code = (error as Record<string, Object>)?.['code'];
      hilog.warn(0x0000, 'ProxyPaneUI', 'LocalSocket connect failed code=%{public}s',
        typeof code === 'number' ? String(code) : 'unknown');
      // Keep the connection error for the client's endpoint and retry checks.
      await this.close().catch((): void => {
        hilog.warn(0x0000, 'ProxyPaneUI', 'LocalSocket cleanup after failed connect was incomplete');
      });
      throw error as Error;
    }
  }

  private listen(instance: socket.LocalSocket): void {
    instance.on('message', (info: socket.LocalSocketMessageInfo) => {
      if (!this.closed && this.dataHandler !== undefined) {
        this.dataHandler(new Uint8Array(info.message));
      }
    });
    instance.on('close', () => {
      if (!this.closed) {
        hilog.info(0x0000, 'ProxyPaneUI', '%{public}s', 'LocalSocket closed by peer');
        this.closed = true;
        if (this.closeHandler !== undefined) {
          this.closeHandler('server closed');
        }
      }
    });
    instance.on('error', (err) => {
      if (!this.closed) {
        const code = String(err?.code ?? 'unknown');
        hilog.warn(0x0000, 'ProxyPaneUI', 'LocalSocket error code=%{public}s', code);
        this.closed = true;
        if (this.closeHandler !== undefined) {
          this.closeHandler('socket error');
        }
      }
    });
  }

  async send(data: string): Promise<void> {
    const instance = this.instance;
    if (instance === undefined || this.closed) {
      throw new Error('not connected');
    }
    await instance.send({ data: data });
  }

  close(): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    this.closed = true;
    this.dataHandler = undefined;
    this.closeHandler = undefined;
    const instance = this.instance;
    this.instance = undefined;
    if (instance === undefined) return Promise.resolve();
    this.closing = this.release(instance);
    return this.closing;
  }

  private async release(instance: socket.LocalSocket): Promise<void> {
    detach((): void => instance.off('message'));
    detach((): void => instance.off('close'));
    detach((): void => instance.off('error'));
    try {
      await instance.close();
    } catch (error) {
      hilog.warn(0x0000, 'ProxyPaneUI', 'LocalSocket close failed');
      throw error as Error;
    }
  }
}
