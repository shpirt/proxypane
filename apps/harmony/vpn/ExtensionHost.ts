import {
  CONTROL_PROTOCOL, ControlRequest, ControlResponse, diagnosticCode, idleSession, parseRequest, ServicePhase,
  ServiceSnapshot
} from '@proxypane/contract';
import { ExtensionExit, ExtensionSession } from './ExtensionSession';

/** The native AF_UNIX control server (native/bridge/control) as seen by the protocol layer. The
 * engine checks the peer uid, frames, bounds output and applies backpressure; events arrive on
 * the Extension's ArkTS thread: accepted | frame | closed | rejected.
 */
export interface ControlEndpoint {
  /** Throws when the endpoint cannot be opened. */
  open(onEvent: (kind: string, client: number, data: string) => void): void;
  /** False when the client is gone or its output bound was exceeded (the engine then closes it). */
  send(client: number, frame: string): boolean;
  /** Closes after flushing queued output (bounded by the engine); a 'closed' event follows. */
  close(client: number, reason: string): boolean;
  /** Closes every connection and the listener and unlinks the endpoint; no events afterwards. */
  stop(): Promise<void>;
}

/** Creates the process's only session, wired to its resources; called at most once. */
export interface SessionFactory {
  create(exit: ExtensionExit): ExtensionSession;
  /** Diagnostic code of the first failed preparation or start stage ('' when none). */
  failureReason(): string;
}

export interface HostOptions {
  /** Fresh per process (UUID); requests with another epoch are refused. */
  epoch: string;
  /** Build revision; hello with a different one is refused (ADR 0007, item 2). */
  revision: string;
  /** Ends the Extension when no start arrives in time (ADR 0007, item 1). */
  idleMs: number;
  /** Upper bound for flushing replies and closing clients before the Extension ends. */
  flushMs: number;
}

export type HostLog = (message: string) => void;

const MAX_CLIENTS_TRACKED = 16;

/** The VPN Extension's host: serves the control protocol, creates the process's single session on
 * the first start, and ends the Extension when that session is released, when no start arrives
 * before the idle bound, or when a stop arrives before any start. Ending closes every client after
 * its pending replies, stops the endpoint, then asks the platform to stop this Extension; the
 * process then exits (evidence 2026-10-12-stop-paths). Runs on the Extension's ArkTS thread.
 */
export class ExtensionHost {
  private phase: ServicePhase = 'waiting';
  private session: ExtensionSession | undefined;
  private clients: Set<number> = new Set<number>();
  private idleTimer: number | undefined;
  private inFlight: number = 0;
  private settledWaiters: (() => void)[] = [];
  private ending: Promise<void> | undefined;
  private stopRequested: boolean = false;

  constructor(private readonly endpoint: ControlEndpoint, private readonly factory: SessionFactory,
    private readonly platformExit: ExtensionExit, private readonly options: HostOptions,
    private readonly log: HostLog = (): void => undefined) {
    if (!Number.isInteger(options.idleMs) || options.idleMs < 1 || !Number.isInteger(options.flushMs) ||
      options.flushMs < 1) {
      throw new Error('invalid_host_options');
    }
  }

