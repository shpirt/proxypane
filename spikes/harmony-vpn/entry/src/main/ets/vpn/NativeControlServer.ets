import { process } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import nativeProbe from 'libnativeprobe.so';
import { CONTROL_PROTOCOL, ControlRequest, ControlResponse, REVISION, StartArgs, parseRequest } from './ControlProtocol';

export interface StartOutcome {
  ok: boolean;
  state: string;
  error?: string;
}

// What the protocol layer may ask of the VPN owner (the Extension).
export interface ControlHost {
  snapshot: () => string;
  // Idempotent: a repeat of the same op returns that session's state without
  // starting again; another op while a session exists is refused as busy.
  requestStart: (args: StartArgs) => StartOutcome;
  // Records a stop intent; returns false if already stopping. Completion is
  // observed through later snapshots and state events, never implied by this.
  requestStop: () => boolean;
}

// Control protocol v2 on the Native AF_UNIX transport (control_server_engine).
// The engine owns and closes every descriptor, checks the peer uid via
// SO_PEERCRED before any frame, bounds framing and output, and applies
// per-client backpressure; this class only implements the protocol, on the
// Extension's ArkTS thread, so every handler stays short.
export class NativeControlServer {
  private readonly epoch: string;
  private readonly host: ControlHost;
  private peers: Map<number, number> = new Map<number, number>(); // client -> peer pid
  private counters: Map<string, number> = new Map<string, number>();
  private running: boolean = false;
  // Subscriptions: events carry seq > the opening snapshot's seq.
  private subscribers: Set<number> = new Set<number>();
  private seq: number = 0;
  private lastPhase: string = '';
  private stressTimer: number = -1;
  private stressUntil: number = 0;

  constructor(epoch: string, host: ControlHost) {
    this.epoch = epoch;
    this.host = host;
  }

  start(directory: string, name: string): void {
    nativeProbe.controlServerStart(directory + '/' + name, process.uid,
      (kind: string, client: number, peerPid: number, peerUid: number, data: string) => {
        this.onEvent(kind, client, peerPid, peerUid, data);
      });
    this.running = true;
    hilog.error(0x0000, 'VpnControl', 'native listening epoch=%{public}s pid=%{public}d rev=%{public}s', this.epoch,
      process.pid, REVISION);
  }

  stats(): string {
    const parts: string[] = [];
    this.counters.forEach((value: number, key: string) => {
      parts.push(`${key}=${value}`);
    });
    return parts.join(' ') + ' ' + nativeProbe.controlServerStats();
  }

  // Called by the VPN owner on every publish; emits a 'state' event only when the phase changes.
  notifyState(phase: string): void {
    if (!this.running || phase === this.lastPhase) {
      return;
    }
    this.lastPhase = phase;
    this.publish('state', this.host.snapshot());
  }

  async close(): Promise<void> {
    this.stopStress();
    if (!this.running) {
      return;
    }
    this.running = false;
    const stats = await nativeProbe.controlServerStop();
    hilog.error(0x0000, 'VpnControl', 'native stopped %{public}s', stats);
  }

  private count(key: string): void {
    this.counters.set(key, (this.counters.get(key) ?? 0) + 1);
  }

  private forget(client: number): void {
    this.peers.delete(client);
    this.subscribers.delete(client);
  }

  private onEvent(kind: string, client: number, peerPid: number, peerUid: number, data: string): void {
    if (kind === 'accepted') {
      this.peers.set(client, peerPid);
      this.count('accepted');
    } else if (kind === 'frame') {
      this.handle(client, data);
    } else if (kind === 'closed') {
      this.forget(client);
      this.count('closed');
      hilog.error(0x0000, 'VpnControl', 'client %{public}d closed: %{public}s', client, data);
    } else {
      this.count('rejected');
      hilog.error(0x0000, 'VpnControl', 'rejected pid=%{public}d uid=%{public}d: %{public}s', peerPid, peerUid, data);
    }
  }

