import {
  SESSION_START_TIMEOUT_MS, Cancellation, SessionChangeResult, SessionDriver, SessionError, SessionPolicy,
  SessionSnapshot, SessionState
} from '@proxypane/contract';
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

function mustStopAfterChangeFailure(error: unknown, switching: boolean): boolean {
  const failure = ReloadError.fromCore(error);
  const code = failure.code;
  if (failure.nonDestructive) {
    return switching && code !== 'busy' && code !== 'cancelled' && code !== 'stale_operation';
  }
  // A refused policy may keep the same revision. A failed switch cannot keep routing through the old one.
  return switching || error instanceof ReloadError ||
    !(code === 'prepare_failed' || code.startsWith('profile_') || code.startsWith('store_'));
}

interface CompletedChange {
  operationId: string;
  profileRef: string;
  result: SessionChangeResult;
}

/** Called on the Extension's single event loop. Only this object may invoke its driver. */
export class SessionCoordinator {
  private operation: Operation | undefined;
  private currentOperationId: string = '';
  private currentProfileRef: string = '';
  private currentPolicy: SessionPolicy | undefined;
  private completedChanges: Set<string> = new Set<string>();
  private lastChange?: CompletedChange;
  private state: SessionState = 'Idle';
  private error: SessionError = 'none';
  private acquisition: Promise<void | SessionChangeResult> = Promise.resolve();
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

  private notify(policyChanged: boolean = false): void {
    const snap = this.snapshot();
    const key = `${snap.operationId}|${snap.state}|${snap.error}`;
    if (!policyChanged && key === this.lastNotifiedKey) {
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
    this.completedChanges.clear();
    this.lastChange = undefined;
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
    this.acquisition = Promise.resolve().then(async (): Promise<void> => {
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

  /** The published operation identifies the running core. A preference-only confirmation
   * leaves it in place, and a rebuild decision leaves the entire session untouched. */
  async applyChange(operationId: string, profileRef: string, policy?: SessionPolicy): Promise<SessionChangeResult> {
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
    if (operationId === this.lastChange?.operationId && profileRef === this.lastChange.profileRef) {
      return this.lastChange.result;
    }
    if (operationId === this.operation.id || this.completedChanges.has(operationId)) {
      throw new Error('busy');
    }
    if (typeof this.driver.reload !== 'function') {
      return 'rebuild';
    }
    const op = this.operation;
    const switching = this.currentProfileRef !== profileRef;
    this.reloading = true;
    try {
      // Join any in-flight reload before release() runs if stop() arrives concurrently.
      const pending = this.driver.reload(profileRef, op, policy, switching ? undefined : this.policy());
      this.acquisition = pending;
      const result = await pending;
      if (op.cancelled || this.operation !== op) {
        throw new Error('cancelled');
      }
      this.completedChanges.add(operationId);
      this.lastChange = { operationId, profileRef, result };
      if (result === 'rebuild') {
        return result;
      }
      if (result === 'applied') {
        this.currentOperationId = operationId;
        this.currentProfileRef = profileRef;
      }
      // No core write occurred. Preserve the live member for an omitted shared choice.
      const member = this.currentPolicy?.globalOutbound;
      this.currentPolicy = policy !== undefined ? { ...policy } : undefined;
      if (result === 'unchanged' && this.currentPolicy && member !== undefined &&
        (this.currentPolicy.routingMode !== 'global' || !this.currentPolicy.globalOutbound)) {
        this.currentPolicy.globalOutbound = member;
      }
      this.notify(result === 'unchanged');
      return result;
    } catch (error) {
      if (!op.cancelled && this.operation === op && mustStopAfterChangeFailure(error, switching)) {
        this.error = 'start_failed';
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
      void this.acquisition.then(finishRelease, finishRelease);
    });
    return this.stopping;
  }
}
