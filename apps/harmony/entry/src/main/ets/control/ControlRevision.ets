import { bundleManager } from '@kit.AbilityKit';
import bridge from 'libproxypane.so';
import { CoreDescriptor, MAX_REVISION_LENGTH, unavailableCoreDescriptor } from '@proxypane/contract';
import { buildCoreDescriptor, CORE_ID, CORE_FAMILY, CORE_ABI } from '@proxypane/vpn';

export const VPN_ABILITY = 'VpnAbility';

export interface SelfInfo {
  bundleName: string;
  versionName: string;
  versionCode: number;
  /** hello revision (ADR 0007, item 2): changes with every install, so an Extension that survived an
   * update is refused by the new UI. */
  revision: string;
}

// Called independently in the UI and VPN processes. No preferences, Want or profile input.
export function bindAppCore(): CoreDescriptor {
  try {
    if (!bridge.bindCore(CORE_ID, CORE_FAMILY, CORE_ABI)) {
      return unavailableCoreDescriptor('core_binding_mismatch');
    }
    return buildCoreDescriptor(bridge.coreInfo());
  } catch (_error) {
    return unavailableCoreDescriptor('bridge_error');
  }
}

export function selfInfo(core: CoreDescriptor): SelfInfo {
  const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT);
  // Only stable identity belongs in hello. Either process can still be idle.
  const revision = `pp-control-2/${info.versionCode}/${info.updateTime}/${core.coreId}/${core.bridgeAbiVersion}`;
  return {
    bundleName: info.name,
    versionName: info.versionName,
    versionCode: info.versionCode,
    revision: core.linked && revision.length <= MAX_REVISION_LENGTH ? revision : ''
  };
}
