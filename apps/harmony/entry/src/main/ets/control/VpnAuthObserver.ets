import { vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

/** The UI owns one subscription. Retired callbacks must not consume another attempt's authorization. */
export class VpnAuthObserver {
  private readonly onResult: (attempt: number, granted: boolean) => void;
  private observer: vpnExtension.VpnObserver | undefined = undefined;
  private listener: ((granted: boolean) => void) | undefined = undefined;

  constructor(onResult: (attempt: number, granted: boolean) => void) {
    this.onResult = onResult;
  }

  arm(attempt: number): void {
    this.dispose();
    const callback = (granted: boolean): void => {
      if (this.listener === callback) {
        this.dispose();
        this.onResult(attempt, granted);
      }
    };
    try {
      this.observer = vpnExtension.createVpnObserver();
      this.listener = callback;
      this.observer.onAuthorizationResult(callback);
    } catch (_error) {
      this.dispose();
      hilog.warn(0x0000, 'ProxyPaneUI', 'VPN authorization observer unavailable');
    }
  }

  dispose(): void {
    const listener = this.listener;
    const observer = this.observer;
    this.listener = undefined;
    this.observer = undefined;
    if (listener !== undefined && observer !== undefined) {
      try {
        observer.offAuthorizationResult(listener);
      } catch (_error) {
        hilog.warn(0x0000, 'ProxyPaneUI', 'Unable to remove VPN authorization observer');
      }
    }
  }
}
