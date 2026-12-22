import { connection } from '@kit.NetworkKit';
import { vpnLog } from './HarmonyLog';
import { NetworkMonitor } from './ExtensionHost';

const MAX_LOCAL_DNS_SERVERS = 16;

function isSafePhysicalDnsAddress(raw: string): boolean {
  const addr = raw.trim();
  if (addr.length === 0 || addr.length > 64) {
    return false;
  }
  const lower = addr.toLowerCase();
  if (lower === '0.0.0.0' || lower === '::' || lower === '::1' || lower.startsWith('127.') ||
    lower === '172.19.0.1' || lower === '172.19.0.2' || lower.startsWith('fdfe:dcba:9876:')) {
    return false;
  }
  return true;
}

/** Collects DNS server IP strings from active non-VPN physical networks. */
export function collectPhysicalDnsServers(): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  try {
    const nets = connection.getAllNetsSync();
    for (let i = 0; i < nets.length; i++) {
      const net = nets[i];
      let caps: connection.NetCapabilities;
      try {
        caps = connection.getNetCapabilitiesSync(net);
      } catch (_error) {
        continue;
      }
      const bearers = caps.bearerTypes ?? [];
      if (bearers.indexOf(connection.NetBearType.BEARER_VPN) >= 0) {
        continue;
      }
      const hasPhysical = bearers.indexOf(connection.NetBearType.BEARER_CELLULAR) >= 0 ||
        bearers.indexOf(connection.NetBearType.BEARER_WIFI) >= 0 ||
        bearers.indexOf(connection.NetBearType.BEARER_ETHERNET) >= 0;
      if (!hasPhysical) {
        continue;
      }
      let props: connection.ConnectionProperties;
      try {
        props = connection.getConnectionPropertiesSync(net);
      } catch (_error) {
        continue;
      }
      const dnses = props.dnses ?? [];
      for (let j = 0; j < dnses.length; j++) {
        const addr = (dnses[j].address ?? '').trim();
        if (!isSafePhysicalDnsAddress(addr) || seen.has(addr)) {
          continue;
        }
        seen.add(addr);
        result.push(addr);
        if (result.length >= MAX_LOCAL_DNS_SERVERS) {
          return result;
        }
      }
    }
  } catch (_error) {
    vpnLog.warn('collectPhysicalDnsServers unavailable');
  }
  return result;
}

/** Monitors physical network changes (excluding BEARER_VPN) to trigger sing-box ResetNetwork and local DNS updates. */
export class HarmonyNetworkMonitor implements NetworkMonitor {
  private netCon: connection.NetConnection | undefined = undefined;
  private activeNetId: number | undefined = undefined;
  private callback: (() => void) | undefined = undefined;
  private dnsCallback: ((servers: string[]) => void) | undefined = undefined;

  snapshotDns(): string[] {
    return collectPhysicalDnsServers();
  }

  private notifyDns(): void {
    this.dnsCallback?.(collectPhysicalDnsServers());
  }

  start(onNetworkChange: () => void, onDnsChange?: (servers: string[]) => void): void {
    this.stop();
    this.callback = onNetworkChange;
    this.dnsCallback = onDnsChange;
    this.activeNetId = undefined;
    this.notifyDns();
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
        this.notifyDns();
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
        this.notifyDns();
        if (this.activeNetId !== undefined) {
          this.callback?.();
        }
      });
      conn.on('netLost', (handle: connection.NetHandle): void => {
        this.notifyDns();
        if (this.activeNetId === handle.netId) {
          this.activeNetId = undefined;
          this.callback?.();
        }
      });
      conn.register((err): void => {
        if (err) {
          vpnLog.warn('netConnection register failed', err.code ?? -1);
        }
      });
      this.netCon = conn;
    } catch (_error) {
      this.netCon = undefined;
      vpnLog.warn('netConnection unavailable');
    }
  }

  stop(): void {
    const conn = this.netCon;
    this.netCon = undefined;
    this.activeNetId = undefined;
    this.callback = undefined;
    this.dnsCallback = undefined;
    if (conn !== undefined) {
      try {
        conn.unregister(() => {});
      } catch (_error) {
        // Ignore teardown errors when the network monitor is already released.
      }
    }
  }
}
