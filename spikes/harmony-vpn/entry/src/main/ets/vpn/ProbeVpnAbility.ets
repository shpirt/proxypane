import { storeExtensionOpen } from './StoreProbe';
import { Want } from '@kit.AbilityKit';
import { VpnExtensionAbility, connection as netConnection, vpnExtension } from '@kit.NetworkKit';
import { process, util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { parseTunEcho } from './TunEchoProbe';
import {
  PROXY_TRACE_ADDRESS, DIRECT_TRACE_ADDRESS, COVERAGE_DOH_ADDRESS, ProbeEndpoint, RESERVED_ADDRESS, parseEndpoint, parseOutbound,
  parseTcpProbeResult, parseTunWatch, DIRECT_TRACE_ADDRESS6, TUN_PREFIX6, PERF_PROXY_ADDRESS, PERF_DIRECT_ADDRESS
} from './TcpProbe';
import nativeProbe from 'libnativeprobe.so';
import { ControlHost, NativeControlServer, StartOutcome } from './NativeControlServer';
import { CONTROL_SOCKET, StartArgs } from './ControlProtocol';
import {
  ProbeCommand, ProbeSnapshot, PROBE_ABILITY, PROBE_BUNDLE, errorText, fresh, readCommand, validEpoch, writeSnapshot
} from './ProbeChannel';
import { FAKE_DNS_ADDRESS, fakeDnsNames } from './TcpProbe';

// Interface for the binding experiment (B/BI); the test runs on Wi-Fi.
const BIND_INTERFACE: string = 'wlan0';
const MISSING_INTERFACE: string = 'ppnone0';
const MDNS_GROUP: string = '224.0.0.251';

interface BindAttempt {
  label: string;
  method: string;
}

// Second address of the sing-box TUN /30; used as the VPN DNS server in the VPN DNS experiment.
const VPN_DNS_ADDRESS: string = '172.19.0.2';
// Socket-driven start (ADR 0007): how long an Extension without a start command waits.
const DEFAULT_IDLE_MS: number = 10000;

interface ControlSnapshot {
  phase: string;
  socketMode: boolean;
  op: string;
  ext: string;
  hasTun: boolean;
  stopping: boolean;
  pid: number;
  uptimeMs: number;
  detail: string;
  server: string;
  box: string;
}

interface DescriptorObservation {
  closed: boolean;
  detail: string;
}

interface NativeDescriptorSnapshot {
  version: number;
  fdFlags: number;
  fcntlErrno: number;
  statErrno: number;
  device: string;
  inode: string;
  character: boolean;
}

function validIdentity(value: string): boolean {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) &&
    (value.length < 20 || value <= '18446744073709551615');
}

function validErrno(value: number): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647;
}

function parseDescriptorObservation(raw: string): DescriptorObservation {
  if (typeof raw !== 'string' || raw.length < 2 || raw.length > 256) {
    throw new Error('Native descriptor observation size invalid');
  }
  const value = JSON.parse(raw) as NativeDescriptorSnapshot;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 7 ||
    value.version !== 2 || typeof value.fdFlags !== 'number' || !Number.isInteger(value.fdFlags) ||
    value.fdFlags < -1 || value.fdFlags > 2147483647 || !validErrno(value.fcntlErrno) ||
    !validErrno(value.statErrno) ||
    typeof value.character !== 'boolean' || typeof value.device !== 'string' || typeof value.inode !== 'string') {
    throw new Error('Native descriptor observation shape invalid');
  }
  if ((value.fdFlags >= 0) !== (value.fcntlErrno === 0)) {
    throw new Error('Native fcntl observation invalid');
  }
  let metadata: string;
  if (value.statErrno === 0) {
    if (!validIdentity(value.device) || !validIdentity(value.inode)) {
      throw new Error('Native fstat metadata invalid');
    }
    metadata = `fstat dev=${value.device},ino=${value.inode},char=${value.character}`;
  } else {
    if (value.device !== '' || value.inode !== '' || value.character) {
      throw new Error('Native failed fstat observation invalid');
    }
    metadata = `fstat errno=${value.statErrno}`;
  }
  const descriptor = value.fdFlags >= 0 ? `fcntl flags=${value.fdFlags}` : `fcntl errno=${value.fcntlErrno}`;
  // Separate observations are not atomic; an inconsistent result cannot confirm closure.
  const closed = value.fcntlErrno === 9 && value.statErrno === 9;
  const state = closed ? 'closed at observations' :
    (value.fdFlags >= 0 && value.statErrno !== 9 ? 'fd number open' : 'UNKNOWN');
  return {
    closed: closed,
    detail: `${state}; ${descriptor}; ${metadata}; no identity continuity proof`
  };
}

// Owns connection, create/destroy serialization and the original TUN descriptor.
// It never closes that descriptor separately; destroy semantics remain an experiment.
export default class ProbeVpnAbility extends VpnExtensionAbility {
  private connection: vpnExtension.VpnConnection | undefined = undefined;
  private epoch: string = '';
  private sequence: number = 1;
  private timer: number = -1;
  private creating: boolean = false;
  private stopping: boolean = false;
  private cleanupStarted: boolean = false;
  private fd: number = -1;
  private tunId: number = 0;
  private tun: string = '';
  private phase: string = 'creating';
  private detail: string = 'Extension onCreate';
  private snapshotLogged: boolean = false;
  private endpoint: ProbeEndpoint | undefined = undefined;
  // Binding experiment: adds the mDNS group route and runs the extended B* sequence instead of X/N/T.
  private bindExperiment: boolean = false;
  private tcp: string = '';
  private tcpTask: Promise<void> | undefined = undefined;
  private tunStartedAt: number = 0;
  private boxRunning: boolean = false;
  private boxAttempted: boolean = false;
  private outbound: string | undefined = undefined;
  // Test-only protect fault injection for sing-box dials: none | reject | timeout | late | stall | skip.
  private protectFault: string = 'none';
  // Test-only: 'process' calls protectProcessNet() once after create(), 'process-early' before create();
  // both let every socket through without per-socket protect.
  private protectMode: string = 'socket';
  // Test-only: adds a remote rule-set, a urltest group and DoH so their sockets exercise the protect path.
  private coverage: boolean = false;
  // Test-only: VpnConfig.dnsAddresses points at VPN_DNS_ADDRESS, which sing-box hijacks. 'answer' resolves
  // normally; 'servfail'/'refused'/'nxdomain' answer every nip.io query with that rcode and 'drop' never
  // answers, to expose resolver fallback.
  private vpnDns: string = 'off';
  // M1-004 control mode: VPN lifetime is decoupled from the UI lease.
  private control: boolean = false;
  private controlServer: NativeControlServer | undefined = undefined;
  // Socket-driven start (ADR 0007): the Extension opens the control socket first and creates the
  // VPN only on a start command over it; nothing is read from the Want or the file lease.
  private socketMode: boolean = false;
  private startOp: string = '';
  // Test-only IPv6 policy for a socket-driven session: off | route | block.
  private ipv6: string = 'off';
  private variant: string = 'none';
  private idleTimer: number = -1;
  private controlTimer: number = -1;
  private boxTimer: number = -1;

