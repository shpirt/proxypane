import { Want } from '@kit.AbilityKit';
import { VpnExtensionAbility, vpnExtension } from '@kit.NetworkKit';
import { process, util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { parseTunEcho } from './TunEchoProbe';
import {
  PROXY_TRACE_ADDRESS, DIRECT_TRACE_ADDRESS, COVERAGE_DOH_ADDRESS, ProbeEndpoint, RESERVED_ADDRESS, parseEndpoint, parseOutbound,
  parseTcpProbeResult, parseTunWatch
} from './TcpProbe';
import nativeProbe from 'libnativeprobe.so';
import { ControlHost, ControlServer } from './ControlServer';
import { NativeControlServer } from './NativeControlServer';
import { CONTROL_SOCKET } from './ControlProtocol';
import {
  ProbeCommand, ProbeSnapshot, PROBE_BUNDLE, errorText, fresh, readCommand, validEpoch, writeSnapshot
} from './ProbeChannel';
import { FAKE_DNS_ADDRESS, fakeDnsNames } from './TcpProbe';

// Second address of the sing-box TUN /30; used as the VPN DNS server in the VPN DNS experiment.
const VPN_DNS_ADDRESS: string = '172.19.0.2';

interface ControlSnapshot {
  phase: string;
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
  private tcp: string = '';
  private tcpTask: Promise<void> | undefined = undefined;
  private tunStartedAt: number = 0;
  private boxRunning: boolean = false;
  private outbound: string | undefined = undefined;
  // Test-only protect fault injection for sing-box dials: none | reject | timeout | late.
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
  private skipPeerCheck: boolean = false;
  // '1' uses the Native AF_UNIX server; 'arkts'/'nopeer' keep the ArkTS LocalSocketServer for the close-defect study.
  private nativeControl: boolean = true;
  private controlServer: ControlServer | NativeControlServer | undefined = undefined;
  private controlTimer: number = -1;
  private boxTimer: number = -1;

  onCreate(want: Want): void {
    hilog.error(0x0000, 'VpnProbe', 'diagnostic stage=onCreate entered');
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
    if (typeof epoch !== 'string' || !validEpoch(epoch)) {
      hilog.error(0x0000, 'VpnProbe', 'Rejected missing/invalid bootstrap epoch');
      // Some first-authorization launches omit the supplied parameter. Read
      // the private command only to correlate a no-create receipt, never to
      // authorize TUN creation without the Want bootstrap identity.
      try {
        const command = readCommand(this.context.filesDir);
        if (command.action === 'start' && !fresh(command.issuedAt)) {
          throw new Error('No fresh start command for bootstrap rejection');
        }
        this.epoch = command.epoch;
        this.sequence = command.sequence;
        this.phase = 'stopped';
        this.detail = 'Bootstrap missing/invalid; no connection created. Stop this Extension, then explicitly request again.';
        this.publish();
      } catch (error) {
        hilog.error(0x0000, 'VpnProbe', 'Bootstrap rejection receipt unavailable: %{public}s',
          errorText(error as Error));
      }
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
    const controlMode = want.parameters?.probeControl;
    this.control = controlMode === '1' || controlMode === 'arkts' || controlMode === 'nopeer';
    this.nativeControl = controlMode === '1';
    this.skipPeerCheck = controlMode === 'nopeer';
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
      const routed: string[] = [PROXY_TRACE_ADDRESS, DIRECT_TRACE_ADDRESS];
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
    const config: vpnExtension.VpnConfig = {
      // sing-box's system stack needs a prefix containing the next address after the TUN address.
      addresses: [singBox ? { address: { address: '172.19.0.1', family: 1 }, prefixLength: 30 } :
        { address: { address: '192.0.2.2', family: 1 }, prefixLength: 32 }],
      routes: routes,
      trustedApplications: [PROBE_BUNDLE],
      mtu: 1400,
      isIPv4Accepted: true,
      isIPv6Accepted: false,
      isBlocking: false,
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
      const command = this.currentCommand();
      this.sequence = command.sequence;
      if (this.stopping || command.action !== 'start' || !fresh(command.issuedAt)) {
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
    const host: ControlHost = {
      snapshot: (): string => {
        const value: ControlSnapshot = {
          phase: this.phase, hasTun: this.fd >= 0, stopping: this.stopping, pid: process.pid,
          uptimeMs: Date.now() - this.tunStartedAt, detail: this.detail.slice(0, 100),
          server: this.controlServer ? this.controlServer.stats().slice(0, 400) : '',
          box: this.boxRunning ? nativeProbe.boxSnapshot().slice(0, 340) : ''
        };
        return JSON.stringify(value);
      },
      requestStop: (): boolean => {
        if (this.stopping) {
          return false;
        }
        this.stopping = true;
        this.detail = 'Stop requested via control channel';
        this.cleanup();
        return true;
      }
    };
    const server = this.nativeControl ? new NativeControlServer(this.epoch, host) :
      new ControlServer(this.epoch, host, this.skipPeerCheck);
    this.tunStartedAt = Date.now();
    await server.start(this.context.filesDir, CONTROL_SOCKET);
    this.controlServer = server;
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
    rules.push('{"ip_cidr":["0.0.0.0/0"],"action":"reject"}');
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
      `"inbounds":[{"type":"tun","tag":"tun-in","address":["172.19.0.1/30"],"mtu":1400,"stack":"system",` +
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
      // X: unprotected control to the VPN-only reserved address (no LAN route competes).
      const reserved = prepare('X', RESERVED_ADDRESS);
      nativeProbe.tcpProbeSettle(reserved, 'unprotected');
      parts.push(await run('X', reserved));
      // U: unprotected control to the endpoint on its /32 VPN route.
      const control = prepare('U', endpoint.address);
      nativeProbe.tcpProbeSettle(control, 'unprotected');
      parts.push(await run('U', control));
      // N: invalid descriptors; the prepared socket is closed without connect regardless.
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
        parts.push(`W pk=${watch.packets} syn=${watch.syn} ports=${watch.sourcePorts.join(',')}`);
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
      const command = this.currentCommand();
      this.sequence = command.sequence;
      // Control mode ignores the UI lease: a backgrounded UI must not stop the VPN.
      if (command.action !== 'start' || (!this.control && !fresh(command.issuedAt))) {
        this.stopping = true;
        this.detail = command.action === 'stop' ? 'Stop command observed' : 'UI lease expired';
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
      if (this.boxRunning) {
        const closed = await nativeProbe.boxStop();
        this.boxRunning = false;
        hilog.error(0x0000, 'SingBoxProtect', 'stop %{public}s snapshot %{public}s', closed, nativeProbe.boxSnapshot());
        this.tcp = ('box stop ' + closed + ' | ' + nativeProbe.boxSnapshot()).slice(0, 600);
        if (!closed.includes('"closed":true')) {
          throw new Error('sing-box close failed');
        }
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
    if (this.controlServer instanceof NativeControlServer) {
      this.controlServer.notifyState(this.phase);
    }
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
