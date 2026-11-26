import nativeProbe from 'libnativeprobe.so';
import { parseTunEcho, parseTunEchoResult } from './TunEchoProbe';
import { ControlClient } from './ControlClient';
import { storeDropKey, storeKeyStatus, storeSeal, storeTamper } from './StoreProbe';
import { CONTROL_PROTOCOL, CONTROL_SOCKET, ControlResponse, StartArgs } from './ControlProtocol';
import {
  BYPASS_TRACE_ADDRESS6, DIRECT_TRACE_ADDRESS, DIRECT_TRACE_ADDRESS6, PERF_DIRECT_ADDRESS, PERF_HOST,
  PERF_PROXY_ADDRESS, PROXY_TRACE_ADDRESS, RESERVED_ADDRESS, TRACE_HOST, fakeDnsNames, parseEndpoint, parseOutbound,
  parseTcpProbeResult
} from './TcpProbe';
import { Want } from '@kit.AbilityKit';
import { connection, vpnExtension } from '@kit.NetworkKit';
import { process, util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  PROBE_ABILITY, PROBE_BUNDLE, ProbeCommand, errorText, fresh, readSnapshot, writeCommand
} from './ProbeChannel';

const TERMINAL_PHASE: RegExp = /"phase":"(stopped|failed|cleanup-unconfirmed)"/;

function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve: () => void) => { setTimeout(resolve, ms); });
}

interface PerfLatency {
  count: number;
  avgUs: number;
  maxUs: number;
  buckets: number[];
}

interface PerfBox {
  latency?: PerfLatency;
}

interface PerfSnapshot {
  ext: string;
  box: string;
}

interface StuckSubscribe {
  v: number;
  id: number;
  m: string;
  epoch: string;
}

// UI-process singleton: component recreation must not discard an unresolved attempt.
class ProbeController {
  private echoPending: boolean = false;
  private endpoint: string = '';
  private outbound: string = ''; // Base64 as injected; never logged or rendered.
  private traceResult: string = 'HTTP trace: NOT RUN';
  private control: boolean = false;
  // '1': Want-bootstrapped control mode; 'idle': socket-driven start (ADR 0007).
  private controlMode: string = '1';
  private idleMs: number = 10000;
  private ipv6: string = 'off';
  private variant: string = 'none';
  // Test-only: the UI abandons a socket-driven attempt this long after starting it (0 = never).
  private cancelAfterMs: number = 0;
  // Socket-driven session owned by this UI: its start operation id.
  private socketOp: string = '';
  private lastLogged: string = '';
  private protectFault: string = 'none';
  private vpnDns: string = 'off';
  private bindExperiment: boolean = false;
  private protectMode: string = 'socket';
  private coverage: boolean = false;
  private controlResult: string = 'Control: NOT RUN';
  private client: ControlClient = new ControlClient((reason: string) => {
    this.controlResult = `Control channel closed (${reason}); state needs resync`;
    this.render();
  });
  private tcpPending: boolean = false;
  private tcpResult: string = 'UI TCP controls: NOT RUN';
  private echoResult: string = 'UDP fixture: NOT RUN';
  private directory: string = '';
  private observer: vpnExtension.VpnObserver | undefined = undefined;
  private listener: ((value: string) => void) | undefined = undefined;
  private timer: number = -1;
  private epoch: string = '';
  private sequence: number = 0;
  private cancelled: boolean = false;
  private startSettled: boolean = false;
  private authorization: string = 'not observed';
  private stopPending: boolean = false;
  private stopAttempted: boolean = false;
  private releaseObserved: boolean = false;
  private startedAt: number = 0;
  private events: string[] = [];
  private observation: string = 'No active attempt; persisted snapshots are not live state.';
  private authorizationCallback = (allowed: boolean): void => {
    if (!this.epoch) {
      this.note(`Authorization callback (${allowed ? 'allowed' : 'denied'}) with no file-lease attempt`);
      return;
    }
    this.authorization = allowed ? 'allowed' : 'denied';
    this.note(`Authorization ${this.authorization}`);
    if (!allowed) {
      this.cancelled = true;
      try {
        this.sendCommand('stop');
      } catch (error) {
        this.note('Denied stop intent failed: ' + errorText(error as Error));
      }
      this.finishDenied();
    }
  };

  // Local injection only (launch Want parameter); private IPv4 literal and port.
  setEndpoint(raw: string): void {
    if (this.epoch) {
      this.note('TCP endpoint change refused during an attempt');
      return;
    }
    const endpoint = parseEndpoint(raw);
    this.endpoint = endpoint ? `${endpoint.address}:${endpoint.port}` : '';
    this.note(endpoint ? 'TCP probe endpoint configured' : 'TCP probe endpoint rejected');
  }

  setControl(enabled: boolean, mode: string = '1'): void {
    this.controlMode = mode === 'idle' ? 'idle' : '1';
    if (this.epoch) {
      this.note('Control mode change refused during an attempt');
      return;
    }
    this.control = enabled;
    this.note(enabled ? 'Control mode enabled' : 'Control mode disabled');
  }

  // Works with or without a UI attempt: a reopened UI finds an existing service.
  async controlConnect(): Promise<void> {
    await this.controlRun('connect', async (): Promise<string> => {
      const hello = await this.client.connect(this.directory + '/' + CONTROL_SOCKET);
      const snapshot = await this.client.request('snapshot', undefined);
      return `hello ok serverPid=${hello.serverPid} peerPid=${hello.peerPid} epoch=${hello.epoch?.slice(0, 8)}; ` +
        this.describe(snapshot);
    });
  }

