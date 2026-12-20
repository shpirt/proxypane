import { VpnExtensionAbility } from '@kit.NetworkKit';
import { SECOND, record, request, waitMs } from './Pair';

export default class SecondVpnAbility extends VpnExtensionAbility {
  onCreate(): void {
    record('second create');
    // Keep this component passive until after the first component's cleanup window.
    waitMs(8000).then(() => { request(SECOND, false); });
  }

  onDestroy(): void { record('second destroy'); }
}
