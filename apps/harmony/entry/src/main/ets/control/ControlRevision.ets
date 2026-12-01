import { bundleManager } from '@kit.AbilityKit';

export const VPN_ABILITY = 'VpnAbility';

export interface SelfInfo {
  bundleName: string;
  versionName: string;
  /** hello revision (ADR 0007, item 2): changes with every install, so an Extension that survived an
   * update is refused by the new UI. */
  revision: string;
}

export function selfInfo(): SelfInfo {
  const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
  return {
    bundleName: info.name,
    versionName: info.versionName,
    revision: `pp-control-2/${info.versionCode}/${info.updateTime}`
  };
}