  async controlRequest(method: string, stale: boolean): Promise<void> {
    await this.controlRun(method + (stale ? '-stale' : ''), async (): Promise<string> => {
      const epoch = stale ? '00000000-0000-4000-8000-000000000000' : undefined;
      return this.describe(await this.client.request(method, epoch));
    });
  }

  async controlSubscribe(): Promise<void> {
    await this.controlRun('subscribe', async (): Promise<string> => {
      const response = await this.client.subscribe();
      return this.describe(response).slice(0, 120) + ` openingSeq=${response.seq}`;
    });
  }

  setIpv6(raw: string): void {
    this.ipv6 = raw === 'route' || raw === 'block' ? raw : 'off';
    this.note(`IPv6 mode ${this.ipv6}`);
  }

  setCancelAfterMs(raw: string): void {
    if (/^[0-9]{3,6}$/.test(raw)) {
      this.cancelAfterMs = Number(raw);
      this.note(`Socket attempt cancel after ${this.cancelAfterMs} ms`);
    }
  }

  setVariant(raw: string): void {
    this.variant = raw;
    this.note(`VpnConfig variant ${raw}`);
  }

  setIdleMs(raw: string): void {
    if (/^[0-9]{4,6}$/.test(raw)) {
      this.idleMs = Math.min(300000, Math.max(1000, Number(raw)));
      this.note(`Idle bound ${this.idleMs} ms`);
    }
  }

  // Socket-driven start (ADR 0007): start the Extension (bare = no Want parameters, like a
  // first-authorization launch), connect with retry, then send start{op} over the control socket.
  async socketStart(bare: boolean): Promise<void> {
    await this.controlRun(bare ? 'socket-start-bare' : 'socket-start', async (): Promise<string> => {
      if (this.socketOp !== '') {
        throw new Error('socket session already active');
      }
      const op = util.generateRandomUUID(true).toLowerCase();
      const started = Date.now();
      const want: Want = { bundleName: PROBE_BUNDLE, abilityName: PROBE_ABILITY };
      if (!bare) {
        want.parameters = { probeControl: 'idle', probeIdleMs: String(this.idleMs) };
      }
      let cancelled = false;
      const cancelTimer = this.cancelAfterMs > 0 ? setTimeout(() => {
        cancelled = true;
        hilog.error(0x0000, 'VpnControl', 'socket attempt cancelled by the UI at %{public}d ms', this.cancelAfterMs);
      }, this.cancelAfterMs) : -1;
      let startError = '';
      try {
        await vpnExtension.startVpnExtensionAbility(want);
      } catch (error) {
        startError = errorText(error as Error).slice(0, 60);
      }
      const startMs = Date.now() - started;
      clearTimeout(cancelTimer);
      if (cancelled || startError !== '') {
        // An abandoned or refused attempt never sends start: a late consent cannot create a VPN.
        return `startPromise=${startMs}ms ${startError ? 'rejected: ' + startError : 'resolved'}; ` +
          `${cancelled ? 'attempt cancelled before the Promise settled; ' : ''}no start sent`;
      }
      await this.client.close();
      const hello = await this.client.connectWithRetry(this.directory + '/' + CONTROL_SOCKET, 10000);
      const helloMs = Date.now() - started;
      await this.client.subscribe();
      const args: StartArgs = { op: op };
      if (this.outbound) {
        args.outbound = this.outbound;
      }
      if (this.protectFault !== 'none') {
        args.fault = this.protectFault;
      }
      if (this.ipv6 !== 'off') {
        args.ipv6 = this.ipv6;
      }
      if (this.variant !== 'none') {
        args.variant = this.variant;
      }
      const first = await this.client.request('start', undefined, args);
      const again = await this.client.request('start', undefined, args);
      if (first.ok) {
        this.socketOp = op;
      }
      while (Date.now() - started < 30000 &&
        !/"phase":"(created|stopped|failed|cleanup-unconfirmed)"/.test(this.client.lastStateEvent)) {
        await sleep(50);
      }
      const phase = (this.client.lastStateEvent.match(/"phase":"([a-z-]+)"/) ?? ['', 'NONE'])[1];
      return `startPromise=${startMs}ms hello=${helloMs}ms attempts=${this.client.connectAttempts} ` +
        `extPid=${hello.serverPid} start=${first.ok ? first.state : first.error} ` +
        `again=${again.ok ? again.state : again.error} phase=${phase} at ${Date.now() - started}ms`;
    });
  }

