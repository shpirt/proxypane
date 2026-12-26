import { Cancellation, CoreResource, SessionPolicy, SocketProtector } from '@proxypane/contract';

/** The bridge's session functions (native/bridge/session); libproxypane.so declares the same
 * signatures. Injected by the Extension assembly so this module never imports the native library.
 * sessionStart throws synchronously for invalid input or when this process already hosted a
 * session; its promise settles only after the core start returned.
 */
export interface NativeSessionBinding {
  sessionUpdateNetwork(snapshotJson: string): Promise<void>;
  sessionStart(tunFd: number, config: string, workDir: string,
    onProtect: (id: number, fd: number) => void): Promise<void>;
  sessionCancel(): void;
  sessionStop(): Promise<void>;
  sessionDrain(): Promise<void>;
  sessionSettle(id: number, protectedOk: boolean): boolean;
  sessionReload?(tunFd: number, config: string, workDir: string): Promise<void>;
  sessionSetMode?(mode: string): Promise<void>;
  sessionSelectNode?(groupId: string, nodeId: string): Promise<void>;
}

/** CoreResource backed by the process's only native core session. The bridge refuses a second
 * start in the same Extension process, including after a clean stop; the Extension must end.
 * Construct during preparation with the validated core configuration and the session directory.
 */
export class NativeCoreResource implements CoreResource {
  private attempted: boolean = false;
  /** Set only once the bridge accepted this resource's start. A refused start (another owner in
   * this process, invalid input) must never stop, drain or cancel someone else's session. */
  private owner: boolean = false;

  constructor(private readonly binding: NativeSessionBinding, private readonly config: string,
    private readonly workDir: string, private readonly initializeNetwork?: () => Promise<boolean>) {}

  async start(tunFd: number, cancellation: Cancellation, protector: SocketProtector): Promise<void> {
    if (this.attempted) {
      throw new Error('core_already_started');
    }
    if (cancellation.cancelled) {
      throw new Error('cancelled');
    }
    this.attempted = true;
    // Join the initial snapshot even if offline. Registration and a one-shot check cover missed reads.
    if (this.initializeNetwork !== undefined) {
      await this.initializeNetwork();
      if (cancellation.cancelled) throw new Error('cancelled');
    }
    // Throws synchronously when the bridge refuses the start; then this resource owns nothing.
    const started = this.binding.sessionStart(tunFd, this.config, this.workDir, (id: number, fd: number): void => {
      this.protect(protector, id, fd);
    });
    this.owner = true;
    // Wakes core threads waiting for protection. The start itself is joined below, never raced.
    cancellation.whenCancelled.then(() => {
      try {
        this.binding.sessionCancel();
      } catch (_error) {
        // Best-effort wakeup; start/reload join and stop()/drainCallbacks() own teardown.
      }
    }, () => undefined);
    await started;
  }

  /** Never throws: the bridge keeps the duplicate until it learns the platform outcome. */
  private protect(protector: SocketProtector, id: number, fd: number): void {
    let platform: Promise<void>;
    try {
      platform = protector.protect(fd);
    } catch (error) {
      platform = Promise.reject(error);
    }
    platform.then(() => this.settle(id, true), () => this.settle(id, false));
  }

  /** A settle the bridge cannot record (for example after the environment exited) is dropped:
   * the bridge keeps the duplicate until process exit, so nothing is leaked into reuse. */
  private settle(id: number, protectedOk: boolean): void {
    try {
      this.binding.sessionSettle(id, protectedOk);
    } catch (error) {
      // Intentionally ignored; see above.
    }
  }

  /** Only the accepted owner reaches the process session; it succeeds only when nothing is held. */
  stop(): Promise<void> {
    return this.owner ? this.binding.sessionStop() : Promise.resolve();
  }

  drainCallbacks(): Promise<void> {
    return this.owner ? this.binding.sessionDrain() : Promise.resolve();
  }

  async reload(tunFd: number, config: string, workDir: string, cancellation: Cancellation): Promise<void> {
    if (!this.owner) {
      throw new Error('not_running');
    }
    if (typeof this.binding.sessionReload !== 'function') {
      throw new Error('reload_unsupported');
    }
    if (cancellation.cancelled) {
      throw new Error('cancelled');
    }
    await this.binding.sessionReload(tunFd, config, workDir);
    if (cancellation.cancelled) {
      throw new Error('cancelled');
    }
  }

  async applyPolicy(policy: SessionPolicy, globalSelectorTag: string, cancellation?: Cancellation): Promise<void> {
    if (!this.owner) {
      throw new Error('not_running');
    }
    if (cancellation?.cancelled) {
      throw new Error('cancelled');
    }
    if (policy.routingMode === 'global' && policy.globalOutbound.length > 0 && globalSelectorTag.length > 0 &&
      typeof this.binding.sessionSelectNode === 'function') {
      await this.binding.sessionSelectNode(globalSelectorTag, policy.globalOutbound);
      if (cancellation?.cancelled) {
        throw new Error('cancelled');
      }
    }
    if (typeof this.binding.sessionSetMode === 'function') {
      await this.binding.sessionSetMode(policy.routingMode);
      if (cancellation?.cancelled) {
        throw new Error('cancelled');
      }
    }
  }
}
