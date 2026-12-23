import { vpnExtension } from '@kit.NetworkKit';
import { appLog } from '@proxypane/vpn/HarmonyLog';

// A single native observer belongs to the UI process. Releasing a replaced observer during idle GC
// can block the main thread in EventManager::DeleteAllListener. Only callbacks are page-owned.
let platformObserver: vpnExtension.VpnObserver | undefined = undefined;
let activeListener: ((granted: boolean) => void) | undefined = undefined;

export class VpnAuthObserver {
  private readonly onResult: (attempt: number, granted: boolean) => void;
  private listener: ((granted: boolean) => void) | undefined = undefined;

  constructor(onResult: (attempt: number, granted: boolean) => void) {
    this.onResult = onResult;
  }

  arm(attempt: number): void {
    this.dispose();
    if (activeListener !== undefined && platformObserver !== undefined) {
      const previous = activeListener;
      activeListener = undefined;
      try {
        platformObserver.offAuthorizationResult(previous);
      } catch (_error) {
        appLog.warn('Unable to remove VPN authorization observer');
      }
    }
    let consumed = false;
    const callback = (granted: boolean): void => {
      if (consumed || activeListener !== callback || this.listener !== callback) {
        return;
      }
      consumed = true;
      // Leave native callback dispatch before unregistering. Never detach a newer attempt.
      Promise.resolve().then((): void => {
        if (this.listener === callback) {
          this.dispose();
        }
      });
      this.onResult(attempt, granted);
    };
    try {
      if (platformObserver === undefined) {
        platformObserver = vpnExtension.createVpnObserver();
      }
      this.listener = callback;
      activeListener = callback;
      platformObserver.onAuthorizationResult(callback);
    } catch (_error) {
      if (activeListener === callback) activeListener = undefined;
      this.listener = undefined;
      appLog.warn('VPN authorization observer unavailable');
    }
  }

  dispose(): void {
    const listener = this.listener;
    this.listener = undefined;
    if (listener !== undefined && listener === activeListener && platformObserver !== undefined) {
      activeListener = undefined;
      try {
        platformObserver.offAuthorizationResult(listener);
      } catch (_error) {
        appLog.warn('Unable to remove VPN authorization observer');
      }
    }
  }
}
