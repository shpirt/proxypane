import { Cancellation, SessionDriver, SessionError, SessionSnapshot, SessionState } from '../../../modules/contract/Session';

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

/** Called on the Extension's single event loop. Only this object may invoke its driver. */
export class SessionCoordinator {
  private operation: Operation | undefined;
  private state: SessionState = 'Idle';
  private error: SessionError = 'none';
  private starting: Promise<void> = Promise.resolve();
  private stopping: Promise<SessionSnapshot> | undefined;

  private startTimer: number | undefined;

  constructor(private readonly driver: SessionDriver, private readonly startTimeoutMs: number = 10000) {
    if (!Number.isInteger(startTimeoutMs) || startTimeoutMs < 1 || startTimeoutMs > 2147483647) {
      throw new Error('invalid_start_timeout');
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
      operationId: this.operation === undefined ? '' : this.operation.id,
      state: this.state,
      error: this.error
    };
  }

  /** Returns acceptance immediately; snapshot becomes Connected only after driver readiness.
   * The most recent op remains a tombstone in Idle so a late retry cannot reconnect it.
   * profileRef is an opaque private-storage key, never a path or configuration body.
   */
  start(operationId: string, profileRef: string): SessionSnapshot {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(operationId) ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(profileRef)) {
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
    this.state = 'Starting';
    this.error = 'none';
    this.startTimer = setTimeout(() => {
      if (this.operation === operation && this.state === 'Starting') {
        this.error = 'start_timeout';
        this.stop();
      }
    }, this.startTimeoutMs);
    // Defer driver invocation so even a synchronous throw enters the same failure cleanup.
    this.starting = Promise.resolve().then(async (): Promise<void> => {
      try {
        if (!operation.cancelled) {
          await this.driver.start(profileRef, operation);
        }
        if (!operation.cancelled) {
          this.state = 'Connected';
        }
      } catch (_error) {
        if (!operation.cancelled) {
          this.error = 'start_failed';
        }
        // Do not await stop here: stop waits for this acquisition to settle.
        this.stop();
      } finally {
        this.clearStartTimer();
      }
    });
    return this.snapshot();
  }

  /** Cancellation is visible synchronously. No new start until acquisition and release settle.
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
    this.stopping = this.starting.then(async (): Promise<SessionSnapshot> => {
      try {
        await this.driver.release();
        this.state = 'Idle';
        if (this.error === 'cleanup_failed') {
          this.error = 'none';
        }
      } catch (_error) {
        this.state = 'Failed';
        this.error = 'cleanup_failed';
      }
      this.stopping = undefined;
      return this.snapshot();
    });
    return this.stopping;
  }
}