  onCreate(want: Want): void {
    hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=onCreate entered');
    hilog.error(0x0000, 'VpnEnv', 'extension onCreate pid=%{public}d', process.pid);
    storeExtensionOpen(this.context);
    // Names only (never values: some parameters carry credentials), to see which Want reached us.
    hilog.error(0x0000, 'VpnProbe', 'diagnostic want bundle=%{public}s ability=%{public}s action=%{public}s keys=%{public}s',
      want.bundleName ?? '', want.abilityName ?? '', want.action ?? '',
      want.parameters ? Object.keys(want.parameters).sort().join(',').slice(0, 400) : '(none)');
    const epoch = want.parameters?.probeEpoch;
    hilog.error(0x0000, 'VpnProbe',
      'diagnostic parameters=%{public}s epochType=%{public}s epochLength=%{public}d lowercase=%{public}s valid=%{public}s',
      `${want.parameters !== undefined}`, typeof epoch, typeof epoch === 'string' ? epoch.length : -1,
      `${typeof epoch === 'string' && epoch === epoch.toLowerCase()}`,
      `${typeof epoch === 'string' && validEpoch(epoch)}`);
    try {
      hilog.error(0x0000, 'VpnProbe', 'diagnostic filesDirMatchesApplication=%{public}s',
        `${this.context.filesDir === this.context.getApplicationContext().filesDir}`);
    } catch (error) {
      hilog.error(0x0000, 'VpnProbe', 'diagnostic context comparison failed code=%{public}d',
        (error as BusinessError).code);
    }
    if (want.parameters?.probeControl === 'idle' || typeof epoch !== 'string' || !validEpoch(epoch)) {
      // First-authorization launches carry no caller parameters: the product path never needs them.
      this.startIdle(want.parameters?.probeIdleMs);
      return;
    }
    this.epoch = epoch;
    const rawEndpoint = want.parameters?.probeEndpoint;
    if (rawEndpoint !== undefined) {
      this.endpoint = typeof rawEndpoint === 'string' ? parseEndpoint(rawEndpoint) : undefined;
      if (!this.endpoint) {
        this.phase = 'stopped';
        this.detail = 'Invalid TCP probe endpoint; no connection created';
        this.publish();
        return;
      }
    }
    this.bindExperiment = this.endpoint !== undefined && want.parameters?.probeBindExperiment === '1';
    this.control = want.parameters?.probeControl === '1';
    const protectMode = want.parameters?.probeProtectMode;
    this.protectMode = protectMode === 'process' ? 'process' : protectMode === 'process-early' ? 'process-early' :
      'socket';
    this.coverage = want.parameters?.probeCoverage === '1';
    const vpnDns = want.parameters?.probeVpnDns;
    const failure = ['servfail', 'refused', 'nxdomain', 'drop', 'fake'].find((mode: string) => mode === vpnDns);
    this.vpnDns = vpnDns === '1' ? 'answer' : failure ?? 'off';
    const fault = want.parameters?.probeProtectFault;
    this.protectFault = fault === 'reject' ? 'reject' : fault === 'timeout' ? 'timeout' : fault === 'late' ? 'late' : 'none';
    const rawOutbound = want.parameters?.probeOutbound;
    if (rawOutbound !== undefined) {
      // Credentials: only the accepted/rejected result is ever logged.
      this.outbound = typeof rawOutbound === 'string' ? parseOutbound(rawOutbound) : undefined;
      if (!this.outbound || nativeProbe.getProbeMode() !== 'singbox') {
        this.outbound = undefined;
        this.phase = 'stopped';
        this.detail = 'Invalid proxy outbound or not singbox mode; no connection created';
        this.publish();
        return;
      }
    }
    try {
      hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=reading-command');
      const command = this.currentCommand();
      hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=command-validated action=%{public}s fresh=%{public}s',
        command.action, `${fresh(command.issuedAt)}`);
      this.sequence = command.sequence;
      if (command.action !== 'start' || !fresh(command.issuedAt)) {
        this.phase = 'stopped';
        this.detail = 'Late start rejected; no connection created';
        hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=late-start-rejected');
        this.publish();
        return;
      }
      this.connection = vpnExtension.createVpnConnection(this.context);
      hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=connection-object-created');
      this.timer = setInterval(() => this.tick(), 250);
      this.creating = true;
      this.publish();
      if (this.stopping) {
        this.creating = false;
        this.cleanup();
      } else {
        this.createTun();
      }
    } catch (error) {
      hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=bootstrap-failed code=%{public}d',
        (error as BusinessError).code);
      this.detail = 'Bootstrap rejected without TUN create: ' + errorText(error as Error);
      if (this.connection) {
        this.cleanup();
      } else {
        this.phase = 'stopped';
        this.publish();
      }
    }
  }

  private currentCommand(): ProbeCommand {
    const command = readCommand(this.context.filesDir);
    if (command.epoch !== this.epoch || command.sequence < this.sequence) {
      throw new Error('epoch/sequence mismatch');
    }
    return command;
  }

  private async createTun(): Promise<void> {
    const singBox = (this.endpoint !== undefined || this.outbound !== undefined) &&
      nativeProbe.getProbeMode() === 'singbox';
    // Never omit routes: an omitted route may create a default VPN route.
    const routes: vpnExtension.RouteInfo[] = [{
      interface: 'vpn-tun',
      destination: { address: { address: '192.0.2.1', family: 1 }, prefixLength: 32 },
      gateway: { address: '0.0.0.0', family: 1 },
      hasGateway: false,
      isDefaultRoute: false
    }];
    if (singBox) {
      // The system stack NATs connections to its own listener on the TUN
      // address; replies to 172.19.0.2 must route back into the TUN.
      routes.push({
        interface: 'vpn-tun',
        destination: { address: { address: '172.19.0.0', family: 1 }, prefixLength: 30 },
        gateway: { address: '0.0.0.0', family: 1 },
        hasGateway: false,
        isDefaultRoute: false
      });
    }
    if (this.outbound) {
      // Only the trace addresses (and, for coverage, the DoH server) enter the TUN in proxy mode.
      // An unprotected sing-box socket to a routed address loops back into the TUN and is visible.
      const routed: string[] = [PROXY_TRACE_ADDRESS, DIRECT_TRACE_ADDRESS, PERF_PROXY_ADDRESS, PERF_DIRECT_ADDRESS];
      if (this.coverage) {
        routed.push(COVERAGE_DOH_ADDRESS);
      }
      for (const address of routed) {
        routes.push({
          interface: 'vpn-tun',
          destination: { address: { address: address, family: 1 }, prefixLength: 32 },
          gateway: { address: '0.0.0.0', family: 1 },
          hasGateway: false,
          isDefaultRoute: false
        });
      }
    }
    if (this.endpoint && this.bindExperiment) {
      // Multicast DNS group: an unbound mDNS query must enter the TUN; a bound one must not.
      routes.push({
        interface: 'vpn-tun',
        destination: { address: { address: MDNS_GROUP, family: 1 }, prefixLength: 32 },
        gateway: { address: '0.0.0.0', family: 1 },
        hasGateway: false,
        isDefaultRoute: false
      });
    }
    if (this.endpoint) {
      // Captures this app's unprotected traffic to the test endpoint only.
      routes.push({
        interface: 'vpn-tun',
        destination: { address: { address: this.endpoint.address, family: 1 }, prefixLength: 32 },
        gateway: { address: '0.0.0.0', family: 1 },
        hasGateway: false,
        isDefaultRoute: false
      });
    }
    const addresses: vpnExtension.LinkAddress[] = [singBox ?
      { address: { address: '172.19.0.1', family: 1 }, prefixLength: 30 } :
      { address: { address: '192.0.2.2', family: 1 }, prefixLength: 32 }];
    const ipv6 = singBox && this.ipv6 !== 'off';
    const prefix6 = this.tunPrefix6();
    const length6 = this.variant === 'gua' ? 64 : 126;
    if (ipv6) {
      // The system stack answers from the next address of this prefix, as with the IPv4 /30.
      addresses.push({ address: { address: prefix6 + '1', family: 2 }, prefixLength: length6 });
      const routed6: string[][] = [[prefix6, `${length6}`]];
      if (this.ipv6 === 'route') {
        routed6.push([DIRECT_TRACE_ADDRESS6, '128']);
      } else {
        routed6.push(['::', '0']);
      }
      for (const entry of routed6) {
        routes.push({
          interface: 'vpn-tun',
          destination: { address: { address: entry[0], family: 2 }, prefixLength: Number(entry[1]) },
          // Not '::': netsys passes the gateway to the kernel, which rejects an unspecified IPv6 next hop
          // (EINVAL) while the route still shows in the reported link info. The platform's own IPv6 VPN
          // default route uses the link-local 'fe80::'.
          gateway: { address: 'fe80::', family: 2 },
          hasGateway: false,
          isDefaultRoute: entry[1] === '0' && this.variant !== 'nodefault'
        });
      }
    }
    const config: vpnExtension.VpnConfig = {
      // sing-box's system stack needs a prefix containing the next address after the TUN address.
      addresses: addresses,
      routes: routes,
      trustedApplications: [PROBE_BUNDLE],
      mtu: 1400,
      isIPv4Accepted: true,
      isIPv6Accepted: ipv6,
      isInternal: this.variant === 'internal',
      // Spike variant: per the official FAQ, isBlocking blocks connections that do not use the VPN.
      isBlocking: this.variant === 'blocking',
      // Only with sing-box: the address lies in the TUN /30, so queries reach the hijack rule.
      dnsAddresses: singBox && this.vpnDns !== 'off' ? [VPN_DNS_ADDRESS] : undefined
    };
    try {
      const connection = this.connection;
      if (!connection) {
        throw new Error('connection missing');
      }
      if (this.protectMode === 'process-early') {
        await this.protectProcess(connection);
      }
      this.fd = await connection.create(config);
      if (!Number.isInteger(this.fd) || this.fd < 0) {
        throw new Error('create returned invalid descriptor');
      }
      this.logNetworks(config);
      let refused = this.stopping;
      if (!this.socketMode) {
        // File-lease mode only; a socket-driven session is governed by its control channel.
        const command = this.currentCommand();
        this.sequence = command.sequence;
        refused = refused || command.action !== 'start' || !fresh(command.issuedAt);
      }
      if (refused) {
        this.stopping = true;
        this.detail = 'Create completed after cancellation/lease expiry';
      } else {
        const endpoint = this.endpoint;
        if (singBox) {
          await this.startBox(connection, endpoint);
          if (this.control && this.boxRunning) {
            // Combined mode: the control channel owns the session lifetime (180 s bound).
            await this.startControl();
          }
          return;
        }
        if (this.control && !endpoint) {
          await this.startControl();
          return;
        }
        this.tunId = endpoint ? nativeProbe.tunEchoStart(this.fd, this.epoch, endpoint.port) :
          nativeProbe.tunEchoStart(this.fd, this.epoch);
        this.tunStartedAt = Date.now();
        this.tun = nativeProbe.tunEchoSnapshot(this.tunId);
        parseTunEcho(this.tun);
        this.phase = 'created';
        this.detail = 'TUN echo ready (15 second bound); ' + this.inspectFd().detail;
        if (endpoint) {
          this.tcp = 'TCP probe pending';
          this.tcpTask = this.runTcpProbe(connection, endpoint);
        }
      }
    } catch (error) {
      this.stopping = true;
      this.detail = 'Create/lease failed: ' + errorText(error as Error);
    } finally {
      this.creating = false;
      if (this.stopping) {
        this.cleanup();
      } else {
        this.publish();
      }
    }
  }

  // Holds the VPN (no reader) and serves the control socket; bounded to 180 s.
  private async startControl(): Promise<void> {
    if (!this.controlServer) {
      const server = new NativeControlServer(this.epoch, this.controlHost());
      server.start(this.context.filesDir, CONTROL_SOCKET);
      this.controlServer = server;
    }
    this.tunStartedAt = Date.now();
    this.phase = 'created';
    this.detail = (this.boxRunning ? 'Control mode with sing-box' : 'Control mode: VPN held') +
      ', control socket listening (180 second bound); ' + this.inspectFd().detail;
    this.controlTimer = setTimeout(() => {
      this.controlTimer = -1;
      if (!this.stopping) {
        this.stopping = true;
        this.detail = 'Control mode 180 second bound reached';
        this.cleanup();
      }
    }, 180000);
  }

  private controlHost(): ControlHost {
    return {
      snapshot: (): string => {
        const value: ControlSnapshot = {
          phase: this.phase, socketMode: this.socketMode, op: this.startOp.slice(0, 8),
          ext: nativeProbe.processStats(), hasTun: this.fd >= 0,
          stopping: this.stopping, pid: process.pid, uptimeMs: Date.now() - this.tunStartedAt,
          detail: this.detail.slice(0, 100),
          server: this.controlServer ? this.controlServer.stats().slice(0, 400) : '',
          box: this.boxRunning ? nativeProbe.boxSnapshot().slice(0, 2000) : ''
        };
        return JSON.stringify(value);
      },
      requestStart: (args: StartArgs): StartOutcome => this.requestStart(args),
      requestStop: (): boolean => {
        if (this.stopping) {
          return false;
        }
        this.stopping = true;
        this.detail = 'Stop requested via control channel';
        if (this.idleTimer !== -1) {
          clearTimeout(this.idleTimer);
          this.idleTimer = -1;
        }
        this.cleanup();
        return true;
      }
    };
  }

  // Socket-driven start: open the control endpoint without a VPN and wait for a start command.
  private startIdle(rawIdleMs: Object | undefined): void {
    this.socketMode = true;
    this.control = true;
    this.epoch = util.generateRandomUUID(true).toLowerCase();
    let idleMs = DEFAULT_IDLE_MS;
    if (typeof rawIdleMs === 'string' && /^[0-9]{4,6}$/.test(rawIdleMs)) {
      idleMs = Math.min(300000, Math.max(1000, Number(rawIdleMs)));
    }
    this.phase = 'idle';
    this.detail = `Idle: waiting up to ${idleMs} ms for start over the control socket`;
    this.tunStartedAt = Date.now();
    const server = new NativeControlServer(this.epoch, this.controlHost());
    server.start(this.context.filesDir, CONTROL_SOCKET);
    this.controlServer = server;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = -1;
      this.idleExpired(idleMs);
    }, idleMs);
    hilog.error(0x0000, 'VpnIdle', 'idle pid=%{public}d idleMs=%{public}d', process.pid, idleMs);
    this.publish();
  }

  private requestStart(args: StartArgs): StartOutcome {
    if (!this.socketMode) {
      return { ok: false, state: this.phase, error: 'not in socket-start mode' };
    }
    if (this.startOp !== '') {
      // Idempotent: the same operation gets its session's state; any other is refused.
      return args.op === this.startOp ? { ok: true, state: this.phase } :
        { ok: false, state: this.phase, error: 'busy' };
    }
    if (this.stopping) {
      return { ok: false, state: this.phase, error: 'stopping' };
    }
    if (args.outbound !== undefined) {
      const outbound = parseOutbound(args.outbound);
      if (!outbound || nativeProbe.getProbeMode() !== 'singbox') {
        return { ok: false, state: this.phase, error: 'invalid outbound or not singbox mode' };
      }
      this.outbound = outbound;
    }
    this.ipv6 = args.ipv6 === 'route' || args.ipv6 === 'block' ? args.ipv6 : 'off';
    this.variant = args.variant ?? 'none';
    const fault = args.fault;
    this.protectFault = fault === 'reject' || fault === 'timeout' || fault === 'late' || fault === 'stall' ||
      fault === 'skip' ? fault : 'none';
    this.startOp = args.op;
    if (this.idleTimer !== -1) {
      clearTimeout(this.idleTimer);
      this.idleTimer = -1;
    }
    hilog.error(0x0000, 'VpnIdle', 'start op=%{public}s after %{public}d ms idle', args.op.slice(0, 8),
      Date.now() - this.tunStartedAt);
    try {
      this.connection = vpnExtension.createVpnConnection(this.context);
    } catch (error) {
      this.stopping = true;
      this.detail = 'createVpnConnection failed: ' + errorText(error as Error);
      this.cleanup();
      return { ok: false, state: this.phase, error: 'createVpnConnection failed' };
    }
    this.timer = setInterval(() => this.tick(), 250);
    this.creating = true;
    this.phase = 'creating';
    this.detail = 'Start received over the control socket';
    this.publish();
    this.createTun();
    return { ok: true, state: 'creating' };
  }

  private async idleExpired(idleMs: number): Promise<void> {
    if (this.startOp !== '' || this.stopping) {
      return;
    }
    this.stopping = true;
    this.phase = 'stopped';
    this.detail = `Idle timeout after ${idleMs} ms: no start received`;
    this.publish();
    hilog.error(0x0000, 'VpnIdle', 'idle timeout pid=%{public}d after %{public}d ms; requesting self stop',
      process.pid, idleMs);
    const server = this.controlServer;
    this.controlServer = undefined;
    await server?.close();
    try {
      await vpnExtension.stopVpnExtensionAbility({ bundleName: PROBE_BUNDLE, abilityName: PROBE_ABILITY });
      hilog.error(0x0000, 'VpnIdle', 'self stop resolved pid=%{public}d', process.pid);
    } catch (error) {
      hilog.error(0x0000, 'VpnIdle', 'self stop rejected pid=%{public}d code=%{public}d', process.pid,
        (error as BusinessError)?.code ?? -1);
    }
  }

  // sing-box owns a duplicate of the TUN; every outbound dial is protected
  // through this Extension's connection before connect. Bounded to 45 seconds.
  private dnsFailureRules(): string {
    if (this.vpnDns === 'servfail' || this.vpnDns === 'refused' || this.vpnDns === 'nxdomain') {
      return `,"rules":[{"domain_suffix":["nip.io"],"action":"predefined","rcode":"${this.vpnDns.toUpperCase()}"}]`;
    }
    if (this.vpnDns === 'fake') {
      // Different address than public DNS gives for these per-epoch names, to show whose answer wins.
      const answers = fakeDnsNames(this.epoch).map((name: string) =>
        `{"domain":["${name}"],"action":"predefined","rcode":"NOERROR","answer":["${name}. IN A ${FAKE_DNS_ADDRESS}"]}`);
      return `,"rules":[${answers.join(',')}]`;
    }
    if (this.vpnDns === 'drop') {
      return ',"rules":[{"domain_suffix":["nip.io"],"action":"reject","method":"drop"}]';
    }
    return '';
  }

  private async protectProcess(connection: vpnExtension.VpnConnection): Promise<void> {
    const started = Date.now();
    try {
      await connection.protectProcessNet();
      hilog.error(0x0000, 'SingBoxProtect', 'protectProcessNet (%{public}s) resolved in %{public}d ms',
        this.protectMode, Date.now() - started);
    } catch (error) {
      hilog.error(0x0000, 'SingBoxProtect', 'protectProcessNet rejected code=%{public}d',
        (error as BusinessError)?.code ?? -1);
      throw new Error('protectProcessNet failed; not starting sing-box');
    }
  }

  private async startBox(connection: vpnExtension.VpnConnection, endpoint: ProbeEndpoint | undefined): Promise<void> {
    // Endpoint values are validated literals and the outbound is one validated
    // JSON object tagged "proxy", so string assembly is safe here.
    const cover = this.coverage && this.outbound !== undefined && endpoint !== undefined;
    const base = endpoint ? `http://${endpoint.address}:${endpoint.port}` : '';
    const outbounds = '{"type":"direct","tag":"direct"}' + (this.outbound ? ',' + this.outbound : '') +
      (cover ? `,{"type":"urltest","tag":"auto","outbounds":["proxy","direct"],"url":"${base}/generate_204",` +
        '"interval":"1m","idle_timeout":"30m"}' : '');
    const rules: string[] = [];
    if (this.vpnDns !== 'off') {
      rules.push(`{"ip_cidr":["${VPN_DNS_ADDRESS}/32"],"port":[53],"action":"hijack-dns"}`);
    }
    // In coverage mode the endpoint is only reached by sing-box's own sockets; any inbound
    // connection to it through the TUN would be a looped (unprotected) socket and is rejected.
    if (endpoint && !cover) {
      rules.push(`{"ip_cidr":["${endpoint.address}/32"],"port":[${endpoint.port}],"network":["tcp"],` +
        `"action":"route","outbound":"direct"}`);
    }
    if (this.outbound) {
      rules.push(`{"ip_cidr":["${PROXY_TRACE_ADDRESS}/32"],"port":[80],"network":["tcp"],` +
        `"action":"route","outbound":"proxy"}`);
      rules.push(`{"ip_cidr":["${DIRECT_TRACE_ADDRESS}/32"],"port":[80],"network":["tcp"],` +
        `"action":"route","outbound":"direct"}`);
      rules.push(`{"ip_cidr":["${PERF_PROXY_ADDRESS}/32"],"port":[80],"network":["tcp"],` +
        `"action":"route","outbound":"proxy"}`);
      rules.push(`{"ip_cidr":["${PERF_DIRECT_ADDRESS}/32"],"port":[80],"network":["tcp"],` +
        `"action":"route","outbound":"direct"}`);
      // App UDP: DNS queries to the same addresses, one per outbound.
      rules.push(`{"ip_cidr":["${PROXY_TRACE_ADDRESS}/32"],"port":[53],"network":["udp"],` +
        `"action":"route","outbound":"proxy"}`);
      rules.push(`{"ip_cidr":["${DIRECT_TRACE_ADDRESS}/32"],"port":[53],"network":["udp"],` +
        `"action":"route","outbound":"direct"}`);
    }
    if (cover) {
      // Referencing the rule-set makes sing-box download it at start; a failed first download aborts start.
      rules.push('{"rule_set":["rs-test"],"action":"reject"}');
    }
    if (this.ipv6 === 'route') {
      rules.push(`{"ip_cidr":["${DIRECT_TRACE_ADDRESS6}/128"],"port":[80],"network":["tcp"],` +
        `"action":"route","outbound":"direct"}`);
    }
    rules.push('{"ip_cidr":["0.0.0.0/0","::/0"],"action":"reject"}');
    // With an injected proxy, node hostnames resolve through a UDP bootstrap DNS server;
    // its socket is dialed like any outbound and therefore protected before connect.
    const dns = !this.outbound ? '' : cover ?
      `"dns":{"servers":[{"type":"udp","tag":"bootstrap","server":"223.5.5.5"},` +
        `{"type":"https","tag":"doh","server":"${COVERAGE_DOH_ADDRESS}"}],"final":"doh"},` :
      '"dns":{"servers":[{"type":"udp","tag":"bootstrap","server":"223.5.5.5"}]' + this.dnsFailureRules() + '},';
    const resolver = !this.outbound ? '' : `"default_domain_resolver":"${cover ? 'doh' : 'bootstrap'}",` +
      (cover ? `"rule_set":[{"type":"remote","tag":"rs-test","format":"source","url":"${base}/rs.json",` +
        '"download_detour":"direct"}],' : '');
    const boxConfig = `{"log":{"level":"debug","timestamp":false},${dns}` +
      `"inbounds":[{"type":"tun","tag":"tun-in","address":["172.19.0.1/30"` +
      (this.ipv6 !== 'off' ? `,"${this.tunPrefix6()}1/${this.variant === 'gua' ? 64 : 126}"` : '') +
      `],"mtu":1400,"stack":"system",` +
      `"dns_mode":"disabled"}],"outbounds":[${outbounds}],` +
      `"route":{"auto_detect_interface":true,${resolver}"rules":[${rules.join(',')}]}}`;
    const onProtect = (requestId: number, fd: number): void => {
      hilog.error(0x0000, 'SingBoxProtect', 'request=%{public}d fd=%{public}d fault=%{public}s mode=%{public}s',
        requestId, fd, this.protectFault, this.protectMode);
      if (this.protectMode !== 'socket') {
        // Process modes: rely on protectProcessNet(); no per-socket protect call.
        nativeProbe.boxProtectSettled(requestId, 0);
        return;
      }
      if (this.protectFault === 'reject') {
        // Report failure without calling protect; the dial must not proceed.
        const consumed = nativeProbe.boxProtectSettled(requestId, -99);
        hilog.error(0x0000, 'SingBoxProtect', 'request=%{public}d injected reject consumed=%{public}s', requestId,
          `${consumed}`);
        return;
      }
      if (this.protectFault === 'timeout') {
        // Never settle; the Native 5-second bound must fail the dial.
        hilog.error(0x0000, 'SingBoxProtect', 'request=%{public}d injected no settlement', requestId);
        return;
      }
      if (this.protectFault === 'late') {
        // Settle success only after the Native bound; the late result must be ignored.
        setTimeout(() => {
          const consumed = nativeProbe.boxProtectSettled(requestId, 0);
          hilog.error(0x0000, 'SingBoxProtect', 'request=%{public}d injected late resolve consumed=%{public}s',
            requestId, `${consumed}`);
        }, 7000);
        return;
      }
      if (this.protectFault === 'skip') {
        // Negative control: report success without protecting; the dial must loop into the TUN.
        nativeProbe.boxProtectSettled(requestId, 0);
        return;
      }
      if (this.protectFault === 'stall') {
        // Block this ArkTS thread past the Native 5-second bound, then protect: the dial has
        // already failed, and the late call must reach only the bridge-owned duplicate.
        const until = Date.now() + 6000;
        while (Date.now() < until) {
          // Busy wait: models an ArkTS thread stalled by other work.
        }
        hilog.error(0x0000, 'SingBoxProtect', 'request=%{public}d stalled 6000 ms; protecting fd=%{public}d late',
          requestId, fd);
      }
      connection.protect(fd).then(() => {
        const consumed = nativeProbe.boxProtectSettled(requestId, 0);
        hilog.error(0x0000, 'SingBoxProtect', 'request=%{public}d resolved consumed=%{public}s', requestId, `${consumed}`);
      }).catch((error: BusinessError) => {
        const code = typeof error?.code === 'number' && error.code !== 0 ? error.code : -1;
        nativeProbe.boxProtectSettled(requestId, code);
        hilog.error(0x0000, 'SingBoxProtect', 'request=%{public}d rejected code=%{public}d', requestId, code);
      });
    };
    if (this.protectMode === 'process') {
      await this.protectProcess(connection);
    }
    this.boxAttempted = true;
    const raw = await nativeProbe.boxStart(this.fd, boxConfig, this.context.filesDir, onProtect);
    hilog.error(0x0000, 'SingBoxProtect', 'start %{public}s', raw);
    this.tcp = ('box start ' + raw + ' | ' + nativeProbe.boxSnapshot()).slice(0, 600);
    if (!raw.includes('"started":true')) {
      throw new Error('sing-box start failed');
    }
    this.boxRunning = true;
    hilog.error(0x0000, 'VpnCycle', 'running pid=%{public}d stats=%{public}s', process.pid, nativeProbe.processStats());
    this.phase = 'created';
    this.detail = 'sing-box running (45 second bound); ' + this.inspectFd().detail;
    this.tunStartedAt = Date.now();
    if (this.control) {
      return; // The control mode's own 180 s bound applies instead.
    }
    this.boxTimer = setTimeout(() => {
      this.boxTimer = -1;
      if (!this.stopping) {
        this.stopping = true;
        this.detail = 'sing-box 45 second bound reached';
        this.cleanup();
      }
    }, 45000);
  }

  // Binding experiment (2026-10-13), after B/BI: TCP bound to the interface's address (BA) and to a
  // missing interface (BN); unprotected UDP DNS to the endpoint, unbound (control) and bound by device,
  // index and address (UN/UD/UI/UA); multicast DNS to 224.0.0.251:5353, unbound (control) and bound
  // (MN/MD). UDP is judged from the TUN watch's UDP source ports and from replies.
  private async runBindExperiment(endpoint: ProbeEndpoint, prepare: (label: string, address: string) => number,
    run: (label: string, id: number) => Promise<string>, record: (label: string, raw: string) => void,
    parts: string[]): Promise<void> {
    const tcpAttempts: BindAttempt[] = [{ label: 'BA', method: 'address' }, { label: 'BN', method: 'device' }];
    for (const attempt of tcpAttempts) {
      const name = attempt.label === 'BN' ? MISSING_INTERFACE : BIND_INTERFACE;
      const bound = prepare(attempt.label, endpoint.address);
      const bind = nativeProbe.tcpProbeBind(bound, name, attempt.method);
      record(attempt.label + '-bind', `${name} ${attempt.method} ${bind}`);
      nativeProbe.tcpProbeSettle(bound, bind === 'ok' ? 'unprotected' : 'rejected');
      parts.push(`${attempt.label} bind=${bind}; ` + await run(attempt.label, bound));
    }
    const udpAttempts: BindAttempt[] = [{ label: 'UN', method: 'none' }, { label: 'UD', method: 'device' },
      { label: 'UI', method: 'index' }, { label: 'UA', method: 'address' }, { label: 'MN', method: 'none' },
      { label: 'MD', method: 'device' }];
    for (const attempt of udpAttempts) {
      const multicast = attempt.label.startsWith('M');
      const raw = await nativeProbe.udpBoundQuery(multicast ? MDNS_GROUP : endpoint.address, multicast ? 5353 : 53,
        multicast ? 'pp-probe.local' : 'example.com', BIND_INTERFACE, attempt.method);
      record(attempt.label, raw);
      parts.push(`${attempt.label} ${raw.slice(0, 120)}`);
    }
  }

  // One bounded round in this process: an unprotected control that the VPN
  // route should capture, an invalid-descriptor protect that must never
  // release a socket, then per-socket protect before connect. A Promise
  // result is only recorded; egress is judged from the endpoint and TUN watch.
  private async runTcpProbe(connection: vpnExtension.VpnConnection, endpoint: ProbeEndpoint): Promise<void> {
    const parts: string[] = [];
    const record = (label: string, raw: string): void => {
      hilog.error(0x0000, 'TcpProbe', 'epoch=%{public}s %{public}s %{public}s', this.epoch, label, raw);
    };
    const run = async (label: string, id: number): Promise<string> => {
      const raw = await nativeProbe.tcpProbeRun(id);
      record(label, raw);
      const value = parseTcpProbeResult(raw);
      return `${label} ${value.outcome} port=${value.localPort} connect=${value.connectCalls} ` +
        `conn=${value.connected ? 1 : 0} echo=${value.echoed ? 1 : 0} closed=${value.closed ? 1 : 0}` +
        (value.error ? ` err=${value.error.slice(0, 40)}` : '');
    };
    // A fresh marker per attempt correlates endpoint records even if NAT rewrites ports.
    const prepare = (label: string, address: string): number => {
      const marker = util.generateRandomUUID(true).toLowerCase();
      record(label + '-marker', marker);
      return nativeProbe.tcpProbePrepare(address, endpoint.port, marker);
    };
    const protect = async (fd: number): Promise<string> => {
      try {
        await connection.protect(fd);
        return 'resolved';
      } catch (error) {
        return `code=${(error as BusinessError).code}`;
      }
    };
    try {
      // B/BI (experiment 2026-10-13): unprotected sockets bound to the Wi-Fi interface by name
      // (SO_BINDTODEVICE) and by index (SO_BINDTOIFINDEX). A connect proves the binding escapes the VPN
      // route; a SYN in the TUN watch proves it does not; a bind error means apps may not bind.
      const attempts: BindAttempt[] = [{ label: 'B', method: 'device' }, { label: 'BI', method: 'index' }];
      for (const attempt of attempts) {
        const bound = prepare(attempt.label, endpoint.address);
        const bind = nativeProbe.tcpProbeBind(bound, BIND_INTERFACE, attempt.method);
        record(attempt.label + '-bind', `${BIND_INTERFACE} ${attempt.method} ${bind}`);
        nativeProbe.tcpProbeSettle(bound, bind === 'ok' ? 'unprotected' : 'rejected');
        parts.push(`${attempt.label} bind=${bind}; ` + await run(attempt.label, bound));
      }
      if (this.bindExperiment) {
        await this.runBindExperiment(endpoint, prepare, run, record, parts);
      }
      // X: unprotected control to the VPN-only reserved address (no LAN route competes).
      // The binding experiment skips X, N and T to fit its attempts into the 15 s TUN window.
      if (!this.bindExperiment) {
        const reserved = prepare('X', RESERVED_ADDRESS);
        nativeProbe.tcpProbeSettle(reserved, 'unprotected');
        parts.push(await run('X', reserved));
      }
      // U: unprotected control to the endpoint on its /32 VPN route.
      const control = prepare('U', endpoint.address);
      nativeProbe.tcpProbeSettle(control, 'unprotected');
      parts.push(await run('U', control));
      // N: invalid descriptors; the prepared socket is closed without connect regardless.
      if (!this.bindExperiment) {
        const negative = prepare('N', endpoint.address);
        const unused = nativeProbe.tcpProbeUnusedFd();
        const invalid = await protect(-1);
        const closedNumber = unused >= 0 ? await protect(unused) : 'NOT RUN';
        record('N-protect', `fd=-1 ${invalid}; fd=${unused} ${closedNumber}`);
        nativeProbe.tcpProbeSettle(negative, 'rejected');
        const unexpected = invalid === 'resolved' || closedNumber === 'resolved' ? ' UNEXPECTED-RESOLVE' : '';
        parts.push(`N p(-1)=${invalid} p(${unused})=${closedNumber}${unexpected}; ` + await run('N', negative));
        // T: a valid descriptor that is not a socket (this Extension's TUN fd); only the result is recorded.
        const notSocket = await protect(this.fd);
        record('T-protect', `fd=tun ${notSocket}`);
        parts.push(`T p(tun)=${notSocket}`);
      }
      if (this.stopping) {
        throw new Error('stopped before protected attempt');
      }
      // P: protect the prepared socket, then connect only on resolution.
      const target = prepare('P', endpoint.address);
      const started = Date.now();
      const outcome = await protect(nativeProbe.tcpProbeDescriptor(target));
      const protectMs = Date.now() - started;
      nativeProbe.tcpProbeSettle(target, outcome === 'resolved' && !this.stopping ? 'protected' : 'rejected');
      parts.push(`P protect=${outcome} ${protectMs}ms; ` + await run('P', target));
    } catch (error) {
      parts.push('TCP probe error: ' + errorText(error as Error).slice(0, 80));
    }
    // Leave time for the UI-process controls before sampling the TUN watch
    // (the reader's own deadline is 15 seconds after start).
    while (!this.stopping && Date.now() - this.tunStartedAt < 11000) {
      await new Promise<void>((resolve: () => void) => { setTimeout(resolve, 250); });
    }
    try {
      if (this.tunId > 0) {
        const raw = nativeProbe.tunEchoWatch(this.tunId);
        record('W', raw);
        const watch = parseTunWatch(raw);
        parts.push(`W pk=${watch.packets} syn=${watch.syn} ports=${watch.sourcePorts.join(',')} udp=${watch.udp} ` +
          `udpPorts=${watch.udpSourcePorts.join(',')}`);
      }
    } catch (error) {
      parts.push('TUN watch error: ' + errorText(error as Error).slice(0, 60));
    }
    this.tcp = parts.join(' | ').slice(0, 600);
    this.publish();
  }

  // D: the platform's own answer to protect() on a destroyed connection, as a dial racing a stop
  // would see. The socket is settled rejected either way, so it never connects.
  private async probeProtectAfterDestroy(connection: vpnExtension.VpnConnection,
    endpoint: ProbeEndpoint): Promise<void> {
    let outcome = 'NOT RUN';
    try {
      const id = nativeProbe.tcpProbePrepare(endpoint.address, endpoint.port,
        util.generateRandomUUID(true).toLowerCase());
      try {
        await connection.protect(nativeProbe.tcpProbeDescriptor(id));
        outcome = 'resolved';
      } catch (error) {
        outcome = `code=${(error as BusinessError).code}`;
      }
      nativeProbe.tcpProbeSettle(id, 'rejected');
      const run = parseTcpProbeResult(await nativeProbe.tcpProbeRun(id));
      outcome += ` connect=${run.connectCalls} closed=${run.closed ? 1 : 0}`;
    } catch (error) {
      outcome = 'error ' + errorText(error as Error).slice(0, 60);
    }
    hilog.error(0x0000, 'TcpProbe', 'epoch=%{public}s D-protect-after-destroy %{public}s', this.epoch, outcome);
    this.tcp = (this.tcp + ' | D p(after destroy)=' + outcome).slice(0, 700);
  }

  private tick(): void {
    if (this.stopping) {
      return;
    }
    try {
      let stop = '';
      if (!this.socketMode) {
        const command = this.currentCommand();
        this.sequence = command.sequence;
        // Control mode ignores the UI lease: a backgrounded UI must not stop the VPN.
        if (command.action !== 'start' || (!this.control && !fresh(command.issuedAt))) {
          stop = command.action === 'stop' ? 'Stop command observed' : 'UI lease expired';
        }
      }
      if (stop !== '') {
        this.stopping = true;
        this.detail = stop;
        this.cleanup();
      } else {
        if (this.controlServer) {
          // Published through the file snapshot so it can be read without a new connection.
          this.tcp = ('ctl ' + this.controlServer.stats()).slice(0, 600);
        }
        if (this.boxRunning) {
          const box = nativeProbe.boxSnapshot();
          this.tcp = ('box ' + box).slice(0, 600);
          if (!box.includes('"state":"running"')) {
            throw new Error('sing-box not running');
          }
        }
        if (this.tunId > 0) {
          this.tun = nativeProbe.tunEchoSnapshot(this.tunId);
          const engine = parseTunEcho(this.tun);
          if (engine.state !== 'running' || engine.error !== '') {
            throw new Error('TUN reader ended: ' + engine.error);
          }
        }
        this.publish();
      }
    } catch (error) {
      this.stopping = true;
      this.detail = 'Command/reader unavailable: ' + errorText(error as Error);
      this.cleanup();
    }
  }

  private tunPrefix6(): string {
    return this.variant === 'gua' ? '2001:db8:9876::' : TUN_PREFIX6;
  }

  // Diagnostic: what was submitted versus what the system reports for each network after create().
  private logNetworks(config: vpnExtension.VpnConfig): void {
    const describe = (address: string, prefix: number): string => `${address}/${prefix}`;
    hilog.error(0x0000, 'VpnNet', 'submitted variant=%{public}s ipv6Accepted=%{public}s blocking=%{public}s ' +
      'internal=%{public}s addresses=%{public}s routes=%{public}s', this.variant, `${config.isIPv6Accepted === true}`,
      `${config.isBlocking === true}`, `${config.isInternal === true}`,
      config.addresses.map((a: vpnExtension.LinkAddress) => describe(a.address.address, a.prefixLength)).join(','),
      (config.routes ?? []).map((r: vpnExtension.RouteInfo) =>
        describe(r.destination.address.address, r.destination.prefixLength)).join(','));
    try {
      for (const net of netConnection.getAllNetsSync()) {
        const properties = netConnection.getConnectionPropertiesSync(net);
        hilog.error(0x0000, 'VpnNet', 'net=%{public}d if=%{public}s addresses=%{public}s routes=%{public}s',
          net.netId, properties.interfaceName,
          properties.linkAddresses.map((a: netConnection.LinkAddress) => describe(a.address.address, a.prefixLength))
            .join(','),
          properties.routes.map((r: netConnection.RouteInfo) =>
            describe(r.destination.address.address, r.destination.prefixLength)).join(',').slice(0, 600));
      }
    } catch (error) {
      hilog.error(0x0000, 'VpnNet', 'network properties unavailable code=%{public}d', (error as BusinessError)?.code ?? -1);
    }
  }

  private inspectFd(): DescriptorObservation {
    if (this.fd < 0) {
      return { closed: false, detail: 'no descriptor returned' };
    }
    try {
      // Observe only in the owning Extension process; never dup or close the fd here.
      return parseDescriptorObservation(nativeProbe.inspectVpnFd(this.fd));
    } catch (error) {
      return { closed: false, detail: ('fd observation UNKNOWN: ' + errorText(error as Error)).slice(0, 120) };
    }
  }

  private async cleanup(): Promise<void> {
    if (this.cleanupStarted) {
      return;
    }
    this.stopping = true;
    this.phase = 'stopping';
    this.publish();
    if (this.creating) {
      return;
    }
    this.cleanupStarted = true;
    if (this.timer !== -1) {
      clearInterval(this.timer);
      this.timer = -1;
    }
    try {
      if (this.controlTimer !== -1) {
        clearTimeout(this.controlTimer);
        this.controlTimer = -1;
      }
      if (this.boxTimer !== -1) {
        clearTimeout(this.boxTimer);
        this.boxTimer = -1;
      }
      if (this.boxAttempted) {
        const closed = await nativeProbe.boxStop();
        hilog.error(0x0000, 'SingBoxProtect', 'stop %{public}s snapshot %{public}s', closed, nativeProbe.boxSnapshot());
        this.tcp = ('box stop ' + closed + ' | ' + nativeProbe.boxSnapshot()).slice(0, 600);
        if (!closed.includes('"closed":true')) {
          throw new Error('sing-box close failed');
        }
        this.boxRunning = false;
        this.boxAttempted = false;
      }
      if (this.tcpTask) {
        // Each Native TCP run has its own 3-second bound; finish before stopping the reader.
        await this.tcpTask;
        this.tcpTask = undefined;
      }
      if (this.tunId > 0) {
        this.tun = await nativeProbe.tunEchoStop(this.tunId);
        const engine = parseTunEcho(this.tun);
        if (engine.activeWorkers !== 0 || !engine.duplicateClosed || !engine.wakeClosed) {
          throw new Error('Native reader release unconfirmed');
        }
      }
      // This observation follows Native join/close, before platform destroy.
      const before = this.inspectFd();
      const destroyed = this.connection;
      if (this.connection) {
        await this.connection.destroy();
      }
      if (destroyed && this.endpoint && nativeProbe.getProbeMode() !== 'singbox') {
        await this.probeProtectAfterDestroy(destroyed, this.endpoint);
      }
      // A successful Promise is recorded separately from actual fd/system observations.
      const after = this.inspectFd();
      this.detail = `destroy resolved; before ${before.detail}; after ${after.detail}`.slice(0, 400);
      if (this.fd < 0 || after.closed) {
        this.fd = -1;
        this.connection = undefined;
        this.phase = 'stopped';
      } else {
        // A still-open/reused fd or unknown fcntl error cannot prove resource release.
        this.phase = 'cleanup-unconfirmed';
      }
      hilog.error(0x0000, 'VpnCycle', 'cleaned pid=%{public}d phase=%{public}s stats=%{public}s', process.pid,
        this.phase, nativeProbe.processStats());
    } catch (error) {
      this.phase = 'failed';
      this.detail = 'stop/destroy failed; resource state UNKNOWN: ' + errorText(error as Error);
    }
    this.publish();
  }

  private publish(): void {
    this.controlServer?.notifyState(this.phase);
    const value: ProbeSnapshot = {
      version: 1, epoch: this.epoch, sequence: this.sequence, observedAt: Date.now(),
      phase: this.phase, pid: process.pid, hasTun: this.fd >= 0, detail: this.detail, tun: this.tun,
      tcp: this.tcp
    };
    try {
      writeSnapshot(this.context.filesDir, value);
      if (!this.snapshotLogged) {
        this.snapshotLogged = true;
        hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=first-snapshot-written phase=%{public}s', this.phase);
      }
    } catch (error) {
      hilog.error(0x0000, 'VpnProbe', 'Snapshot failed: %{public}s', errorText(error as Error));
      // Fail closed if observations cannot be delivered; do not renew an unobservable TUN.
      if (!this.stopping && this.connection) {
        this.stopping = true;
        this.cleanup();
      }
    }
  }

  onDestroy(): void {
    hilog.error(0x0000, 'VpnEnv', 'extension onDestroy pid=%{public}d', process.pid);
    if (this.idleTimer !== -1) {
      clearTimeout(this.idleTimer);
      this.idleTimer = -1;
    }
    this.stopping = true;
    this.detail = 'Extension onDestroy';
    this.cleanup();
    // The control socket stays up after cleanup so clients can observe the
    // terminal state; it is released only with the Extension.
    const server = this.controlServer;
    this.controlServer = undefined;
    server?.close();
  }
}
