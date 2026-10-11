/** Extension-side lifecycle only. Authorization and IPC synchronization belong to the client. */
export type SessionState = 'Idle' | 'Starting' | 'Connected' | 'Stopping' | 'Failed';
export type SessionError = 'none' | 'start_failed' | 'cleanup_failed';

export interface SessionSnapshot {
  operationId: string;
  state: SessionState;
  error: SessionError;
}

/** Read by the driver at every asynchronous boundary, including before allowing network I/O. */
export interface Cancellation {
  readonly cancelled: boolean;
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
  start(profileRef: string, cancellation: Cancellation): Promise<void>;
  release(): Promise<void>;
}