  private publish(ev: string, state?: string): void {
    this.seq++;
    if (this.subscribers.size === 0) {
      return;
    }
    const event: ControlResponse = { v: CONTROL_PROTOCOL, id: 0, ok: true, ev: ev, seq: this.seq, ts: Date.now() };
    if (state !== undefined) {
      event.state = state;
    }
    const frame = JSON.stringify(event);
    Array.from(this.subscribers).forEach((client: number) => {
      if (!nativeProbe.controlServerSend(client, frame)) {
        // Output bound exceeded (the engine closes it) or already gone: the client must resync.
        this.forget(client);
        this.count('subscriberDropped');
      }
    });
    this.count('eventsPublished');
  }

  // Spike-only: ~200 events/s with a fixed payload, bounded to 30 s.
  private startStress(): void {
    this.stressUntil = Date.now() + 30000;
    if (this.stressTimer !== -1) {
      return;
    }
    const padding = 'x'.repeat(160);
    this.stressTimer = setInterval(() => {
      if (Date.now() > this.stressUntil) {
        this.stopStress();
        return;
      }
      this.publish('tick', padding);
    }, 5);
  }

  private stopStress(): void {
    if (this.stressTimer !== -1) {
      clearInterval(this.stressTimer);
      this.stressTimer = -1;
    }
  }

  private reply(id: number, ok: boolean, error?: string): ControlResponse {
    const response: ControlResponse = { v: CONTROL_PROTOCOL, id: id, ok: ok, epoch: this.epoch };
    if (error !== undefined) {
      response.error = error;
    }
    return response;
  }

  private send(client: number, response: ControlResponse): void {
    if (!nativeProbe.controlServerSend(client, JSON.stringify(response))) {
      this.count('sendRefused');
      this.forget(client);
    }
  }

  // Control-channel violations are answered once and the connection is closed.
  private fail(client: number, id: number, reason: string): void {
    this.count('protocolError');
    this.send(client, this.reply(id, false, reason));
    nativeProbe.controlServerClose(client, reason);
    this.forget(client);
  }

  private handle(client: number, line: string): void {
    const peerPid = this.peers.get(client);
    if (peerPid === undefined) {
      // Never ignore a connection silently: the client must reconnect and resync.
      this.count('frameForUnknownClient');
      nativeProbe.controlServerClose(client, 'unknown client');
      return;
    }
    let request: ControlRequest;
    try {
      request = parseRequest(line);
    } catch (error) {
      this.fail(client, 0, 'invalid request');
      return;
    }
    this.count('request_' + request.m);
    if (request.m === 'hello') {
      if (request.rev !== REVISION) {
        this.fail(client, request.id, 'revision mismatch');
        return;
      }
      const hello = this.reply(request.id, true);
      hello.rev = REVISION;
      hello.serverPid = process.pid;
      hello.peerPid = peerPid;
      this.send(client, hello);
      return;
    }
    if (request.epoch !== this.epoch) {
      // A stale epoch is refused but not a framing violation; the client must resynchronize.
      this.count('staleEpoch');
      this.send(client, this.reply(request.id, false, 'stale epoch'));
      return;
    }
    const response = this.reply(request.id, true);
    if (request.m === 'subscribe') {
      // Snapshot and registration in one ArkTS turn: no event can fall between them.
      this.subscribers.add(client);
      response.seq = this.seq;
      response.state = this.host.snapshot();
    } else if (request.m === 'start' && request.start) {
      const outcome = this.host.requestStart(request.start);
      response.ok = outcome.ok;
      response.state = outcome.state;
      if (outcome.error !== undefined) {
        response.error = outcome.error;
      }
    } else if (request.m === 'stop') {
      response.state = this.host.requestStop() ? 'stop accepted' : 'already stopping';
    } else if (request.m === 'stress-start') {
      this.startStress();
      response.state = 'stress 200/s for up to 30 s';
    } else if (request.m === 'stress-stop') {
      this.stopStress();
      response.state = 'stress stopped';
    } else if (request.m === 'slow-snapshot') {
      // Fault injection: answer after the client's deadline; the late reply must not count as success.
      setTimeout(() => {
        response.state = this.host.snapshot();
        this.send(client, response);
      }, 4500);
      return;
    } else if (request.m === 'kill') {
      response.state = 'killing service';
      this.send(client, response);
      setTimeout(() => {
        hilog.error(0x0000, 'VpnControl', 'fault injection: SIGKILL pid=%{public}d', process.pid);
        nativeProbe.killSelf();
      }, 200);
      return;
    } else {
      response.state = this.host.snapshot();
    }
    this.send(client, response);
  }
}
