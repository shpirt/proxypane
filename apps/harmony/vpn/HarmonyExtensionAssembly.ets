import { VpnExtensionContext, vpnExtension } from '@kit.NetworkKit';
import { process, util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { CONTROL_SOCKET, TunnelPlan, TunnelResource } from '@proxypane/contract';
import { ExtensionExit, ExtensionSession } from './ExtensionSession';
import { ControlEndpoint, ExtensionHost, SessionFactory } from './ExtensionHost';
import { HarmonyExtensionExit } from './HarmonyExtensionExit';
import { HarmonyTunnel } from './HarmonyTunnel';
import { toVpnConfig } from './HarmonyVpnConfig';
import { NativeSessionBinding } from './NativeCoreResource';
import { CoreDirectories, ProfilePreparation, ProfileSource } from './ProfilePreparation';
import { ResourceSessionDriver } from './ResourceSessionDriver';

const DOMAIN = 0x0000;
const TAG = 'ProxyPaneVpn';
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

/** The profile store's Extension entry: one immutable revision and its core working directory. */
export interface ProfileAccess extends ProfileSource, CoreDirectories {}

export interface AssemblyInput {
  context: VpnExtensionContext;
  bundleName: string;
  abilityName: string;
  /** Build revision shared with the UI (hello). */
  revision: string;
  control: NativeControlBinding;
  session: NativeSessionBinding;
  profiles: ProfileAccess;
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
      new HarmonyTunnel((): vpnExtension.VpnConnection => vpnExtension.createVpnConnection(context), toVpnConfig(plan));
    this.preparation = new ProfilePreparation(input.profiles, input.profiles, tunnels, input.session);
  }

  create(exit: ExtensionExit): ExtensionSession {
    return new ExtensionSession(new ResourceSessionDriver(this.preparation), exit);
  }

  failureReason(): string {
    return this.preparation.failureReason();
  }
}

/** Opens the control endpoint of this VPN Extension process; the VPN is created only on start
 * (ADR 0007). Call once from onCreate. The returned host owns the process's single session.
 */
export function openExtensionHost(input: AssemblyInput): ExtensionHost {
  const epoch = util.generateRandomUUID(true).toLowerCase();
  const endpoint = new NativeEndpoint(`${input.context.filesDir}/${CONTROL_SOCKET}`, input.control);
  const host = new ExtensionHost(endpoint, new ProductionSessions(input),
    new HarmonyExtensionExit(input.bundleName, input.abilityName),
    { epoch: epoch, revision: input.revision, idleMs: IDLE_MS, flushMs: FLUSH_MS },
    (message: string): void => {
      hilog.info(DOMAIN, TAG, '%{public}s', message);
    });
  host.open();
  hilog.info(DOMAIN, TAG, 'control endpoint open pid=%{public}d', process.pid);
  return host;
}
