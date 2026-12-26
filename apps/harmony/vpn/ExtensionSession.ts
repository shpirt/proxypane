import {
  SESSION_START_TIMEOUT_MS, Cancellation, SessionChangeResult, SessionDriver, SessionPolicy, SessionSnapshot
} from '@proxypane/contract';
import { SessionCoordinator } from './SessionCoordinator';

/** Ends the VPN Extension that hosts the session; see HarmonyExtensionExit.ets. */
export interface ExtensionExit {
  end(): Promise<void>;
}

export type ExtensionExitState = 'running' | 'requested' | 'failed';

class ReleaseObserver implements SessionDriver {
  constructor(private readonly inner: SessionDriver, private readonly settled: () => void) {}

  start(profileRef: string, cancellation: Cancellation, policy?: SessionPolicy): Promise<void> {
    return this.inner.start(profileRef, cancellation, policy);
  }

  reload(profileRef: string, cancellation: Cancellation, policy?: SessionPolicy,
    currentPolicy?: SessionPolicy): Promise<SessionChangeResult> {
    if (typeof this.inner.reload !== 'function') {
      return Promise.resolve('rebuild');
    }
    return this.inner.reload(profileRef, cancellation, policy, currentPolicy);
  }

  async release(): Promise<void> {
    try {
      await this.inner.release();
    } finally {
      this.settled();
    }
  }
}

/** The session host of one VPN Extension process, which hosts at most one session
 * (docs/architecture.md). Only the first operation is accepted; repeating it returns its
 * snapshot, and any other operation is refused, including after a clean stop. Once release has
 * settled, success (Idle) or failure (Failed), the Extension ends itself: a released process has
 * nothing left to host, and a failed release may hold core state only process exit reclaims.
 * A stop past its deadline keeps Stopping and the Extension running until release settles.
 */
export class ExtensionSession {
  private readonly coordinator: SessionCoordinator;
  private startOperationId: string | undefined;
  private exitState: ExtensionExitState = 'running';

  constructor(driver: SessionDriver, private readonly exit: ExtensionExit, startTimeoutMs: number = SESSION_START_TIMEOUT_MS,
    stopTimeoutMs: number = 10000) {
    this.coordinator = new SessionCoordinator(new ReleaseObserver(driver, () => this.released()),
      startTimeoutMs, stopTimeoutMs);
  }

  start(operationId: string, profileRef: string, policy?: SessionPolicy): SessionSnapshot {
    if (this.startOperationId !== undefined && this.startOperationId !== operationId) {
      throw new Error('process_session_used');
    }
    const snapshot = this.coordinator.start(operationId, profileRef, policy);
    if (this.startOperationId === undefined) {
      this.startOperationId = operationId;
    }
    return snapshot;
  }

  applyChange(operationId: string, profileRef: string, policy?: SessionPolicy): Promise<SessionChangeResult> {
    return this.coordinator.applyChange(operationId, profileRef, policy);
  }

  stop(): Promise<SessionSnapshot> {
    return this.coordinator.stop();
  }

  snapshot(): SessionSnapshot {
    return this.coordinator.snapshot();
  }

  profileRef(): string {
    return this.coordinator.profileRef();
  }

  policy(): SessionPolicy | undefined {
    return this.coordinator.policy();
  }

  setPolicy(policy: SessionPolicy): void {
    this.coordinator.setPolicy(policy);
  }

  extensionExit(): ExtensionExitState {
    return this.exitState;
  }

  setObserver(observer: ((snapshot: SessionSnapshot) => void) | undefined): void {
    this.coordinator.setObserver(observer);
  }

  private released(): void {
    if (this.exitState !== 'running') {
      return;
    }
    this.exitState = 'requested';
    // After the coordinator has published the terminal snapshot for this release.
    setTimeout(() => {
      Promise.resolve().then(() => this.exit.end()).catch(() => {
        this.exitState = 'failed';
      });
    }, 0);
  }
}
