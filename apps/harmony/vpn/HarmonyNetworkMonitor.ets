import { connection } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { NetworkMonitor } from './ExtensionHost';

const DOMAIN = 0x0000;
const TAG = 'ProxyPaneVpn';

/** Monitors physical network changes (excluding BEARER_VPN) to trigger sing-box ResetNetwork. */
export class HarmonyNetworkMonitor implements NetworkMonitor {
  private netCon: connection.NetConnection | undefined = undefined;
  private activeNetId: number | undefined = undefined;
  private callback: (() => void) | undefined = undefined;

  start(onNetworkChange: () => void): void {
    this.stop();
    this.callback = onNetworkChange;
    this.activeNetId = undefined;
    try {
      const conn = connection.createNetConnection({
        netCapabilities: {
          bearerTypes: [
            connection.NetBearType.BEARER_CELLULAR,
            connection.NetBearType.BEARER_WIFI,
            connection.NetBearType.BEARER_ETHERNET
          ]
        }
      });
      conn.on('netAvailable', (handle: connection.NetHandle): void => {
        const netId = handle.netId;
        if (this.activeNetId === undefined) {
          this.activeNetId = netId;
          return;
        }
        if (netId !== this.activeNetId) {
          this.activeNetId = netId;
          this.callback?.();
        }
      });
      conn.on('netConnectionPropertiesChange', (): void => {
        if (this.activeNetId !== undefined) {
          this.callback?.();
        }
      });
      conn.on('netLost', (handle: connection.NetHandle): void => {
        if (this.activeNetId === handle.netId) {
          this.activeNetId = undefined;
          this.callback?.();
        }
      });
      conn.register((err): void => {
        if (err) {
          hilog.warn(DOMAIN, TAG, 'netConnection register failed code=%{public}d', err.code ?? -1);
        }
      });
      this.netCon = conn;
    } catch (_error) {
      this.netCon = undefined;
      hilog.warn(DOMAIN, TAG, 'netConnection unavailable');
    }
  }

  stop(): void {
    const conn = this.netCon;
    this.netCon = undefined;
    this.activeNetId = undefined;
    this.callback = undefined;
    if (conn !== undefined) {
      try {
        conn.unregister(() => {});
      } catch (_error) {
        // Ignore teardown errors when the network monitor is already released.
      }
    }
  }
}
