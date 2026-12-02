import { commonEventManager } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { ScreenMonitor } from './ExtensionHost';

const DOMAIN = 0x0000;
const TAG = 'ProxyPaneVpn';

/** Subscribes to system screen-off / screen-on common events inside VpnExtensionAbility.
 * No extra permission is required for usual.event.SCREEN_OFF / SCREEN_ON.
 */
export class HarmonyScreenMonitor implements ScreenMonitor {
  private subscriber: commonEventManager.CommonEventSubscriber | undefined = undefined;
  private generation: number = 0;

  start(onScreenOff: () => void, onScreenOn: () => void): void {
    this.stop();
    const gen = ++this.generation;
    const subscribeInfo: commonEventManager.CommonEventSubscribeInfo = {
      events: [
        commonEventManager.Support.COMMON_EVENT_SCREEN_OFF,
        commonEventManager.Support.COMMON_EVENT_SCREEN_ON
      ]
    };
    commonEventManager.createSubscriber(subscribeInfo, (err, subscriber) => {
      if (err || subscriber === undefined) {
        hilog.warn(DOMAIN, TAG, 'screen monitor createSubscriber failed code=%{public}d', err?.code ?? -1);
        return;
      }
      if (gen !== this.generation) {
        return;
      }
      this.subscriber = subscriber;
      commonEventManager.subscribe(subscriber, (subErr, data) => {
        if (subErr || gen !== this.generation) {
          return;
        }
        if (data?.event === commonEventManager.Support.COMMON_EVENT_SCREEN_OFF) {
          hilog.info(DOMAIN, TAG, 'screen off -> pause');
          onScreenOff();
        } else if (data?.event === commonEventManager.Support.COMMON_EVENT_SCREEN_ON) {
          hilog.info(DOMAIN, TAG, 'screen on -> wake');
          onScreenOn();
        }
      });
    });
  }

  stop(): void {
    this.generation++;
    const sub = this.subscriber;
    this.subscriber = undefined;
    if (sub !== undefined) {
      try {
        commonEventManager.unsubscribe(sub, () => {});
      } catch (_error) {
        // Ignore teardown errors if the subscriber is already gone.
      }
    }
  }
}