  // Performance sample on a running socket-driven session: a 20 MB download via the proxy and via
  // direct, then 50 concurrent small requests through direct (each a protected sing-box dial), then
  // the Extension's protect-latency and process figures from a fresh snapshot.
  async perfRun(): Promise<void> {
    await this.controlRun('perf', async (): Promise<string> => {
      const parts: string[] = [];
      const bytes = 20000000;
      for (const target of [[PERF_PROXY_ADDRESS, 'proxy'], [PERF_DIRECT_ADDRESS, 'direct']]) {
        const raw = await nativeProbe.httpProbeDownload(target[0], 80, PERF_HOST, `/__down?bytes=${bytes}`, bytes);
        const got = Number((raw.match(/"bytes":(\d+)/) ?? ['', '0'])[1]);
        const ms = Number((raw.match(/"ms":(\d+)/) ?? ['', '0'])[1]);
        const ttfb = (raw.match(/"firstByteMs":(-?\d+)/) ?? ['', '-1'])[1];
        const error = (raw.match(/"error":"([^"]*)"/) ?? ['', ''])[1];
        parts.push(`${target[1]} ${got}B in ${ms}ms = ${ms > 0 ? (got * 8 / ms / 1000).toFixed(1) : '0'}Mbit/s ` +
          `ttfb=${ttfb}ms${error ? ' err=' + error.slice(0, 40) : ''}`);
      }
      const burstStarted = Date.now();
      const requests: Promise<number>[] = [];
      for (let i = 0; i < 50; i++) {
        requests.push(nativeProbe.httpProbeGet(DIRECT_TRACE_ADDRESS, 80, TRACE_HOST, '/cdn-cgi/trace')
          .then((raw: string) => raw.includes('"status":"HTTP/1.1 200') ? 1 : 0).catch(() => 0));
      }
      const results = await Promise.all(requests);
      parts.push(`burst ${results.reduce((a: number, b: number) => a + b, 0)}/50 ok in ${Date.now() - burstStarted}ms`);
      const snapshot = await this.client.request('snapshot', undefined);
      try {
        const state = JSON.parse(snapshot.state ?? '{}') as PerfSnapshot;
        const box = JSON.parse(state.box || '{}') as PerfBox;
        const latency = box.latency;
        parts.push(latency ? `protect n=${latency.count} avg=${latency.avgUs}us max=${latency.maxUs}us ` +
          `buckets(<=1,2,5,10,20,50,100,>100ms)=${latency.buckets.join(',')}` : 'protect latency unavailable');
        parts.push(`ext ${state.ext}`);
      } catch (error) {
        parts.push('snapshot unreadable: ' + errorText(error as Error).slice(0, 60));
      }
      return parts.join(' | ');
    });
  }

