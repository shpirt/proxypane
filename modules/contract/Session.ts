import { SessionPolicy } from './RoutingPolicy';

export const SESSION_START_TIMEOUT_MS = 30000;

/** Extension-side lifecycle only. Authorization and IPC synchronization belong to the client. */
export type SessionState = 'Idle' | 'Starting' | 'Connected' | 'Stopping' | 'Failed';
export type SessionError = 'none' | 'start_failed' | 'start_timeout' | 'stop_timeout' | 'cleanup_failed';

/** Applied swaps the core on the same tunnel. Unchanged only confirms preferences.
 * Rebuild leaves both resources and the running policy untouched for a controlled restart.
 */
export type SessionChangeResult = 'applied' | 'rebuild' | 'unchanged';

/** Identifies a running core across both process replacement and in-process reloads. */
export interface SessionIdentity {
  epoch: string;
  operationId: string;
}

export interface SessionSnapshot {
  operationId: string;
  state: SessionState;
  error: SessionError;
}

/** Read by the driver at every asynchronous boundary, including before allowing network I/O. */
export interface Cancellation {
  readonly cancelled: boolean;
  /** Resolves once on cancellation; never rejects. Await it to wake cancellable waits.
   * Do not race resource acquisition and abandon its result: start must still join that work.
   */
  readonly whenCancelled: Promise<void>;
}

/** One driver per coordinator; it owns all resources, including partial acquisitions.
 * start settles only after acquisition work has quiesced. It must observe cancellation and
 * settle in bounded time; it must not detach resource-producing work from the returned promise.
 * release stops the core, drains callbacks/listeners, then destroys the platform VPN. It
 * resolves only when all owned resources are released; rejection retains ownership for retry.
 * release must also be safe before start is called (immediate cancellation) and on retries.
 * The coordinator never handles fd values. Drivers must reject protection after cancellation.
 */
export interface SessionDriver {
  start(profileRef: string, cancellation: Cancellation, policy?: SessionPolicy): Promise<void>;
  /** currentPolicy is supplied only for the same immutable revision. Without it the
   * driver must apply or request a rebuild.
   */
  reload?(profileRef: string, cancellation: Cancellation, policy?: SessionPolicy,
    currentPolicy?: SessionPolicy): Promise<SessionChangeResult>;
  release(): Promise<void>;
}
