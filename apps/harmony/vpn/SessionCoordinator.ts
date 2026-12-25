import { SESSION_START_TIMEOUT_MS, Cancellation, SessionDriver, SessionError, SessionPolicy, SessionSnapshot, SessionState } from '@proxypane/contract';
import { ReloadError } from './ResourceSessionDriver';

class Operation implements Cancellation {
  cancelled: boolean = false;
  private notify: (() => void) | undefined;
  readonly whenCancelled: Promise<void> = new Promise<void>((resolve) => {
    this.notify = resolve;
  });
  constructor(readonly id: string) {}

  cancel(): void {
    if (this.cancelled) {
      return;
    }
    this.cancelled = true;
    if (this.notify !== undefined) {
      this.notify();
      this.notify = undefined;
    }
  }
}

const NON_DESTRUCTIVE_RELOAD_CODES = new Set<string>([
  'tunnel_plan_changed',
  'invalid_config',
  'reload_unsupported',
  'not_running',
  'prepare_failed',
  'invalid_argument',
  'allocation_failed',
  'work_unavailable'
]);

function isNonDestructiveReloadError(error: unknown): boolean {
  if (error instanceof ReloadError) {
    return error.nonDestructive;
  }
  const code = (error as { code?: unknown } | undefined)?.code;
  const tag = typeof code === 'string' && code.length > 0 ? code : ((error as Error | undefined)?.message ?? '');
  return NON_DESTRUCTIVE_RELOAD_CODES.has(tag) || tag.startsWith('profile_') || tag.startsWith('store_');
}

/** Called on the Extension's single event loop. Only this object may invoke its driver. */
export class SessionCoordinator {
  private operation: Operation | undefined;
  private currentOperationId: string = '';
  private currentProfileRef: string = '';
  private currentPolicy: SessionPolicy | undefined;
  private appliedReloadOps: Set<string> = new Set<string>();
  private state: SessionState = 'Idle';
  private error: SessionError = 'none';
  private starting: Promise<void> = Promise.resolve();
  private reloading: boolean = false;
  private stopping: Promise<SessionSnapshot> | undefined;

  private startTimer: number | undefined;
  private observer: ((snapshot: SessionSnapshot) => void) | undefined;
  private lastNotifiedKey: string = '';

  constructor(private readonly driver: SessionDriver, private readonly startTimeoutMs: number = SESSION_START_TIMEOUT_MS,
    private readonly stopTimeoutMs: number = 10000) {
    if (!Number.isInteger(startTimeoutMs) || startTimeoutMs < 1 || startTimeoutMs > 2147483647) {
      throw new Error('invalid_start_timeout');
    }
    if (!Number.isInteger(stopTimeoutMs) || stopTimeoutMs < 1 || stopTimeoutMs > 2147483647) {
      throw new Error('invalid_stop_timeout');
    }
  }

  setObserver(observer: ((snapshot: SessionSnapshot) => void) | undefined): void {
    this.observer = observer;
  }

  private notify(): void {
    const snap = this.snapshot();
    const key = `${snap.operationId}|${snap.state}|${snap.error}`;
    if (key === this.lastNotifiedKey) {
      return;
    }
    this.lastNotifiedKey = key;
    if (this.observer !== undefined) {
      try {
        this.observer(snap);
      } catch (_error) {
        // Observer errors must never disrupt lifecycle transitions.
      }
    }
  }

  private clearStartTimer(): void {
    if (this.startTimer !== undefined) {
      clearTimeout(this.startTimer);
      this.startTimer = undefined;
    }
  }

  snapshot(): SessionSnapshot {
    return {
      operationId: this.currentOperationId,
      state: this.state,
      error: this.error
    };
  }

  profileRef(): string {
    return this.currentProfileRef;
  }

  policy(): SessionPolicy | undefined {
    return this.currentPolicy !== undefined ? { ...this.currentPolicy } : undefined;
  }

  setPolicy(policy: SessionPolicy): void {
    this.currentPolicy = { ...policy };
  }

