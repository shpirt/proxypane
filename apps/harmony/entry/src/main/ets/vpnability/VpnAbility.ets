import { admitExtension, acknowledgeRelease } from '../control/CoreHandoff';
import { Want } from '@kit.AbilityKit';
import { VpnExtensionAbility } from '@kit.NetworkKit';
import { process, util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { ProcessEventKind, unavailableCoreDescriptor } from '@proxypane/contract';
import { CORE_DIALECT, CORE_FAMILY, CORE_ID, ExtensionHost } from '@proxypane/vpn';
import { openExtensionHost, ProfileAccess } from '@proxypane/vpn/HarmonyExtensionAssembly';
import { ProfileReader } from '@proxypane/profile-store';
import { coreWorkDirectory, openProfileReader } from '@proxypane/profile-store/harmony/HarmonyStore';
import { HarmonyExtensionExit } from '@proxypane/vpn/HarmonyExtensionExit';
import { bindAppCore, selfInfo, VPN_ABILITY } from '../control/ControlRevision';
import { appendLifecycleLog } from '../control/LifecycleLog';
import { BridgeControl, BridgeSession } from './NativeBindings';

function launchTicket(want: Want): string {
  const params = want.parameters;
  // On HarmonyOS 7 the authorization dialog can wrap caller parameters once.
  // Never retry a malformed or stale direct ticket via the wrapped path.
  const direct = params?.ppLaunch;
  if (direct !== undefined) return typeof direct === 'string' ? direct : '';
  const wrapped = params?.myParams;
  if (typeof wrapped !== 'object' || wrapped === null || Array.isArray(wrapped)) return '';
  const ticket = (wrapped as Record<string, Object>).ppLaunch;
  return typeof ticket === 'string' ? ticket : '';
}

class StoreProfiles implements ProfileAccess {
  private readonly reader: ProfileReader;
  private readonly context: Context;

  constructor(context: Context) {
    this.reader = openProfileReader(context);
    this.context = context;
  }

  readBody(profileRef: string): Promise<string> {
    return this.reader.readBody(profileRef, { family: CORE_FAMILY, dialect: CORE_DIALECT });
  }

  async workDir(profileRef: string): Promise<string> {
    return coreWorkDirectory(this.context, CORE_ID, profileRef);
  }
}

/** The formal VPN Extension. Declared here because a HAR cannot declare abilities and this module
 * owns libproxypane.so; the assembly lives in @proxypane/vpn. The Extension only opens its control
 * endpoint; the VPN is created when the UI sends start (ADR 0007). One session per process.
 */
export default class VpnAbility extends VpnExtensionAbility {
  private host: ExtensionHost | undefined = undefined;
  private record: ((kind: ProcessEventKind) => void) | undefined = undefined;

  onCreate(want: Want): void {
    hilog.info(0x0000, 'ProxyPaneVpn', 'onCreate pid=%{public}d', process.pid);
    const epoch = util.generateRandomUUID(true).toLowerCase();
    const filesDir = this.context.filesDir;
    const launch = launchTicket(want);
    const record = (kind: ProcessEventKind): void => {
      if (kind === 'release_done') acknowledgeRelease(filesDir, launch);
      appendLifecycleLog(filesDir, 'vpn', kind, '', epoch);
    };
    this.record = record;
    record('service_created');
    const admitted = admitExtension(filesDir, launch);
    const self = selfInfo(admitted ? bindAppCore() : unavailableCoreDescriptor('handoff_pending'));
    if (!self.revision) {
      hilog.error(0x0000, 'ProxyPaneVpn', admitted ? 'Core binding unavailable' : 'Extension launch not admitted');
      const exit = new HarmonyExtensionExit(self.bundleName, VPN_ABILITY, record, (): boolean => this.record === record);
      exit.end().catch((): void => { hilog.error(0x0000, 'ProxyPaneVpn', 'Extension exit failed'); });
      return;
    }
    const session = new BridgeSession();
    this.host = openExtensionHost({
      context: this.context,
      epoch: epoch,
      isCurrent: (): boolean => this.record === record,
      record: record,
      bundleName: self.bundleName,
      abilityName: VPN_ABILITY,
      revision: self.revision,
      control: new BridgeControl(),
      session: session,
      tunnelState: (): string => session.tunnelState(),
      logs: session,
      nodes: session,
      mode: session,
      profiles: new StoreProfiles(this.context)
    });
  }

  onDestroy(): void {
    // The process ends after this; cleanup never depends on it (docs/architecture.md).
    hilog.info(0x0000, 'ProxyPaneVpn', 'onDestroy pid=%{public}d', process.pid);
    const record = this.record;
    this.record = undefined;
    record?.('service_destroyed');
  }
}
