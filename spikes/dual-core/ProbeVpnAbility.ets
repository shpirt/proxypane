import { VpnExtensionAbility, vpnExtension } from '@kit.NetworkKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import nativeProbe from 'libnativeprobe.so';

export default class ProbeVpnAbility extends VpnExtensionAbility {
  onCreate(): void {
    try {
      const input = fs.readTextSync(this.context.filesDir + '/dual-case', { length: 2 });
      if (/^[1-5]$/.test(input) && nativeProbe.run(0)) {
        nativeProbe.run(Number(input));
      }
    } finally {
      vpnExtension.stopVpnExtensionAbility({
        bundleName: 'com.example.proxypane.vpnspike', abilityName: 'ProbeVpnAbility'
      }).catch(() => { hilog.error(0, 'PPDual', 'stop failed'); });
    }
  }
}
