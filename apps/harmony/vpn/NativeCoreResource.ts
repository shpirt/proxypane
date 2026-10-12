import { Cancellation, CoreResource, SocketProtector } from '@proxypane/contract';

/** The bridge's session functions (native/bridge/session); libproxypane.so declares the same
 * signatures. Injected by the Extension assembly so this module never imports the native library.
 * sessionStart throws synchronously for invalid input or when this process already hosted a
 * session; its promise settles only after the core start returned.
 */
export interface NativeSessionBinding {
  sessionStart(tunFd: number, config: string, workDir: string,
    onProtect: (id: number, fd: number) => void): Promise<void>;
  sessionCancel(): void;
  sessionStop(): Promise<void>;
  sessionDrain(): Promise<void>;
  sessionSettle(id: number, protectedOk: boolean): boolean;
}

/** CoreResource backed by the process's only native core session. The bridge refuses a second
 * start in the same Extension process, including after a clean stop; the Extension must end.
 * Construct during preparation with the validated core configuration and the session directory.
 */
export class NativeCoreResource implements CoreResource {
  private attempted: boolean = false;

  constructor(private readonly binding: NativeSessionBinding, private readonly config: string,
    private readonly workDir: string) {}

  async start(tunFd: number, cancellation: Cancellation, protector: SocketProtector): Promise<void> {
    if (this.attempted) {
      throw new Error('core_already_started');
    }
    if (cancellation.cancelled) {
      throw new Error('cancelled');
    }
    this.attempted = true;
    // Wakes core threads waiting for protection. The start itself is joined below, never raced.
    cancellation.whenCancelled.then(() => {
      this.binding.sessionCancel();
    });
    await this.binding.sessionStart(tunFd, this.config, this.workDir, (id: number, fd: number): void => {
      this.protect(protector, id, fd);
    });
  }

  /** Never throws: the bridge keeps the duplicate until it learns the platform outcome. */
  private protect(protector: SocketProtector, id: number, fd: number): void {
    let platform: Promise<void>;
    try {
      platform = protector.protect(fd);
    } catch (error) {
      platform = Promise.reject(error);
    }
    platform.then(() => {
      this.binding.sessionSettle(id, true);
    }, () => {
      this.binding.sessionSettle(id, false);
    });
  }

  /** After any start attempt, the process owner decides: it succeeds only when nothing is held. */
  stop(): Promise<void> {
    return this.attempted ? this.binding.sessionStop() : Promise.resolve();
  }

  drainCallbacks(): Promise<void> {
    return this.attempted ? this.binding.sessionDrain() : Promise.resolve();
  }
}
