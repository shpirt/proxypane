import { SessionPolicy } from './RoutingPolicy';

export const SESSION_START_TIMEOUT_MS = 30000;

/** Extension-side lifecycle only. Authorization and IPC synchronization belong to the client. */
export type SessionState = 'Idle' | 'Starting' | 'Connected' | 'Stopping' | 'Failed';
export type SessionError = 'none' | 'start_failed' | 'start_timeout' | 'stop_timeout' | 'cleanup_failed';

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
  reload?(profileRef: string, cancellation: Cancellation, policy?: SessionPolicy): Promise<void>;
  release(): Promise<void>;
}
