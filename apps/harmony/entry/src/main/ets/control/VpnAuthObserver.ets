import { vpnExtension } from '@kit.NetworkKit';

/** Single owner of the HarmonyOS API 26 VPN authorization observer with attempt generation guard. */
export class VpnAuthObserver {
  private readonly onResult: (attempt: number, granted: boolean) => void;
  private observer: vpnExtension.VpnObserver | undefined = undefined;
  private registered: boolean = false;
  private activeAttempt: number = 0;

  private readonly listener: (granted: boolean) => void = (granted: boolean): void => {
    if (this.activeAttempt > 0) {
      this.onResult(this.activeAttempt, granted);
    }
  };

  constructor(onResult: (attempt: number, granted: boolean) => void) {
    this.onResult = onResult;
  }

  arm(attempt: number): void {
    this.activeAttempt = attempt;
    if (this.registered) {
      return;
    }
    try {
      if (this.observer === undefined) {
        this.observer = vpnExtension.createVpnObserver();
      }
      this.observer.onAuthorizationResult(this.listener);
      this.registered = true;
    } catch (_error) {
      this.registered = false;
    }
  }

  dispose(): void {
    if (this.registered && this.observer !== undefined) {
      try {
        this.observer.offAuthorizationResult(this.listener);
      } catch (_error) {
        // Ignore teardown errors on already-released observer.
      }
    }
    this.registered = false;
    this.observer = undefined;
    this.activeAttempt = 0;
  }
}
