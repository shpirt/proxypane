import { socket } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { ControlTransport } from '@proxypane/contract';
import { appendLifecycleLog } from './LifecycleLog';

/** ArkTS LocalSocket implementation of ControlTransport. Each instance owns one LocalSocket
 * (ADR 0007 item 8: discarded on timeout/EOF so a fresh instance is created for reconnect).
 */
export class LocalSocketTransport implements ControlTransport {
  private readonly getFilesDir: () => string | undefined;
  private instance: socket.LocalSocket | undefined = undefined;
  private dataHandler: ((chunk: Uint8Array) => void) | undefined = undefined;
  private closeHandler: ((reason: string) => void) | undefined = undefined;
  private closed: boolean = false;

  constructor(getFilesDir?: () => string | undefined) {
    this.getFilesDir = getFilesDir ?? ((): string | undefined => undefined);
  }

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
        hilog.info(0x0000, 'ProxyPaneUI', '%{public}s', 'LocalSocket closed by peer');
        appendLifecycleLog(this.getFilesDir(), 'ui', 'LocalSocket.close');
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
        appendLifecycleLog(this.getFilesDir(), 'ui', `LocalSocket.error code=${code}`);
        this.closed = true;
        if (this.closeHandler !== undefined) {
          this.closeHandler('socket error');
        }
      }
    });
    try {
      await instance.connect({ address: { address: path }, timeout: timeoutMs });
    } catch (error) {
      const rec = error as Record<string, Object>;
      const code = String(rec['code'] ?? '');
      const msg = String(rec['message'] ?? 'unknown');
      hilog.warn(0x0000, 'ProxyPaneUI', 'LocalSocket connect failed code=%{public}s msg=%{public}s', code, msg);
      appendLifecycleLog(this.getFilesDir(), 'ui', `LocalSocket.connect failed code=${code} msg=${msg}`);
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