  /** Opens the endpoint and arms the idle bound. A failure ends the Extension. */
  open(): void {
    try {
      this.endpoint.open((kind: string, client: number, data: string): void => this.onEvent(kind, client, data));
    } catch (error) {
      this.log('control endpoint failed to open');
      this.endQuietly('endpoint_failed');
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.session === undefined) {
        this.log('idle bound reached without start');
        this.endQuietly('idle');
      }
    }, this.options.idleMs);
  }

  snapshot(): ServiceSnapshot {
    // A released session has requested the exit already (ExtensionSession); the reply that carries
    // this snapshot is the last one, so it says 'ending' rather than leaving the client to guess.
    const ending = this.session !== undefined && this.session.extensionExit() !== 'running';
    return {
      phase: ending ? 'ending' : this.phase,
      session: this.session === undefined ? idleSession() : this.session.snapshot(),
      reason: this.factory.failureReason()
    };
  }

  private onEvent(kind: string, client: number, data: string): void {
    if (kind === 'accepted') {
      if (this.phase === 'ending' || this.clients.size >= MAX_CLIENTS_TRACKED) {
        this.endpoint.close(client, 'service_ending');
        return;
      }
      this.clients.add(client);
    } else if (kind === 'frame') {
      this.handle(client, data);
    } else if (kind === 'closed') {
      this.clients.delete(client);
      this.notifySettled();
    } else {
      this.log(`control connection rejected: ${diagnosticCode(data)}`);
    }
  }

  private reply(id: number, ok: boolean, error?: string): ControlResponse {
    const response: ControlResponse = { v: CONTROL_PROTOCOL, id: id, ok: ok, epoch: this.options.epoch };
    if (error !== undefined) {
      response.error = error;
    }
    return response;
  }

  private send(client: number, response: ControlResponse): void {
    if (!this.endpoint.send(client, JSON.stringify(response))) {
      this.clients.delete(client);
      this.notifySettled();
    }
  }

  private fail(client: number, id: number, reason: string): void {
    this.send(client, this.reply(id, false, reason));
    this.endpoint.close(client, reason);
  }

  private handle(client: number, line: string): void {
    if (!this.clients.has(client)) {
      // Never keep a connection whose frames are ignored: the client must reconnect and resync.
      this.endpoint.close(client, 'unknown_client');
      return;
    }
    let request: ControlRequest;
    try {
      request = parseRequest(line);
    } catch (error) {
      this.fail(client, 0, 'invalid_request');
      return;
    }
    if (request.m === 'hello') {
      if (request.rev !== this.options.revision) {
        this.fail(client, request.id, 'revision_mismatch');
        return;
      }
      const hello = this.reply(request.id, true);
      hello.rev = this.options.revision;
      hello.snapshot = this.snapshot();
      this.send(client, hello);
      return;
    }
    if (request.epoch !== this.options.epoch) {
      // Not a framing violation: the client resynchronizes with hello.
      this.send(client, this.reply(request.id, false, 'stale_epoch'));
      return;
    }
    if (request.m === 'snapshot') {
      const response = this.reply(request.id, true);
      response.snapshot = this.snapshot();
      this.send(client, response);
    } else if (request.m === 'start' && request.start !== undefined) {
      this.send(client, this.start(request.id, request.start.op, request.start.profileRef));
    } else if (request.m === 'stop') {
      this.track(this.stop(client, request.id));
    }
  }

  private start(id: number, op: string, profileRef: string): ControlResponse {
    if (this.phase === 'ending' && this.session === undefined) {
      const ending = this.reply(id, false, 'ending');
      ending.snapshot = this.snapshot();
      return ending;
    }
    let response: ControlResponse;
    try {
      if (this.session === undefined) {
        if (this.idleTimer !== undefined) {
          clearTimeout(this.idleTimer);
          this.idleTimer = undefined;
        }
        this.phase = 'session';
        this.session = this.factory.create({ end: (): Promise<void> => this.end('released') });
      }
      this.session.start(op, profileRef);
      response = this.reply(id, true);
    } catch (error) {
      // One session per process: another op is refused, including after a clean stop.
      const message = (error as Error).message;
      response = this.reply(id, false, message === 'process_session_used' || message === 'busy' ? 'busy' :
        diagnosticCode(message));
      // The idle bound is gone and no release will end the Extension if the session could not be created
      // or never accepted an operation: end it here instead of waiting for the system.
      if (this.session === undefined || this.session.snapshot().operationId === '') {
        this.endQuietly('start_refused');
      }
    }
    response.snapshot = this.snapshot();
    return response;
  }

  private async stop(client: number, id: number): Promise<void> {
    if (this.stopRequested) {
      const repeated = this.reply(id, false, 'already_stopping');
      repeated.snapshot = this.snapshot();
      this.send(client, repeated);
      return;
    }
    this.stopRequested = true;
    if (this.session === undefined) {
      // Stop before start: nothing to release; the waiting Extension ends.
      const response = this.reply(id, true);
      this.phase = 'ending';
      response.snapshot = this.snapshot();
      this.send(client, response);
      this.endQuietly('stopped_waiting');
      return;
    }
    const session = this.session;
    await session.stop();
    // After a timed-out stop the release keeps running; the reply says Stopping/stop_timeout and a
    // later stop may be sent again to observe the outcome.
    if (session.snapshot().state === 'Stopping') {
      this.stopRequested = false;
    }
    const response = this.reply(id, true);
    response.snapshot = this.snapshot();
    this.send(client, response);
  }

  private track(work: Promise<void>): void {
    this.inFlight++;
    work.catch((): void => this.log('control handler failed')).finally(() => {
      this.inFlight--;
      this.notifySettled();
    });
  }

  private notifySettled(): void {
    const waiters = this.settledWaiters;
    this.settledWaiters = [];
    waiters.forEach((wake: () => void) => wake());
  }

  /** Waits until `done` holds, re-checking on every reply or close, at most until `deadline`. */
  private async waitUntil(done: () => boolean, deadline: number): Promise<void> {
    while (!done() && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.max(1, deadline - Date.now()));
        this.settledWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** Ends triggered by the host itself; a failed platform stop leaves the process to the system. */
  private endQuietly(cause: string): void {
    this.end(cause).catch((): void => this.log('platform stop of the extension failed'));
  }

  /** Also the session's ExtensionExit: ExtensionSession observes the rejection. */
  private end(cause: string): Promise<void> {
    if (this.ending !== undefined) {
      return this.ending;
    }
    this.phase = 'ending';
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    this.log(`ending extension: ${cause}`);
    this.ending = this.finish();
    return this.ending;
  }

  private async finish(): Promise<void> {
    // Let the release that triggered this publish its reply first (the session ends us from a timer).
    await Promise.resolve();
    const deadline = Date.now() + this.options.flushMs;
    await this.waitUntil(() => this.inFlight === 0, deadline);
    Array.from(this.clients).forEach((client: number) => this.endpoint.close(client, 'service_ending'));
    await this.waitUntil(() => this.clients.size === 0, deadline);
    try {
      await this.endpoint.stop();
    } catch (error) {
      this.log('control endpoint stop failed');
    }
    await this.platformExit.end();
  }
}
