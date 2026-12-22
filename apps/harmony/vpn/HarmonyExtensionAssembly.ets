import { statistics, VpnExtensionContext, vpnExtension } from '@kit.NetworkKit';
import { process } from '@kit.ArkTS';
import { vpnLog } from './HarmonyLog';
import {
  ConnectionCounts, parseConnectionCountsJson, ConnectionArgs, ConnectionPage, parseConnectionPageJson, CONTROL_SOCKET, GroupsPage, LogMode, LogPage, ModeState, parseGroupsPageJson, parseLogPageJson, parseModeStateJson,
  parseProbePageJson, ProbeArgs, ProbePage, ProcessEventKind, TunnelPlan, TunnelResource
} from '@proxypane/contract';
import { ExtensionExit, ExtensionSession } from './ExtensionSession';
import {
  ControlEndpoint, ExtensionHost, LogSource, RuntimeModeControl, RuntimeNodeControl, SessionFactory,
  TrafficCounters, TrafficSampler
} from './ExtensionHost';
import { HarmonyExtensionExit } from './HarmonyExtensionExit';
import { HarmonyNetworkMonitor } from './HarmonyNetworkMonitor';
import { HarmonyScreenMonitor } from './HarmonyScreenMonitor';
import { HarmonyTunnel } from './HarmonyTunnel';
import { toVpnConfig } from './HarmonyVpnConfig';
import { NativeSessionBinding } from './NativeCoreResource';
import { CoreDirectories, ProfilePreparation, ProfileSource } from './ProfilePreparation';
import { ResourceSessionDriver } from './ResourceSessionDriver';

// ADR 0007 item 1; the session's own start/stop bounds are ExtensionSession's defaults.
const IDLE_MS = 10000;
const FLUSH_MS = 1500;

/** The control functions of libproxypane.so (native/bridge/control); injected by the entry module,
 * which owns the native library, so this module never imports it. */
export interface NativeControlBinding {
  controlServerStart(path: string, ownUid: number,
    onEvent: (kind: string, client: number, peerPid: number, peerUid: number, data: string) => void): boolean;
  controlServerSend(client: number, frame: string): boolean;
  controlServerClose(client: number, reason: string): boolean;
  controlServerStop(): Promise<string>;
}

export interface NativeLogBinding {
  sessionLogs(afterSeq: number, limit: number): string;
}

export interface NativeNodeBinding {
  sessionGroups(offset: number, limit: number): Promise<string>;
  sessionSelectNode(groupId: string, nodeId: string): Promise<void>;
  sessionProbe(requestJson: string): Promise<string>;
  sessionConnections(requestJson: string): Promise<string>;
}

export interface NativeModeBinding {
  sessionGetMode(): Promise<string>;
  sessionSetMode(mode: string): Promise<void>;
  sessionResetNetwork(): Promise<void>;
  sessionSetLocalDns(serversJson: string): Promise<void>;
  sessionPause(): Promise<void>;
  sessionWake(): Promise<void>;
}

/** The profile store's Extension entry: one immutable revision and its core working directory. */
export interface ProfileAccess extends ProfileSource, CoreDirectories {}

export interface AssemblyInput {
  epoch: string;
  record: (kind: ProcessEventKind) => void;
  isCurrent: () => boolean;
  tunnelState: () => string;
  context: VpnExtensionContext;
  bundleName: string;
  abilityName: string;
  /** Build revision shared with the UI (hello). */
  revision: string;
  control: NativeControlBinding;
  session: NativeSessionBinding;
  logs: NativeLogBinding;
  nodes?: NativeNodeBinding;
  mode?: NativeModeBinding;
  profiles: ProfileAccess;
}

class HarmonyTrafficSampler implements TrafficSampler {
  async sample(): Promise<TrafficCounters | undefined> {
    try {
      const rx = await statistics.getIfaceRxBytes('vpn-tun');
      const tx = await statistics.getIfaceTxBytes('vpn-tun');
      if (!Number.isFinite(rx) || !Number.isFinite(tx) || rx < 0 || tx < 0) {
        return undefined;
      }
      return {
        rxBytes: String(Math.floor(rx)),
        txBytes: String(Math.floor(tx))
      };
    } catch (_error) {
      return undefined;
    }
  }
}

class NativeLogSource implements LogSource {
  private readonly binding: NativeLogBinding;

  constructor(binding: NativeLogBinding) {
    this.binding = binding;
  }

  pull(afterSeq: number, limit: number): LogPage {
    return parseLogPageJson(this.binding.sessionLogs(afterSeq, limit));
  }
}

class NativeRuntimeNodeControl implements RuntimeNodeControl {
  private readonly binding: NativeNodeBinding;

  constructor(binding: NativeNodeBinding) {
    this.binding = binding;
  }

  async listGroups(offset: number, limit: number): Promise<GroupsPage> {
    return parseGroupsPageJson(await this.binding.sessionGroups(offset, limit));
  }

