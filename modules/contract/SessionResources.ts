import { LogMode } from './ControlProtocol';
import { Cancellation } from './Session';
import { DnsStrategy, SessionPolicy } from './RoutingPolicy';
import { TunnelPlan } from './TunnelPlan';

/** A bridge-owned socket duplicate, not the dialer's fd. The caller retains it until settlement. */
export interface SocketProtector {
  protect(fd: number): Promise<void>;
}

/** Implemented by the platform adapter. open owns partial acquisitions even when it rejects.
 * close is safe before open, and retryable after rejection. Only close releases the original TUN.
 */
export interface TunnelResource {
  open(): Promise<number>;
  protect(fd: number): Promise<void>;
  close(): Promise<void>;
}

export interface CoreResource {
  /** Borrow the original TUN; acquire an owned duplicate for packet I/O. Never close the original.
   * Join all acquisition work before settling, including cancellation/failed starts.
   */
  start(tunFd: number, cancellation: Cancellation, protector: SocketProtector): Promise<void>;
  /** Stop workers and their TUN copy; safe after partial/failed start and before start.
   * On rejection retain unreleased resources and support a later retry.
   */
  stop(): Promise<void>;
  /** Join queued callbacks and release bridge-owned socket duplicates after platform settlement.
   * On rejection retain remaining callbacks/duplicates and support a later retry.
   */
  drainCallbacks(): Promise<void>;
  /** Optional in-session atomic core reload on the same borrowed TUN fd. */
  reload?(tunFd: number, config: string, workDir: string, cancellation: Cancellation): Promise<void>;
  /** Optional policy application (mode + global selector) before Connected or reload completion. */
  applyPolicy?(policy: SessionPolicy, globalSelectorTag: string, cancellation?: Cancellation): Promise<void>;
}

export interface PreparedSession {
  tunnel: TunnelResource;
  core: CoreResource;
  plan?: TunnelPlan;
  globalSelectorTag?: string;
  logMode?: LogMode;
}

export interface PreparedReload {
  plan: TunnelPlan;
  config: string;
  workDir: string;
  /** Known strategy declared by this immutable revision before applying the user's override. */
  profileDnsStrategy?: DnsStrategy;
  globalSelectorTag?: string;
  sharedGlobalSelector?: boolean;
  logMode?: LogMode;
}

export interface SessionPreparation {
  commitLogMode?(mode?: LogMode): void;
  commitGlobalSelectorTag?(tag: string, shared: boolean): void;
  /** Resolve and validate an immutable profile. No VPN, core, sockets, listeners or timers may
   * be acquired here; all acquisitions start through the returned resource owners.
   */
  prepare(profileRef: string, cancellation: Cancellation, policy?: SessionPolicy): Promise<PreparedSession>;
  prepareReload?(profileRef: string, cancellation: Cancellation, policy?: SessionPolicy): Promise<PreparedReload>;
}
