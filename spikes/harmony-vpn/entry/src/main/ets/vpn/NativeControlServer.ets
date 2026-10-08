import { process } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import nativeProbe from 'libnativeprobe.so';
import {
  CLOSE_TESTS, CONTROL_PROTOCOL, ControlRequest, ControlResponse, DEDUP_MAX_ENTRIES, DEDUP_WINDOW_MS, parseRequest
} from './ControlProtocol';
import { ControlHost } from './ControlServer';

interface Executed {
  m: string;
  at: number;
  response: ControlResponse;
}

// Control server on the Native AF_UNIX transport (control_server_engine). The
// engine owns and closes every descriptor, checks the peer uid via SO_PEERCRED
// before any frame, and enforces framing/output bounds; this class only
// implements the protocol. Unlike the ArkTS LocalSocketServer, closing a
// connection from the server side is safe here.
export class NativeControlServer {
  private readonly epoch: string;
  private readonly host: ControlHost;
  private peers: Map<number, number> = new Map<number, number>(); // client -> peer pid
  private counters: Map<string, number> = new Map<string, number>();
  private startedAt: number = Date.now();
  private closeTestMs: number = -1;
  private running: boolean = false;
  // Subscriptions: events carry seq > the opening snapshot's seq.
  private subscribers: Set<number> = new Set<number>();
  // Dedup window for this service epoch, keyed cid:id in insertion order; evicted holds, per cid, the
  // highest id that left the window so later repeats of it are answered "result unknown".
  private executed: Map<string, Executed> = new Map<string, Executed>();
  private evicted: Map<string, number> = new Map<string, number>();
  private seq: number = 0;
  private lastPhase: string = '';
  private stressTimer: number = -1;
  private stressUntil: number = 0;

  constructor(epoch: string, host: ControlHost) {
    this.epoch = epoch;
    this.host = host;
  }

  async start(directory: string, name: string): Promise<void> {
    const path = directory + '/' + name;
    nativeProbe.controlServerStart(path, process.uid,
      (kind: string, client: number, peerPid: number, peerUid: number, data: string) => {
        this.onEvent(kind, client, peerPid, peerUid, data);
      });
    this.running = true;
    hilog.error(0x0000, 'VpnControl', 'native listening epoch=%{public}s pid=%{public}d', this.epoch, process.pid);
  }