  // Stops the socket-driven session over the channel, waits for the terminal state, then stops the Extension.
  async socketStop(): Promise<void> {
    await this.controlRun('socket-stop', async (): Promise<string> => {
      const started = Date.now();
      const first = await this.client.request('stop', undefined);
      const again = await this.client.request('stop', undefined);
      while (Date.now() - started < 15000 && !TERMINAL_PHASE.test(this.client.lastStateEvent)) {
        await sleep(50);
      }
      const phase = (this.client.lastStateEvent.match(/"phase":"([a-z-]+)"/) ?? ['', 'NONE'])[1];
      const terminalMs = Date.now() - started;
      const box = (this.client.lastStateEvent.match(/"box":"(.*?)","?/) ?? ['', ''])[1].slice(0, 300);
      await this.client.close();
      await vpnExtension.stopVpnExtensionAbility({ bundleName: PROBE_BUNDLE, abilityName: PROBE_ABILITY });
      this.socketOp = '';
      return `stop=${first.state ?? first.error} again=${again.state ?? again.error} terminal=${phase} after ` +
        `${terminalMs}ms; extension stop resolved; box ${box}`;
    });
  }

  // M2-003 store checks (StoreProbe.ets): seal in this process, drop the key, or tamper with the body.
  async storeAction(action: string): Promise<void> {
    await this.controlRun(`store-${action}`, async (): Promise<string> => {
      if (action === 'seal') {
        return storeSeal(this.directory, 2 * 1024 * 1024);
      }
      if (action === 'status') {
        return storeKeyStatus(this.directory);
      }
      return action === 'drop-key' ? storeDropKey() : storeTamper(this.directory);
    });
  }

  // Starts an Extension that never receives start and checks it answers; the idle bound and the
  // Extension's self-stop are observed externally (process list, hilog tag VpnIdle).
  async idleProbe(): Promise<void> {
    await this.controlRun('idle-probe', async (): Promise<string> => {
      const started = Date.now();
      await vpnExtension.startVpnExtensionAbility({
        bundleName: PROBE_BUNDLE, abilityName: PROBE_ABILITY,
        parameters: { probeControl: 'idle', probeIdleMs: String(this.idleMs) }
      });
      await this.client.close();
      const hello = await this.client.connectWithRetry(this.directory + '/' + CONTROL_SOCKET, 10000);
      const snapshot = await this.client.request('snapshot', undefined);
      await this.client.close();
      return `idle extPid=${hello.serverPid} idleMs=${this.idleMs} hello=${Date.now() - started}ms ` +
        `phase=${(snapshot.state?.match(/"phase":"([a-z-]+)"/) ?? ['', '?'])[1]}; no start sent`;
    });
  }

  // Test-only slow consumer in this process: subscribes and never reads.
  async controlStuck(open: boolean): Promise<void> {
    await this.controlRun(open ? 'stuck-open' : 'stuck-close', async (): Promise<string> => {
      if (!open) {
        return `closed ${nativeProbe.stuckClientClose()} stuck client(s)`;
      }
      const line = JSON.stringify({ v: CONTROL_PROTOCOL, id: 1, m: 'subscribe', epoch: this.client.epoch } as StuckSubscribe);
      return `holding ${nativeProbe.stuckClientOpen(this.directory + '/' + CONTROL_SOCKET, line)} stuck client(s)`;
    });
  }

  async controlBadFrame(): Promise<void> {
    await this.controlRun('bad-frame', async (): Promise<string> => {
      await this.client.sendRaw('{"v":2,"id":7,"m":"reboot"}\n');
      return 'bad frame sent; expecting server error and close';
    });
  }

  // M1-004 reconnect bound: 100 close/connect/hello/snapshot rounds against the same service, with this
  // process's descriptor and thread counts before and after. Leaves the channel connected.
  async controlReconnects(pauseMs: number): Promise<void> {
    await this.controlRun(`reconnect100 pause=${pauseMs}`, async (): Promise<string> => {
      const path = this.directory + '/' + CONTROL_SOCKET;
      const before = nativeProbe.processStats();
      let failures = 0;
      let maxMs = 0;
      let firstError = '';
      const epochs = new Set<string>();
      const trace: string[] = [];
      for (let round = 0; round < 100; round++) {
        if (round % 10 === 0) {
          trace.push(`${round}:${(nativeProbe.processStats().match(/"threads":(-?\d+)/) ?? ['', '?'])[1]}`);
        }
        if (pauseMs > 0) {
          await new Promise<void>((resolve: () => void) => { setTimeout(resolve, pauseMs); });
        }
        const started = Date.now();
        try {
          await this.client.close();
          const hello = await this.client.connect(path);
          epochs.add(hello.epoch ?? '');
          const snapshot = await this.client.request('snapshot', undefined);
          if (!snapshot.ok) {
            throw new Error('snapshot refused: ' + (snapshot.error ?? ''));
          }
        } catch (error) {
          failures++;
          firstError = firstError || errorText(error as Error).slice(0, 60);
        }
        maxMs = Math.max(maxMs, Date.now() - started);
      }
      const server = await this.client.request('snapshot', undefined);
      const stats = (server.state ?? '').match(/accepted=\d+|closed=\d+/g) ?? [];
      return `rounds=100 failures=${failures} maxMs=${maxMs} epochs=${epochs.size} threads ${trace.join(' ')} ` +
        `before=${before} ` +
        `after=${nativeProbe.processStats()} server ${stats.join(' ')}${firstError ? ' first=' + firstError : ''}`;
    });
  }

  // Control protocol v2 semantics on a running session (does not stop it): deadlines, timeout with
  // a late reply, stale epoch, revision mismatch and, for a socket-driven session, idempotent start.
  async controlSemantics(): Promise<void> {
    await this.controlRun('semantics', async (): Promise<string> => {
      const client = this.client;
      const path = this.directory + '/' + CONTROL_SOCKET;
      if (!client.connected) {
        await client.connect(path);
      }
      await client.subscribe();
      const parts: string[] = [];
      // Each stage is logged as it completes so a failure later keeps the earlier results.
      const stage = (text: string): void => {
        parts.push(text);
        hilog.error(0x0000, 'VpnControl', 'semantics stage %{public}s', text);
      };
      const timed = async (method: string, count: number): Promise<string> => {
        const samples: number[] = [];
        for (let i = 0; i < count; i++) {
          const started = Date.now();
          await client.request(method, undefined);
          samples.push(Date.now() - started);
        }
        samples.sort((a: number, b: number) => a - b);
        return `${method} n=${count} min=${samples[0]} p50=${samples[Math.floor(count / 2)]} max=${samples[count - 1]}ms`;
      };
      stage(await timed('snapshot', 30));
      stage(await timed('hello', 10));
      // Timeout: the server answers after the deadline; the late reply must not resolve anything.
      let slow = 'resolved (UNEXPECTED)';
      try {
        await client.request('slow-snapshot', undefined);
      } catch (error) {
        slow = errorText(error as Error).slice(0, 40);
      }
      await sleep(2500);
      stage(`slow: ${slow}; late=${client.lateReplies} resync=${client.needsResync ? 1 : 0}`);
      const resynced = await client.request('snapshot', undefined);
      client.needsResync = !resynced.ok;
      const stale = await client.request('snapshot', '00000000-0000-4000-8000-000000000000');
      stage(`stale: ${stale.ok ? 'ok (UNEXPECTED)' : stale.error}`);
      // Revision mismatch: a client built from another revision is refused at hello and closed.
      const other = new ControlClient(() => {});
      other.revisionOverride = 'proxypane-control-1';
      let mismatch = 'connected (UNEXPECTED)';
      try {
        await other.connect(path);
      } catch (error) {
        mismatch = errorText(error as Error).slice(0, 60);
      }
      await other.close();
      stage(`rev: ${mismatch}`);
      if (this.socketOp !== '') {
        const same = await client.request('start', undefined, { op: this.socketOp });
        const busy = await client.request('start', undefined, { op: util.generateRandomUUID(true).toLowerCase() });
        stage(`start same-op: ${same.ok ? 'ok ' + (same.state ?? '') : same.error}; ` +
          `other-op: ${busy.ok ? 'ok (UNEXPECTED)' : busy.error}`);
      }
      const during = await client.request('snapshot', undefined);
      const counters = (during.state ?? '').match(/(request_start|staleEpoch|protocolError)=\d+/g) ?? [];
      stage(`server ${counters.join(' ')}`);
      stage(`client ${client.subscriptionStats().split('; ')[1] ?? ''}`);
      return parts.join(' | ');
    });
  }

  // Test-only: SIGKILL this UI process; the Extension and VPN are observed externally.
  killUiProcess(): void {
    hilog.error(0x0000, 'VpnControl', 'fault injection: SIGKILL UI pid=%{public}d', process.pid);
    nativeProbe.killSelf();
  }

  async controlDisconnect(): Promise<void> {
    await this.controlRun('disconnect', async (): Promise<string> => {
      await this.client.close();
      return 'channel closed by UI only; VPN not stopped';
    });
  }

  private describe(response: ControlResponse): string {
    return `${response.ok ? 'ok' : 'refused'}${response.error ? ' (' + response.error + ')' : ''} ` +
      `epoch=${response.epoch?.slice(0, 8) ?? '-'} state=${response.state ?? ''}`;
  }

  private async controlRun(label: string, action: () => Promise<string>): Promise<void> {
    const started = Date.now();
    try {
      const text = await action();
      this.controlResult = `Control ${label} (rtt=${Date.now() - started}ms): ${text}`.slice(0, 700);
    } catch (error) {
      this.controlResult = `Control ${label} FAIL (after ${Date.now() - started}ms): ${errorText(error as Error)}`;
    }
    hilog.error(0x0000, 'VpnControl', '%{public}s', this.controlResult);
    this.render();
  }

  // Test-only: forwarded to the Extension; the Extension validates it again.
  setProtectFault(value: string): void {
    this.protectFault = value === 'reject' || value === 'timeout' || value === 'late' || value === 'stall' ||
      value === 'skip' ? value : 'none';
    this.note('Protect fault injection: ' + this.protectFault);
  }

  // Test-only coverage switches, forwarded to the Extension and validated there again.
  setCoverage(mode: string, coverage: boolean): void {
    this.protectMode = mode === 'process' || mode === 'process-early' ? mode : 'socket';
    this.coverage = coverage;
    this.note(`Protect mode ${this.protectMode}; coverage ${coverage ? 'on' : 'off'}`);
  }

  setOutbound(raw: string): void {
    if (this.epoch) {
      this.note('Proxy outbound change refused during an attempt');
      return;
    }
    this.outbound = parseOutbound(raw) !== undefined ? raw : '';
    this.note(this.outbound ? 'Proxy outbound configured' : 'Proxy outbound rejected');
  }

  // Unprotected UI-process DNS-over-UDP A queries: 1.0.0.1 via direct, 1.1.1.1 via the proxy.
  async sendDnsProbe(): Promise<void> {
    if (!this.epoch || this.cancelled || this.tcpPending || !this.outbound) {
      this.note('DNS probe refused: no active attempt, outbound or request pending');
      return;
    }
    const epoch = this.epoch;
    this.tcpPending = true;
    this.traceResult = 'DNS UDP probe pending';
    this.render();
    const parts: string[] = [];
    try {
      for (const address of [DIRECT_TRACE_ADDRESS, PROXY_TRACE_ADDRESS]) {
        const label = address === PROXY_TRACE_ADDRESS ? 'dns-proxy' : 'dns-direct';
        const raw = await nativeProbe.udpDnsQuery(address, 53, 'example.com');
        hilog.error(0x0000, 'TcpProbe', 'epoch=%{public}s %{public}s %{public}s', epoch, label, raw);
        parts.push(`${label}: ${raw}`);
      }
    } catch (error) {
      parts.push('DNS probe error: ' + errorText(error as Error).slice(0, 80));
    } finally {
      this.tcpPending = false;
      this.traceResult = parts.join('\n');
      this.render();
    }
  }

  // Test-only: ask the Extension to set VpnConfig.dnsAddresses and hijack that server in sing-box.
  // Binding experiment (2026-10-13): extended B* attempts plus a 224.0.0.251/32 route; needs an endpoint.
  setBindExperiment(enabled: boolean): void {
    this.bindExperiment = enabled;
    this.note('Bind experiment ' + (enabled ? 'on' : 'off'));
  }

  setVpnDns(mode: string): void {
    this.vpnDns = mode === '1' || mode === 'servfail' || mode === 'refused' || mode === 'nxdomain' ||
      mode === 'drop' || mode === 'fake' ? mode : 'off';
    this.note('VPN DNS ' + this.vpnDns);
  }

  // System resolution from the UI process through two APIs, each with a fresh random name that
  // public DNS answers with 10.11.12.13 (nip.io); the name identifies the query in sing-box logs.
  async sendSystemDns(): Promise<void> {
    if (this.tcpPending) {
      this.note('System DNS refused: request pending');
      return;
    }
    this.tcpPending = true;
    this.traceResult = 'System DNS pending';
    this.render();
    const fresh = (): string => util.generateRandomUUID(true).slice(0, 8) + '.10.11.12.13.nip.io';
    const parts: string[] = [];
    const fake = this.vpnDns === 'fake' && this.epoch ? fakeDnsNames(this.epoch) : undefined;
    const arkName = fake ? fake[0] : fresh();
    const started = Date.now();
    try {
      const addresses = await connection.getAddressesByName(arkName);
      parts.push(`sysdns-ark ${arkName}: ok n=${addresses.length} first=${addresses[0]?.address ?? ''} ` +
        `${Date.now() - started}ms`);
    } catch (error) {
      parts.push(`sysdns-ark ${arkName}: code=${(error as BusinessError).code} ${Date.now() - started}ms`);
    }
    const nativeName = fake ? fake[1] : fresh();
    try {
      parts.push(`sysdns-native ${nativeName}: ` + await nativeProbe.resolveName(nativeName));
    } catch (error) {
      parts.push(`sysdns-native ${nativeName}: error ` + errorText(error as Error).slice(0, 80));
    }
    for (const part of parts) {
      hilog.error(0x0000, 'TcpProbe', 'epoch=%{public}s %{public}s', this.epoch ?? 'none', part);
    }
    this.tcpPending = false;
    this.traceResult = parts.join('\n');
    this.render();
  }

  // Unprotected UI-process HTTP GETs by IP: one address routed to the proxy
  // outbound, one to direct. Only status and the reported client address are shown.
  async sendHttpTrace(): Promise<void> {
    if ((!this.epoch && this.socketOp === '') || this.cancelled || this.tcpPending || !this.outbound) {
      this.note('HTTP trace refused: no active attempt, outbound or request pending');
      return;
    }
    const epoch = this.epoch || this.socketOp;
    this.tcpPending = true;
    this.traceResult = 'HTTP trace pending';
    this.render();
    const parts: string[] = [];
    try {
      for (const address of [PROXY_TRACE_ADDRESS, DIRECT_TRACE_ADDRESS]) {
        const label = address === PROXY_TRACE_ADDRESS ? 'proxy' : 'direct';
        const raw = await nativeProbe.httpProbeGet(address, 80, TRACE_HOST, '/cdn-cgi/trace');
        hilog.error(0x0000, 'TcpProbe', 'epoch=%{public}s trace-%{public}s %{public}s', epoch, label, raw);
        parts.push(`${label}: ${raw}`);
      }
    } catch (error) {
      parts.push('HTTP trace error: ' + errorText(error as Error).slice(0, 80));
    } finally {
      this.tcpPending = false;
      this.traceResult = parts.join('\n');
      this.render();
    }
  }

  // UI-process HTTP GETs to IPv6 literals: one routed into the VPN in 'route' mode, one never routed
  // except by 'block'. The reported ip= is the public address that served the request.
  async sendHttpTrace6(): Promise<void> {
    if (this.tcpPending) {
      this.note('IPv6 trace refused: request pending');
      return;
    }
    this.tcpPending = true;
    const parts: string[] = [];
    try {
      for (const address of [DIRECT_TRACE_ADDRESS6, BYPASS_TRACE_ADDRESS6]) {
        const label = address === DIRECT_TRACE_ADDRESS6 ? 'v6-routed' : 'v6-bypass';
        const raw = await nativeProbe.httpProbeGet(address, 80, TRACE_HOST, '/cdn-cgi/trace');
        hilog.error(0x0000, 'TcpProbe', 'trace-%{public}s %{public}s', label, raw);
        parts.push(`${label}: ${raw}`);
      }
    } catch (error) {
      parts.push('IPv6 trace error: ' + errorText(error as Error).slice(0, 80));
    } finally {
      this.tcpPending = false;
      this.traceResult = parts.join('\n');
      this.render();
    }
  }

  attach(directory: string, listener: (value: string) => void): void {
    this.directory = directory;
    this.listener = listener;
    if (this.observer) {
      this.render();
      return;
    }
    try {
      this.observer = vpnExtension.createVpnObserver();
      this.observer.onAuthorizationResult(this.authorizationCallback);
      this.note('Authorization observer registered');
    } catch (error) {
      this.note('Observer failed: ' + errorText(error as Error));
      this.observer = undefined;
    }
    this.ensureTimer();
    this.render();
  }

  detach(): void {
    // Stop is written before dropping observations. Never renew a detached UI lease.
    // In control mode, leaving the page only unsubscribes (ADR 0004); the VPN keeps running.
    if (this.epoch && !this.control) {
      this.cancel();
    }
    if (this.observer) {
      try {
        this.observer.offAuthorizationResult(this.authorizationCallback);
      } catch (error) {
        this.note('Observer unregister failed: ' + errorText(error as Error));
      }
      this.observer = undefined;
    }
    this.listener = undefined;
    if (!this.epoch) {
      this.clearTimer();
    }
  }

  async start(cancelImmediately: boolean = false): Promise<void> {
    if (this.epoch || this.echoPending || !this.observer || !this.listener) {
      this.note('Start refused: unresolved attempt or observer unavailable');
      return;
    }
    const generatedEpoch = util.generateRandomUUID(true);
    hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=UI-epoch-generated length=%{public}d lowercase=%{public}s',
      generatedEpoch.length, `${generatedEpoch === generatedEpoch.toLowerCase()}`);
    this.epoch = generatedEpoch.toLowerCase();
    this.sequence = 0;
    this.startedAt = Date.now();
    this.cancelled = false;
    this.startSettled = false;
    this.stopPending = false;
    this.stopAttempted = false;
    this.releaseObserved = false;
    this.authorization = 'not observed';
    this.echoResult = 'UDP fixture: NOT RUN';
    this.observation = 'Awaiting Extension; start Promise is not TUN success.';
    const epoch = this.epoch;
    try {
      this.sendCommand('start');
      this.ensureTimer();
      this.note('Start requested');
      const pending = vpnExtension.startVpnExtensionAbility(this.want());
      if (cancelImmediately) {
        this.cancel();
      }
      await pending;
      if (this.epoch === epoch) {
        this.startSettled = true;
        this.note('start Promise resolved; awaiting actual Extension state');
        this.finishDenied();
      }
    } catch (error) {
      if (this.epoch === epoch) {
        this.startSettled = true;
        this.cancelled = true;
        this.note('Start failed; cleanup UNKNOWN: ' + errorText(error as Error));
        try {
          this.sendCommand('stop');
        } catch (writeError) {
          this.note('Stop intent failed: ' + errorText(writeError as Error));
        }
        this.finishDenied();
      }
    }
  }

  async sendEcho(): Promise<void> {
    if (!this.epoch || this.cancelled || this.echoPending) {
      this.note('UDP fixture refused: no active attempt or request pending');
      return;
    }
    const epoch = this.epoch;
    try {
      const snapshot = readSnapshot(this.directory);
      if (snapshot.epoch !== epoch || snapshot.observedAt < this.startedAt ||
        snapshot.sequence > this.sequence || !fresh(snapshot.observedAt) ||
        snapshot.phase !== 'created' || !snapshot.hasTun || !snapshot.tun) {
        throw new Error('No fresh matching TUN observation');
      }
      const engine = parseTunEcho(snapshot.tun);
      if (engine.state !== 'running' || engine.activeWorkers !== 1 || engine.error !== '') {
        throw new Error('TUN reader not ready');
      }
      this.echoPending = true;
      this.echoResult = 'UDP fixture pending (3 second bound)';
      this.render();
      const raw = await nativeProbe.tunEchoSend(epoch);
      const result = parseTunEchoResult(raw);
      this.echoResult = (result.sent && result.received && result.closed && result.error === '' ?
        'UDP exact reply PASS: ' : 'UDP exact reply FAIL: ') + raw;
      hilog.info(0x0000, 'TunEchoProbe', '%{public}s', this.echoResult);
    } catch (error) {
      this.echoResult = 'UDP fixture FAIL: ' + errorText(error as Error);
    } finally {
      this.echoPending = false;
      this.render();
    }
  }

  // Unprotected UI-process TCP to the LAN endpoint and to the VPN-only address.
  // Runs while the current attempt's TUN reader is live; results are recorded only.
  async sendTcpControls(): Promise<void> {
    const endpoint = parseEndpoint(this.endpoint);
    if (!this.epoch || this.cancelled || this.tcpPending || !endpoint) {
      this.note('UI TCP controls refused: no active attempt, endpoint or request pending');
      return;
    }
    const epoch = this.epoch;
    this.tcpPending = true;
    this.tcpResult = 'UI TCP controls pending';
    this.render();
    const parts: string[] = [];
    try {
      for (const target of [endpoint.address, RESERVED_ADDRESS]) {
        const label = target === RESERVED_ADDRESS ? 'UI-X' : 'UI-U';
        const marker = util.generateRandomUUID(true).toLowerCase();
        hilog.error(0x0000, 'TcpProbe', 'epoch=%{public}s %{public}s-marker %{public}s', epoch, label, marker);
        const id = nativeProbe.tcpProbePrepare(target, endpoint.port, marker);
        nativeProbe.tcpProbeSettle(id, 'unprotected');
        const raw = await nativeProbe.tcpProbeRun(id);
        hilog.error(0x0000, 'TcpProbe', 'epoch=%{public}s %{public}s %{public}s', epoch, label, raw);
        const value = parseTcpProbeResult(raw);
        parts.push(`${label} port=${value.localPort} connect=${value.connectCalls} conn=${value.connected ? 1 : 0} ` +
          `echo=${value.echoed ? 1 : 0} closed=${value.closed ? 1 : 0}` +
          (value.error ? ` err=${value.error.slice(0, 40)}` : ''));
      }
    } catch (error) {
      parts.push('UI TCP error: ' + errorText(error as Error).slice(0, 80));
    } finally {
      this.tcpPending = false;
      this.tcpResult = parts.join(' | ');
      this.render();
    }
  }

  cancel(): void {
    if (!this.epoch) {
      this.note('No owned attempt to stop');
      return;
    }
    this.cancelled = true;
    try {
      this.sendCommand('stop');
      this.note('Cancel/stop intent written; waiting for destroy or authorization denial');
    } catch (error) {
      this.note('Stop intent failed; lease will expire: ' + errorText(error as Error));
    }
    this.finishDenied();
    if (this.epoch && this.stopAttempted && !this.stopPending) {
      this.stopExtension(this.releaseObserved);
    }
  }

  stopUnconfirmed(): void {
    if (!this.epoch || this.stopPending || !this.startSettled) {
      this.note('Platform fallback requires an owned settled start attempt');
      return;
    }
    this.note('Explicit platform stop fallback; resource cleanup remains UNKNOWN');
    this.stopExtension(false);
  }

  private want(): Want {
    const want: Want = {
      bundleName: PROBE_BUNDLE, abilityName: PROBE_ABILITY,
      parameters: { probeEpoch: this.epoch }
    };
    if (this.endpoint && want.parameters) {
      want.parameters['probeEndpoint'] = this.endpoint;
    }
    if (this.outbound && want.parameters) {
      want.parameters['probeOutbound'] = this.outbound;
    }
    if (this.vpnDns !== 'off' && want.parameters) {
      want.parameters['probeVpnDns'] = this.vpnDns;
    }
    if (this.bindExperiment && want.parameters) {
      want.parameters['probeBindExperiment'] = '1';
    }
    if (this.protectFault !== 'none' && want.parameters) {
      want.parameters['probeProtectFault'] = this.protectFault;
    }
    if (this.protectMode !== 'socket' && want.parameters) {
      want.parameters['probeProtectMode'] = this.protectMode;
    }
    if (this.coverage && want.parameters) {
      want.parameters['probeCoverage'] = '1';
    }
    if (this.control && want.parameters) {
      want.parameters['probeControl'] = this.controlMode;
    }
    return want;
  }

  private sendCommand(action: string): void {
    // A single event-loop owner writes intent. Once cancelled, start cannot overwrite stop.
    const command: ProbeCommand = {
      version: 1, epoch: this.epoch, sequence: ++this.sequence,
      issuedAt: Date.now(), action: this.cancelled ? 'stop' : action
    };
    writeCommand(this.directory, command);
  }

  private ensureTimer(): void {
    if (this.timer === -1) {
      this.timer = setInterval(() => this.tick(), 250);
    }
  }

  private clearTimer(): void {
    if (this.timer !== -1) {
      clearInterval(this.timer);
      this.timer = -1;
    }
  }

  private tick(): void {
    if (!this.epoch) {
      return;
    }
    if (!this.cancelled && this.listener) {
      try {
        this.sendCommand('start');
      } catch (error) {
        this.cancelled = true;
        this.note('Lease write failed: ' + errorText(error as Error));
      }
    }
    try {
      const value = readSnapshot(this.directory);
      if (value.epoch !== this.epoch || value.observedAt < this.startedAt ||
        value.observedAt > Date.now() || value.sequence > this.sequence) {
        this.observation = 'UNKNOWN: ignoring previous-attempt snapshot';
      } else {
        const freshness = fresh(value.observedAt) ? 'recent observation' : 'STALE / not live';
        this.observation = `${value.phase} (${freshness}), extPid=${value.pid}, hasTun=${value.hasTun}\n${value.detail}` +
          (value.tun ? '\nTUN: ' + value.tun : '') + (value.tcp ? '\nTCP: ' + value.tcp : '');
        if (value.phase === 'stopped' && !value.hasTun && !this.stopAttempted &&
          this.startSettled) {
          // A terminal same-attempt receipt is historical evidence, never a live heartbeat.
          this.stopExtension(true);
        } else if (value.phase === 'cleanup-unconfirmed' && !this.stopAttempted && this.startSettled) {
          this.stopExtension(false);
        } else if (value.phase === 'failed') {
          this.cancelled = true;
          if (!this.stopAttempted && this.startSettled) {
            this.note('Cleanup failed; requesting platform stop fallback, release remains UNKNOWN');
            this.stopExtension(false);
          }
        }
      }
    } catch (error) {
      this.observation = 'UNKNOWN: no valid same-attempt snapshot; ' + errorText(error as Error);
    }
    if (!this.listener && Date.now() - this.startedAt > 30000) {
      this.clearTimer();
      this.observation = 'UNKNOWN: observation ended; lease no longer renewed';
    }
    this.render();
  }

  private finishDenied(): void {
    if (this.authorization === 'denied' && this.startSettled) {
      this.observation = 'Authorization denied; no TUN success claimed.';
      this.epoch = '';
      this.note('Denied attempt finished');
      if (!this.listener) {
        this.clearTimer();
      }
    }
  }

  private async stopExtension(releaseObserved: boolean): Promise<void> {
    this.cancelled = true;
    this.stopPending = true;
    this.stopAttempted = true;
    this.releaseObserved = releaseObserved;
    const epoch = this.epoch;
    try {
      this.sendCommand('stop');
      await vpnExtension.stopVpnExtensionAbility(this.want());
      if (this.epoch === epoch) {
        this.note(releaseObserved ? 'Extension stop Promise resolved after destroy/no-create observation' :
          'Extension stop resolved; descriptor cleanup UNKNOWN; restart blocked');
        if (releaseObserved) {
          this.epoch = '';
        }
        if (!this.listener) {
          this.clearTimer();
        }
      }
    } catch (error) {
      this.note('Extension stop failed; UNKNOWN; Cancel/stop retries: ' + errorText(error as Error));
    }
    this.stopPending = false;
    this.render();
  }

  private note(message: string): void {
    this.events.push(message);
    if (this.events.length > 8) {
      this.events.shift();
    }
    this.render();
  }

  private render(): void {
    const status = this.statusText();
    if (status !== this.lastLogged) {
      // Mirror for scripted observation; the status never contains credentials.
      this.lastLogged = status;
      hilog.error(0x0000, 'VpnStatus', '%{public}s', status.replace(/\n/g, ' || ').slice(0, 3000));
    }
    this.listener?.(status);
  }

  private statusText(): string {
    return `UI pid=${process.pid}; attempt=${this.epoch ? 'active' : 'none'}; authorization=${this.authorization}; ` +
      `tcpEndpoint=${this.endpoint ? 'set' : 'none'}; proxyOutbound=${this.outbound ? 'set' : 'none'}; control=${this.control ? 'on' : 'off'}; ` +
      `uiStats=${nativeProbe.processStats()}\n` +
      this.observation + '\n' + this.echoResult + '\n' + this.tcpResult + '\n' + this.traceResult + '\n' + this.controlResult + '\n' +
      'Sub: ' + this.client.subscriptionStats() + '\n' +
      this.events.join('\n');
  }
}

export const vpnProbeController: ProbeController = new ProbeController();
