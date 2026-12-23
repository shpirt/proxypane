import { commonEventManager } from '@kit.BasicServicesKit';
import { vpnLog } from './HarmonyLog';
import { ScreenMonitor } from './ExtensionHost';

/** Subscribes to the screen-off common event inside VpnExtensionAbility.
 * No extra permission is required for usual.event.SCREEN_OFF.
 */
export class HarmonyScreenMonitor implements ScreenMonitor {
  private subscriber: commonEventManager.CommonEventSubscriber | undefined = undefined;
  private generation: number = 0;

  start(onScreenOff: () => void): void {
    this.stop();
    const gen = ++this.generation;
    const subscribeInfo: commonEventManager.CommonEventSubscribeInfo = {
      events: [commonEventManager.Support.COMMON_EVENT_SCREEN_OFF]
    };
    commonEventManager.createSubscriber(subscribeInfo, (err, subscriber) => {
      if (err || subscriber === undefined) {
        vpnLog.warn('screen monitor createSubscriber failed', err?.code ?? -1);
        return;
      }
      if (gen !== this.generation) {
        return;
      }
      this.subscriber = subscriber;
      commonEventManager.subscribe(subscriber, (subErr, data) => {
        if (gen !== this.generation) {
          return;
        }
        if (subErr) {
          vpnLog.warn('screen monitor subscription failed', subErr.code);
          return;
        }
        if (data?.event === commonEventManager.Support.COMMON_EVENT_SCREEN_OFF) {
          onScreenOff();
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
