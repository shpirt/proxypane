import { vpnExtension } from '@kit.NetworkKit';
import { Want } from '@kit.AbilityKit';
import { ExtensionExit } from './ExtensionSession';

/** Ends this application's own VPN Extension once its single session is over. The process then
 * exits; a later connection gets a new Extension process (docs/architecture.md).
 */
export class HarmonyExtensionExit implements ExtensionExit {
  private want: Want;

  constructor(bundleName: string, abilityName: string) {
    this.want = { bundleName: bundleName, abilityName: abilityName };
  }

  end(): Promise<void> {
    return vpnExtension.stopVpnExtensionAbility(this.want);
  }
}
