import { ServiceSnapshot, SubscribeArgs } from './ControlProtocol';
import { ConnectionStatus, StopResult } from './ControlSessionClient';
import { SessionIdentity } from './Session';
import { ProcessEventKind } from './ProcessHistory';
import { RoutingMode, SessionPolicy } from './RoutingPolicy';

export interface UiSessionClientLike {
  isConnected(): boolean;
  getConnectionStatus(): ConnectionStatus;
  getCurrentEpoch?(): string;
  attach(endpoint: string, revision: string): Promise<ServiceSnapshot | undefined>;
  verifyConnection?(): Promise<ServiceSnapshot | undefined>;
  cancelConnectRetry(): void;
  connectWithRetry(endpoint: string, revision: string, deadlineMs: number): Promise<void>;
  subscribe(args: SubscribeArgs): Promise<void>;
  start(operationId: string, profileRef: string, policy: SessionPolicy): Promise<ServiceSnapshot>;
  reload?(operationId: string, profileRef: string, policy: SessionPolicy,
    expectedOp?: string): Promise<ServiceSnapshot | 'rebuild' | 'unchanged'>;
  stop(endpoint: string, revision: string, expected?: SessionIdentity): Promise<StopResult>;
  selectNode(groupId: string, nodeId: string, expectedOp?: string): Promise<ServiceSnapshot>;
  setMode(mode: RoutingMode, expectedOp?: string): Promise<void>;
}

export interface UiSessionStartError {
  code?: number;
  message?: string;
}

export interface SessionLifecyclePorts {
  client: UiSessionClientLike;
  getEndpoint: () => string;
  getRevision: () => string;
  startVpnExtension: (attempt: number) => Promise<void>;
  delay: (ms: number) => Promise<void>;
  onShow: (kind: string, text: string) => void;
  onResetLogs: () => void;
  onProcessEvent: (attempt: number, kind: ProcessEventKind, epoch?: string) => void;
  connectDeadlineMs?: number;
  stopRetryDelayMs?: number;
}

type ChannelResult = 'ready' | 'handled' | 'conflict' | 'unknown';

// The generation invalidates continuations. Process history retains its original
// attempt for attribution after cancellation and is owned by the coordinator.
export class SessionLifecycle {
  private readonly ports: SessionLifecyclePorts;
  private readonly disposed: () => boolean;
  private attempt: number = 0;
  private deniedAttempt: number = 0;
  private stopped: boolean = false;
  private stopTarget?: SessionIdentity;
  private subscribeOnConnect: boolean = false;
  private cleanup: Promise<StopResult | undefined> | undefined = undefined;
  private pendingStop: Promise<boolean> | undefined = undefined;

  constructor(ports: SessionLifecyclePorts, disposed: () => boolean) {
    this.ports = ports;
    this.disposed = disposed;
  }

  get generation(): number {
    return this.attempt;
  }

  get stopRequested(): boolean {
    return this.stopped;
  }

  beginConnect(): number {
    this.stopped = false;
    this.stopTarget = undefined;
    return ++this.attempt;
  }

  cancelled(attempt: number): boolean {
    return this.stopped || attempt !== this.attempt;
  }

  denied(attempt: number): boolean {
    return this.deniedAttempt === attempt;
  }

  // Called only for the active history attempt. Return true for a new denial
  // that the UI should publish. A late grant still requires cleanup.
  authorize(attempt: number, granted: boolean): boolean {
    if (this.denied(attempt)) return false;
    if (!this.stopped) this.ports.onProcessEvent(attempt, granted ? 'granted' : 'denied');
    if (!granted) {
      this.deniedAttempt = attempt;
      if (this.cancelled(attempt)) return false;
      this.attempt++;
      this.ports.client.cancelConnectRetry();
      return true;
    }
    if (this.cancelled(attempt)) {
      const rev = this.ports.getRevision();
      if (rev) this.cleanupLateLaunch(this.ports.getEndpoint(), rev);
    }
    return false;
  }

  clearSubscription(): void {
    this.subscribeOnConnect = false;
  }

  private subscribe(): Promise<void> {
    this.clearSubscription();
    return this.ports.client.subscribe({ state: true, traffic: true });
  }

  onConnected(): void {
    if (this.subscribeOnConnect && !this.stopped) this.subscribe().catch((): void => {});
  }

  async attachExisting(): Promise<void> {
    const rev = this.ports.getRevision();
    if (!rev) return;
    const generation = this.attempt;
    try {
      const existing = await this.ports.client.attach(this.ports.getEndpoint(), rev);
      if (this.disposed() || generation !== this.attempt) return;
      this.clearSubscription();
      if (existing && existing.phase !== 'ending') await this.subscribe();
    } catch (error) {
      if (this.disposed() || generation !== this.attempt) return;
      if (this.ports.client.getConnectionStatus() === 'syncing') this.subscribeOnConnect = true;
      throw error as Error;
    }
  }

