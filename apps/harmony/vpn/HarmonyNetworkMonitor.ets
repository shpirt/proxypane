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

class PhysicalNetwork {
  servers: string[] = [];
  // In-memory comparison only. Never log or persist interface details.
  key: string | undefined = undefined;
}

function readPhysicalNetwork(): PhysicalNetwork {
  const snapshot = new PhysicalNetwork();
  const result = snapshot.servers;
  let defaultId = -1;
  try {
    defaultId = connection.getDefaultNetSync().netId;
    if (defaultId === 0) snapshot.key = 'offline';
  } catch (_error) {
    // Keep collecting DNS. An unknown default must not suppress a refresh.
  }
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
      if (net.netId === defaultId) {
        const capsList = caps.networkCap ?? [];
        const internet = capsList.indexOf(connection.NetCap.NET_CAPABILITY_INTERNET) >= 0;
        const unmetered = capsList.indexOf(connection.NetCap.NET_CAPABILITY_NOT_METERED) >= 0;
        snapshot.key = `${defaultId}|${bearers.join(',')}|${internet}|${unmetered}|${props.interfaceName}|${props.mtu}|` +
          JSON.stringify(props.linkAddresses) + JSON.stringify(props.routes);
      }
      const dnses = props.dnses ?? [];
      for (let j = 0; j < dnses.length && result.length < MAX_LOCAL_DNS_SERVERS; j++) {
        const addr = (dnses[j].address ?? '').trim();
        if (!isSafePhysicalDnsAddress(addr) || seen.has(addr)) {
          continue;
        }
        seen.add(addr);
        result.push(addr);
      }
    }
  } catch (_error) {
    vpnLog.warn('collectPhysicalDnsServers unavailable');
  }
  if (snapshot.key !== undefined) snapshot.key += '|' + JSON.stringify(result);
  return snapshot;
}

function unregister(conn: connection.NetConnection): void {
  try {
    conn.unregister(() => {});
  } catch (_error) {
    // The platform may already have released the listener.
  }
}

/** Monitors physical network changes (excluding BEARER_VPN) to trigger sing-box ResetNetwork and local DNS updates. */
export class HarmonyNetworkMonitor implements NetworkMonitor {
  private netCon: connection.NetConnection | undefined = undefined;
  private registered: boolean = false;
  private key: string | undefined = undefined;

  snapshotDns(): string[] {
    const snapshot = readPhysicalNetwork();
    // Compare registration events with the pre-start snapshot. A reload must
    // not consume a real network change on the running session.
    if (this.netCon === undefined) this.key = snapshot.key;
    return snapshot.servers;
  }

  start(onNetworkChange: () => void, onDnsChange?: (servers: string[]) => void): void {
    if (this.netCon !== undefined) this.stop();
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
      const refresh = (): void => {
        if (this.netCon !== conn) return;
        const snapshot = readPhysicalNetwork();
        const changed = snapshot.key === undefined || snapshot.key !== this.key;
        this.key = snapshot.key;
        onDnsChange?.(snapshot.servers);
        if (changed) onNetworkChange();
      };
      conn.on('netAvailable', refresh);
      conn.on('netCapabilitiesChange', refresh);
      conn.on('netConnectionPropertiesChange', refresh);
      conn.on('netLost', refresh);
      conn.on('netUnavailable', refresh);
      this.netCon = conn;
      conn.register((err): void => {
        if (this.netCon !== conn) {
          if (!err) unregister(conn);
          return;
        }
        if (err) {
          this.netCon = undefined;
          vpnLog.warn('netConnection register failed', err.code ?? -1);
          return;
        }
        this.registered = true;
        // Registration is asynchronous. A transition in the gap may have no event.
        refresh();
      });
      refresh();
    } catch (_error) {
      this.stop();
      vpnLog.warn('netConnection unavailable');
    }
  }

  stop(): void {
    const conn = this.netCon;
    this.netCon = undefined;
    this.key = undefined;
    // A pending registration releases itself in its completion callback.
    if (conn !== undefined && this.registered) unregister(conn);
    this.registered = false;
  }
}