  selectNode(groupId: string, nodeId: string): Promise<void> {
    return this.binding.sessionSelectNode(groupId, nodeId);
  }

  async connectionCounts(): Promise<ConnectionCounts> {
    return parseConnectionCountsJson(await this.binding.sessionConnections('{"action":"counts"}'));
  }

  async connections(args: ConnectionArgs): Promise<ConnectionPage | undefined> {
    const json = await this.binding.sessionConnections(JSON.stringify(args));
    if (args.action === 'list') return parseConnectionPageJson(json);
    if (json !== '{}') throw new Error('invalid_connection_response');
    return undefined;
  }

  async probe(args: ProbeArgs): Promise<ProbePage> {
    const payload = JSON.stringify({ nodeIds: args.nodeIds, timeoutMs: args.timeoutMs, url: args.url ?? '' });
    return parseProbePageJson(await this.binding.sessionProbe(payload));
  }
}

class NativeRuntimeModeControl implements RuntimeModeControl {
  private readonly binding: NativeModeBinding;

  constructor(binding: NativeModeBinding) {
    this.binding = binding;
  }

  async getMode(): Promise<ModeState> {
    return parseModeStateJson(await this.binding.sessionGetMode());
  }

  setMode(mode: string): Promise<void> {
    return this.binding.sessionSetMode(mode);
  }
}

class NativeEndpoint implements ControlEndpoint {
  private readonly path: string;
  private readonly control: NativeControlBinding;

  constructor(path: string, control: NativeControlBinding) {
    this.path = path;
    this.control = control;
  }

  open(onEvent: (kind: string, client: number, data: string) => void): void {
    this.control.controlServerStart(this.path, process.uid,
      (kind: string, client: number, peerPid: number, peerUid: number, data: string): void => {
        onEvent(kind, client, data);
      });
  }

  send(client: number, frame: string): boolean {
    return this.control.controlServerSend(client, frame);
  }

  close(client: number, reason: string): boolean {
    return this.control.controlServerClose(client, reason);
  }

  async stop(): Promise<void> {
    await this.control.controlServerStop();
  }
}

class ProductionSessions implements SessionFactory {
  private readonly preparation: ProfilePreparation;

  constructor(input: AssemblyInput) {
    const context = input.context;
    const tunnels = (plan: TunnelPlan): TunnelResource =>
      new HarmonyTunnel((): vpnExtension.VpnConnection => vpnExtension.createVpnConnection(context),
        toVpnConfig(plan), input.record);
    this.preparation = new ProfilePreparation(input.profiles, input.profiles, tunnels, input.session);
  }

  create(exit: ExtensionExit): ExtensionSession {
    return new ExtensionSession(new ResourceSessionDriver(this.preparation), exit);
  }

  failureReason(): string {
    return this.preparation.failureReason();
  }

  logMode(): LogMode | undefined {
    return this.preparation.logMode();
  }

  globalSelectorTag(): string {
    return this.preparation.globalSelectorTag();
  }
}

/** Opens the control endpoint of this VPN Extension process; the VPN is created only on start
 * (ADR 0007). Call once from onCreate. The returned host owns the process's single session.
 */
export function openExtensionHost(input: AssemblyInput): ExtensionHost {
  const endpoint = new NativeEndpoint(`${input.context.filesDir}/${CONTROL_SOCKET}`, input.control);
  const monitor = input.mode !== undefined ? new HarmonyNetworkMonitor() : undefined;
  const sessions = new ProductionSessions(input);
  const host = new ExtensionHost(endpoint, sessions,
    new HarmonyExtensionExit(input.bundleName, input.abilityName, input.record, input.isCurrent),
    { epoch: input.epoch, revision: input.revision, idleMs: IDLE_MS, flushMs: FLUSH_MS },
    (event: string, level: 'info' | 'warn', count?: number): void => {
      if (level === 'warn') vpnLog.warn(event, count);
      else vpnLog.info(event, count);
    },
    {
      record: input.record,
      tunnelState: input.tunnelState,
      traffic: new HarmonyTrafficSampler(),
      logs: new NativeLogSource(input.logs),
      nodes: input.nodes !== undefined ? new NativeRuntimeNodeControl(input.nodes) : undefined,
      mode: input.mode !== undefined ? new NativeRuntimeModeControl(input.mode) : undefined,
      network: monitor,
      screen: input.mode !== undefined ? new HarmonyScreenMonitor() : undefined,
      resetNetwork: input.mode !== undefined ? (): Promise<void> => input.mode!.sessionResetNetwork() : undefined,
      setLocalDns: input.mode !== undefined ?
        (servers: string[]): Promise<void> => input.mode!.sessionSetLocalDns(JSON.stringify(servers)) : undefined,
      pauseCore: input.mode !== undefined ? (): Promise<void> => input.mode!.sessionPause() : undefined,
      wakeCore: input.mode !== undefined ? (): Promise<void> => input.mode!.sessionWake() : undefined,
      globalSelectorTag: (): string => sessions.globalSelectorTag()
    });
  host.open();
  return host;
}