  stats(): string {
    const parts: string[] = [];
    this.counters.forEach((value: number, key: string) => {
      parts.push(`${key}=${value}`);
    });
    return `native nowMs=${Date.now() - this.startedAt} closeTestMs=${this.closeTestMs} ` + parts.join(' ') + ' ' +
      nativeProbe.controlServerStats();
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

  private onEvent(kind: string, client: number, peerPid: number, peerUid: number, data: string): void {
    if (kind === 'accepted') {
      this.peers.set(client, peerPid);
      this.count('accepted');
      hilog.error(0x0000, 'VpnControl', 'peer pid=%{public}d uid=%{public}d ownUid=%{public}d (native)',
        peerPid, peerUid, process.uid);
    } else if (kind === 'frame') {
      this.handle(client, data);
    } else if (kind === 'closed') {
      this.peers.delete(client);
      this.subscribers.delete(client);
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
    this.subscribers.forEach((client: number) => {
      if (!nativeProbe.controlServerSend(client, frame)) {
        // Output bound exceeded (the engine closes it) or already gone: the client must resync.
        this.subscribers.delete(client);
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

  private prune(now: number): void {
    for (const entry of Array.from(this.executed.entries())) {
      if (this.executed.size <= DEDUP_MAX_ENTRIES && now - entry[1].at <= DEDUP_WINDOW_MS) {
        break;
      }
      this.executed.delete(entry[0]);
      const split = entry[0].lastIndexOf(':');
      const cid = entry[0].slice(0, split);
      const id = Number(entry[0].slice(split + 1));
      this.evicted.set(cid, Math.max(this.evicted.get(cid) ?? 0, id));
    }
  }

  // Returns true when the request was answered from the dedup window and must not execute.
  private deduplicated(client: number, request: ControlRequest): boolean {
    if (request.cid === undefined) {
      return false;
    }
    this.prune(Date.now());
    const previous = this.executed.get(`${request.cid}:${request.id}`);
    if (previous) {
      if (previous.m === request.m) {
        this.count('dupReplayed');
        const replay: ControlResponse = JSON.parse(JSON.stringify(previous.response)) as ControlResponse;
        replay.dup = true;
        this.send(client, replay);
      } else {
        this.count('idConflict');
        this.send(client, this.reply(request.id, false, 'request id conflict'));
      }
      return true;
    }
    if (request.id <= (this.evicted.get(request.cid) ?? 0)) {
      this.count('outsideWindow');
      this.send(client, this.reply(request.id, false, 'outside dedup window; result unknown'));
      return true;
    }
    return false;
  }

  private remember(request: ControlRequest, response: ControlResponse): void {
    if (request.cid !== undefined) {
      this.executed.set(`${request.cid}:${request.id}`, { m: request.m, at: Date.now(), response: response });
    }
  }

  private reply(id: number, ok: boolean, error?: string): ControlResponse {
    const response: ControlResponse = { v: CONTROL_PROTOCOL, id: id, ok: ok };
    if (error !== undefined) {
      response.error = error;
    }
    return response;
  }

  private send(client: number, response: ControlResponse): void {
    if (!nativeProbe.controlServerSend(client, JSON.stringify(response))) {
      this.count('sendRefused');
    }
  }

  // Control-channel violations are answered once and the connection is closed.
  private fail(client: number, id: number, reason: string): void {
    this.count('protocolError');
    this.send(client, this.reply(id, false, reason));
    nativeProbe.controlServerClose(client, reason);
  }

  private handle(client: number, line: string): void {
    const peerPid = this.peers.get(client);
    if (peerPid === undefined) {
      this.count('frameForUnknownClient');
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
    const response = this.reply(request.id, true);
    response.epoch = this.epoch;
    if (request.m === 'hello') {
      response.serverPid = process.pid;
      response.peerPid = peerPid;
      this.send(client, response);
      return;
    }
    if (request.epoch !== this.epoch) {
      // A stale epoch is refused but not a framing violation; the client must resynchronize.
      this.count('staleEpoch');
      const refused = this.reply(request.id, false, 'stale epoch');
      refused.epoch = this.epoch;
      this.send(client, refused);
      return;
    }
    if (this.deduplicated(client, request)) {
      return;
    }
    if (request.m === 'subscribe') {
      // Snapshot and registration in one ArkTS turn: no event can fall between them.
      this.subscribers.add(client);
      response.seq = this.seq;
      response.state = this.host.snapshot();
      this.count('subscribed');
    } else if (request.m === 'stress-start') {
      this.startStress();
      response.state = 'stress 200/s for up to 30 s';
    } else if (request.m === 'stress-stop') {
      this.stopStress();
      response.state = 'stress stopped';
    } else if (request.m === 'stop') {
      this.count('stopExecuted');
      response.state = this.host.requestStop() ? 'stop accepted' : 'already stopping';
    } else if (request.m === 'slow-snapshot') {
      // Fault injection: answer after the client's deadline; the late reply must not count as success.
      this.remember(request, response);
      setTimeout(() => {
        response.state = this.host.snapshot();
        this.send(client, response);
      }, 4500);
      return;
    } else if (CLOSE_TESTS.indexOf(request.m) >= 0) {
      // Same server-side close variants as the ArkTS study; here the engine closes the fd itself.
      this.closeTestMs = Date.now() - this.startedAt;
      hilog.error(0x0000, 'VpnControl', 'close test %{public}s at %{public}d ms (native)', request.m, this.closeTestMs);
      response.state = request.m;
      if (request.m !== 'close-now') {
        this.send(client, response);
      }
      if (request.m === 'close-delay') {
        setTimeout(() => {
          nativeProbe.controlServerClose(client, request.m);
        }, 1000);
      } else {
        nativeProbe.controlServerClose(client, request.m);
      }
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
    this.remember(request, response);
    this.send(client, response);
  }
}