  private interrupted(attempt: number, endpoint: string, rev: string, launched: boolean): boolean {
    if (this.disposed() || this.denied(attempt)) return true;
    if (!this.cancelled(attempt)) return false;
    if (launched) this.cleanupLateLaunch(endpoint, rev);
    this.ports.onShow('message', 'Connection cancelled');
    return true;
  }

  async openChannel(attempt: number, rev: string, last: ServiceSnapshot | undefined,
    starting: () => void): Promise<ChannelResult> {
    const endpoint = this.ports.getEndpoint();
    const client = this.ports.client;
    if (this.cleanup) {
      await this.cleanup;
      if (this.disposed() || this.cancelled(attempt)) return 'handled';
    }
    const attached = client.isConnected();
    let existing = last;
    if (!attached) {
      try {
        existing = await client.attach(endpoint, rev);
      } catch (_error) {
        if (this.disposed() || this.cancelled(attempt)) return 'handled';
        if (client.getConnectionStatus() === 'syncing') this.subscribeOnConnect = true;
        this.ports.onProcessEvent(attempt, 'unavailable');
        return 'unknown';
      }
      if (this.interrupted(attempt, endpoint, rev, false)) return 'handled';
      this.clearSubscription();
    }
    if (existing?.phase === 'session') {
      if (!attached) await this.subscribe();
      if (this.disposed() || this.cancelled(attempt)) return 'handled';
      this.ports.onProcessEvent(attempt, 'attached');
      this.ports.onShow('message', attached ? 'Session already active' : 'Attached to running session');
      return 'handled';
    }
    if (existing?.phase === 'ending') {
      this.ports.onProcessEvent(attempt, 'ending');
      this.ports.onShow('message', 'Previous session is still ending; wait and retry');
      return 'handled';
    }
    this.ports.onResetLogs();
    if (!existing) {
      starting();
      try {
        this.ports.onProcessEvent(attempt, 'extension_requested');
        await this.ports.startVpnExtension(attempt);
      } catch (error) {
        if (this.disposed() || this.cancelled(attempt)) return 'handled';
        if ((error as UiSessionStartError)?.code === 2203002) {
          this.ports.onProcessEvent(attempt, 'conflict');
          return 'conflict';
        }
        throw error as Error;
      }
      if (this.interrupted(attempt, endpoint, rev, true)) return 'handled';
      await client.connectWithRetry(endpoint, rev, this.ports.connectDeadlineMs ?? 15000);
      if (this.interrupted(attempt, endpoint, rev, true)) return 'handled';
    }
    await this.subscribe();
    return this.interrupted(attempt, endpoint, rev, !existing) ? 'handled' : 'ready';
  }

  cancelRestart(): void {
    this.attempt++;
  }

  async requestStop(perform: () => Promise<boolean>): Promise<boolean> {
    // Even a second caller joining this RPC invalidates an earlier restart.
    this.attempt++;
    if (this.pendingStop !== undefined) {
      return this.pendingStop;
    }
    this.pendingStop = perform();
    try {
      return await this.pendingStop;
    } finally {
      this.pendingStop = undefined;
    }
  }

  // A failed automatic stop must not disable the replacement. Keep the generation
  // advanced so the old restart cannot resume even after the new session is usable.
  observeRunning(epoch: string, operationId: string): void {
    if (this.stopTarget && epoch && operationId &&
      (this.stopTarget.epoch !== epoch || this.stopTarget.operationId !== operationId)) {
      this.stopped = false;
      this.stopTarget = undefined;
    }
  }

  beginStop(expected?: SessionIdentity): void {
    this.stopTarget = expected;
    this.stopped = true;
    this.clearSubscription();
    this.attempt++;
  }

  // A late launch may create an endpoint after the first stop checked for it.
  // Concurrent client.stop calls invalidate each other's transport token.
  private cleanupLateLaunch(endpoint: string, rev: string): void {
    if (!this.stopped || this.cleanup) return;
    this.cleanup = this.stopAfterLaunch(endpoint, rev).finally((): void => {
      this.cleanup = undefined;
    });
  }

  private async stopAfterLaunch(endpoint: string, rev: string): Promise<StopResult | undefined> {
    try {
      if (this.pendingStop) await this.pendingStop;
      if (this.disposed() || !this.stopped) return undefined;
      return await this.ports.client.stop(endpoint, rev);
    } catch (_error) {
      return undefined;
    }
  }

  async stopChannel(endpoint: string, rev: string, expected?: SessionIdentity): Promise<StopResult | undefined> {
    if (this.cleanup) {
      const result = await this.cleanup;
      if (!result && !this.disposed()) throw new Error('stop_unconfirmed');
      return result;
    }
    try {
      return await this.ports.client.stop(endpoint, rev, expected);
    } catch (error) {
      if (this.disposed()) return undefined;
      if (!((error as Error)?.message ?? '').includes('server closed')) throw error as Error;
      await this.ports.delay(this.ports.stopRetryDelayMs ?? 150);
      if (this.disposed()) return undefined;
      return this.ports.client.stop(endpoint, rev, expected);
    }
  }
}