  /** Returns acceptance immediately; snapshot becomes Connected only after driver readiness.
   * The most recent op remains a tombstone in Idle so a late retry cannot reconnect it.
   * profileRef is an opaque private-storage key (the store's `<id>:r<rev>`), never a path or
   * configuration body.
   */
  start(operationId: string, profileRef: string, policy?: SessionPolicy): SessionSnapshot {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(operationId) ||
        !/^[A-Za-z0-9_:-]{1,128}$/.test(profileRef)) {
      throw new Error('invalid_start');
    }
    if (this.operation !== undefined && this.operation.id === operationId) {
      return this.snapshot();
    }
    if (this.state !== 'Idle') {
      throw new Error('busy');
    }
    const operation = new Operation(operationId);
    this.operation = operation;
    this.currentOperationId = operationId;
    this.currentProfileRef = profileRef;
    this.currentPolicy = policy !== undefined ? { ...policy } : undefined;
    this.appliedReloadOps.clear();
    this.state = 'Starting';
    this.error = 'none';
    this.notify();
    this.startTimer = setTimeout(() => {
      if (this.operation === operation && this.state === 'Starting') {
        this.error = 'start_timeout';
        void this.stop();
      }
    }, this.startTimeoutMs);
    // Defer driver invocation so even a synchronous throw enters the same failure cleanup.
    this.starting = Promise.resolve().then(async (): Promise<void> => {
      try {
        if (!operation.cancelled) {
          await this.driver.start(profileRef, operation, policy);
        }
        if (!operation.cancelled) {
          this.state = 'Connected';
          this.notify();
        }
      } catch (_error) {
        if (!operation.cancelled) {
          this.error = 'start_failed';
        }
        // Do not await stop here: stop waits for this acquisition to settle.
        void this.stop();
      } finally {
        this.clearStartTimer();
      }
    });
    return this.snapshot();
  }

  /** Atomically reloads the core inside an already-Connected session. Non-destructive failures
   * (e.g. invalid config or tunnel_plan_changed) preserve Connected and the previous operationId;
   * fatal core failures trigger stop/teardown.
   */
  async reload(operationId: string, profileRef: string, policy?: SessionPolicy): Promise<SessionSnapshot> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(operationId) ||
        !/^[A-Za-z0-9_:-]{1,128}$/.test(profileRef)) {
      throw new Error('invalid_start');
    }
    if (this.operation === undefined || this.state !== 'Connected' || this.stopping !== undefined) {
      throw new Error('not_running');
    }
    if (this.reloading) {
      throw new Error('busy');
    }
    if (operationId === this.currentOperationId) {
      return this.snapshot();
    }
    if (operationId === this.operation.id || this.appliedReloadOps.has(operationId)) {
      throw new Error('busy');
    }
    if (typeof this.driver.reload !== 'function') {
      throw new Error('reload_unsupported');
    }
    const op = this.operation;
    this.reloading = true;
    try {
      const reloadWork = this.driver.reload(profileRef, op, policy);
      // Join any in-flight reload before release() runs if stop() arrives concurrently.
      this.starting = reloadWork.catch((): void => undefined);
      await reloadWork;
      if (op.cancelled) {
        throw new Error('cancelled');
      }
      this.appliedReloadOps.add(operationId);
      this.currentOperationId = operationId;
      this.currentProfileRef = profileRef;
      this.currentPolicy = policy !== undefined ? { ...policy } : undefined;
      this.notify();
      return this.snapshot();
    } catch (error) {
      if (!isNonDestructiveReloadError(error)) {
        if (!op.cancelled) {
          this.error = 'start_failed';
        }
        void this.stop();
      }
      throw error as Error;
    } finally {
      this.reloading = false;
    }
  }

  /** Cancellation is visible synchronously. No new start until acquisition and release settle.
   * The deadline bounds the caller wait, not resource ownership. A timed-out stop remains
   * shared until actual cleanup settles; callers observe subsequent progress via snapshot.
   * Failed cleanup is retryable via stop; a snapshot never claims Idle before successful release.
   */
  stop(): Promise<SessionSnapshot> {
    if (this.stopping !== undefined) {
      return this.stopping;
    }
    if (this.state === 'Idle') {
      return Promise.resolve(this.snapshot());
    }
    if (this.operation !== undefined) {
      this.operation.cancel();
    }
    this.clearStartTimer();
    this.state = 'Stopping';
    this.notify();
    const previousError = this.error;
    this.stopping = new Promise<SessionSnapshot>((resolve) => {
      const timer = setTimeout(() => {
        this.error = 'stop_timeout';
        this.notify();
        resolve(this.snapshot());
      }, this.stopTimeoutMs);
      // Keep joining acquisition and cleanup even after the caller's deadline.
      const finishRelease = async (): Promise<void> => {
        try {
          await this.driver.release();
          this.state = 'Idle';
          this.error = previousError === 'cleanup_failed' ? 'none' : previousError;
        } catch (_error) {
          this.state = 'Failed';
          this.error = 'cleanup_failed';
        }
        clearTimeout(timer);
        this.stopping = undefined;
        this.notify();
        resolve(this.snapshot());
      };
      void this.starting.then(finishRelease, finishRelease);
    });
    return this.stopping;
  }
}
