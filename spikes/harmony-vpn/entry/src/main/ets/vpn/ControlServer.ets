import { socket } from '@kit.NetworkKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { process } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { BusinessError } from '@kit.BasicServicesKit';
import nativeProbe from 'libnativeprobe.so';
import {
  CLOSE_TESTS, CONTROL_PROTOCOL, ControlRequest, ControlResponse, FrameReader, MAX_CONNECTIONS, encodeFrame, parseRequest
} from './ControlProtocol';

// What the VPN owner exposes to the control channel.
export interface ControlHost {
  snapshot: () => string;
  // Records a stop intent; returns false if already stopping. Completion is
  // observed through later snapshots, never implied by this acknowledgement.
  requestStop: () => boolean;
}

interface PeerCredentials {
  version: number;
  pid: number;
  uid: number;
  gid: number;
  errno: number;
}

// Spike control server in the VPN Extension. The peer is identified from
// kernel SO_PEERCRED of the accepted socket, never from message fields.
export class ControlServer {
  private server: socket.LocalSocketServer | undefined = undefined;
  private connections: socket.LocalSocketConnection[] = [];
  private path: string = '';
  private counters: Map<string, number> = new Map<string, number>();
  private readonly epoch: string;
  private startedAt: number = Date.now();
  private errorFirstMs: number = -1;
  private errorLastMs: number = -1;
  private closeTestMs: number = -1;
  private readonly host: ControlHost;
  // Test-only: skip getSocketFd()/SO_PEERCRED to isolate the error-storm trigger.
  private readonly skipPeerCheck: boolean;

  constructor(epoch: string, host: ControlHost, skipPeerCheck: boolean = false) {
    this.epoch = epoch;
    this.host = host;
    this.skipPeerCheck = skipPeerCheck;
  }

  async start(directory: string, name: string): Promise<void> {
    this.path = directory + '/' + name;
    try {
      // A leftover socket file is not evidence of a live server; replace it.
      fs.unlinkSync(this.path);
      this.count('staleEndpointRemoved');
    } catch (error) {
      // Absent is the normal case.
    }
    const server = socket.constructLocalSocketServerInstance();
    server.on('connect', (connection: socket.LocalSocketConnection) => {
      this.accept(connection);
    });
    server.on('error', (error: BusinessError) => {
      this.count('serverError');
      const now = Date.now() - this.startedAt;
      if (this.errorFirstMs < 0) {
        this.errorFirstMs = now;
      }
      this.errorLastMs = now;
      // Rate-limited: a failing listener can emit errors in a tight loop.
      if ((this.counters.get('serverError') ?? 0) <= 3) {
        hilog.error(0x0000, 'VpnControl', 'server error code=%{public}d message=%{public}s',
          error?.code ?? -1, error?.message ?? '');
      }
    });
    await server.listen({ address: this.path });
    this.server = server;
    hilog.error(0x0000, 'VpnControl', 'listening epoch=%{public}s pid=%{public}d', this.epoch, process.pid);
  }

  stats(): string {
    const parts: string[] = [];
    this.counters.forEach((value: number, key: string) => {
      parts.push(`${key}=${value}`);
    });
    return `connections=${this.connections.length} nowMs=${Date.now() - this.startedAt} ` +
      `closeTestMs=${this.closeTestMs} errorFirstMs=${this.errorFirstMs} errorLastMs=${this.errorLastMs} ` +
      parts.join(' ');
  }

  async close(): Promise<void> {
    const connections = this.connections;
    this.connections = [];
    for (const connection of connections) {
      await connection.close().catch(() => {
        this.count('connectionCloseError');
      });
    }
    if (this.server) {
      const server = this.server;
      this.server = undefined;
      server.off('connect');
      await server.close().catch(() => {
        this.count('serverCloseError');
      });
    }
    try {
      fs.unlinkSync(this.path);
    } catch (error) {
      this.count('endpointUnlinkError');
    }
  }

  private count(key: string): void {
    this.counters.set(key, (this.counters.get(key) ?? 0) + 1);
  }

