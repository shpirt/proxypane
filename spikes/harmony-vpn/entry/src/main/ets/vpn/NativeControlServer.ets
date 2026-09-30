import { process } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import nativeProbe from 'libnativeprobe.so';
import { CLOSE_TESTS, CONTROL_PROTOCOL, ControlRequest, ControlResponse, parseRequest } from './ControlProtocol';
import { ControlHost } from './ControlServer';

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

  async close(): Promise<void> {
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
      this.count('closed');
      hilog.error(0x0000, 'VpnControl', 'client %{public}d closed: %{public}s', client, data);
    } else {
      this.count('rejected');
      hilog.error(0x0000, 'VpnControl', 'rejected pid=%{public}d uid=%{public}d: %{public}s', peerPid, peerUid, data);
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
    if (request.m === 'stop') {
      response.state = this.host.requestStop() ? 'stop accepted' : 'already stopping';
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
    this.send(client, response);
  }
}