  // Handlers are attached synchronously so no early frame is lost; frames are
  // queued until the kernel peer identity has been checked.
  private accept(connection: socket.LocalSocketConnection): void {
    if (this.connections.length >= MAX_CONNECTIONS) {
      this.count('rejectedLimit');
      connection.close().catch(() => {});
      return;
    }
    this.connections.push(connection);
    const reader = new FrameReader();
    const queued: string[] = [];
    let peerPid = -1; // -1: identity not yet verified.
    let closed = false;
    connection.on('message', (info: socket.LocalSocketMessageInfo) => {
      if (closed) {
        return;
      }
      const lines = reader.push(info.message);
      if (lines === undefined) {
        closed = true;
        this.fail(connection, 0, 'frame too large');
        return;
      }
      for (const line of lines) {
        if (peerPid < 0) {
          queued.push(line);
        } else if (!closed) {
          closed = !this.handle(connection, line, peerPid);
        }
      }
    });
    connection.on('close', () => {
      closed = true;
      this.count('peerClosed');
      this.remove(connection);
    });
    connection.on('error', (error: BusinessError) => {
      this.count('connectionError');
      if ((this.counters.get('connectionError') ?? 0) <= 3) {
        hilog.error(0x0000, 'VpnControl', 'connection error code=%{public}d message=%{public}s',
          error?.code ?? -1, error?.message ?? '');
      }
    });
    if (this.skipPeerCheck) {
      this.count('peerCheckSkipped');
      peerPid = 0;
      for (const line of queued.splice(0)) {
        if (!closed) {
          closed = !this.handle(connection, line, peerPid);
        }
      }
      return;
    }
    connection.getSocketFd().then((fd: number) => {
      const peer = JSON.parse(nativeProbe.peerCredentials(fd)) as PeerCredentials;
      hilog.error(0x0000, 'VpnControl', 'peer pid=%{public}d uid=%{public}d errno=%{public}d ownUid=%{public}d',
        peer.pid, peer.uid, peer.errno, process.uid);
      if (peer.errno !== 0 || peer.uid !== process.uid || peer.pid <= 0) {
        this.count('rejectedIdentity');
        closed = true;
        this.fail(connection, 0, 'identity rejected');
        return;
      }
      this.count('accepted');
      peerPid = peer.pid;
      for (const line of queued.splice(0)) {
        if (!closed) {
          closed = !this.handle(connection, line, peerPid);
        }
      }
    }).catch(() => {
      this.count('rejectedNoCredentials');
      closed = true;
      this.fail(connection, 0, 'identity unavailable');
    });
  }

  private remove(connection: socket.LocalSocketConnection): void {
    this.connections = this.connections.filter((item: socket.LocalSocketConnection) => item !== connection);
  }

  private reply(id: number, ok: boolean, error?: string): ControlResponse {
    const response: ControlResponse = { v: CONTROL_PROTOCOL, id: id, ok: ok };
    if (error !== undefined) {
      response.error = error;
    }
    return response;
  }

  private send(connection: socket.LocalSocketConnection, response: ControlResponse): void {
    connection.send({ data: encodeFrame(response) }).catch(() => {
      this.count('sendError');
    });
  }

  // Spike-only server-side close variants; each ends this connection.
  private closeTest(connection: socket.LocalSocketConnection, response: ControlResponse, method: string): void {
    this.closeTestMs = Date.now() - this.startedAt;
    this.remove(connection);
    hilog.error(0x0000, 'VpnControl', 'close test %{public}s at %{public}d ms', method, this.closeTestMs);
    response.state = method;
    const closeNow = (): void => {
      connection.close().catch(() => {
        this.count('connectionCloseError');
      });
    };
    if (method === 'close-now') {
      closeNow();
      return;
    }
    connection.send({ data: encodeFrame(response) }).catch(() => {
      this.count('sendError');
    }).finally(() => {
      if (method === 'close-reply') {
        closeNow();
      } else if (method === 'close-delay') {
        setTimeout(closeNow, 1000);
      } else {
        // close-shutdown: half-close both directions natively and let the client close; no ArkTS close().
        connection.getSocketFd().then((fd: number) => {
          const result = nativeProbe.shutdownSocket(fd);
          hilog.error(0x0000, 'VpnControl', 'shutdown result=%{public}d', result);
        }).catch(() => {
          this.count('shutdownFdError');
        });
      }
    });
  }

  // Control-channel violations are answered once and the connection is closed.
  private fail(connection: socket.LocalSocketConnection, id: number, reason: string): void {
    this.count('protocolError');
    connection.send({ data: encodeFrame(this.reply(id, false, reason)) }).finally(() => {
      connection.close().catch(() => {
        this.count('connectionCloseError');
      });
    });
    this.remove(connection);
  }

  // Returns false when the connection was failed and must not be used again.
  private handle(connection: socket.LocalSocketConnection, line: string, peerPid: number): boolean {
    let request: ControlRequest;
    try {
      request = parseRequest(line);
    } catch (error) {
      this.fail(connection, 0, 'invalid request');
      return false;
    }
    this.count('request_' + request.m);
    if (request.m === 'hello') {
      const response = this.reply(request.id, true);
      response.epoch = this.epoch;
      response.serverPid = process.pid;
      response.peerPid = peerPid;
      this.send(connection, response);
      return true;
    }
    if (request.epoch !== this.epoch) {
      // A stale epoch is refused but not a framing violation; the client must resynchronize.
      this.count('staleEpoch');
      const response = this.reply(request.id, false, 'stale epoch');
      response.epoch = this.epoch;
      this.send(connection, response);
      return true;
    }
    const response = this.reply(request.id, true);
    response.epoch = this.epoch;
    if (request.m === 'stop') {
      response.state = this.host.requestStop() ? 'stop accepted' : 'already stopping';
    } else if (CLOSE_TESTS.indexOf(request.m) >= 0) {
      this.closeTest(connection, response, request.m);
      return false;
    } else if (request.m === 'kill') {
      response.state = 'killing service';
      this.send(connection, response);
      setTimeout(() => {
        hilog.error(0x0000, 'VpnControl', 'fault injection: SIGKILL pid=%{public}d', process.pid);
        nativeProbe.killSelf();
      }, 200);
      return true;
    } else {
      response.state = this.host.snapshot();
    }
    this.send(connection, response);
    return true;
  }
}
