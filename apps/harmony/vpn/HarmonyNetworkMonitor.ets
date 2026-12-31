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

type PhysicalType = 'wifi' | 'cellular' | 'ethernet' | 'other';

interface PhysicalLink {
  name: string;
  type: PhysicalType;
  mtu: number;
  expensive: boolean;
}

interface NetworkSnapshot {
  servers: string[];
  link?: PhysicalLink;
  // The host alone can compare netId, addresses and routes.
  pathChanged?: boolean;
}

interface NetworkSample {
  pathKey?: string;
  key: string;
  snapshot: NetworkSnapshot;
}

const OFFLINE: NetworkSample = { key: 'offline', snapshot: { servers: [] } };

function pathKey(id: number, props: connection.ConnectionProperties): string {
  // NetworkKit can omit either list even when the default interface is available.
  const addresses = (props.linkAddresses ?? []).map((item: connection.LinkAddress) => JSON.stringify(item)).sort();
  const routes = (props.routes ?? []).map((item: connection.RouteInfo) => JSON.stringify(item)).sort();
  return `${id}|${JSON.stringify(addresses)}|${JSON.stringify(routes)}`;
}

function physicalType(bearers: connection.NetBearType[]): PhysicalType | undefined {
  if (bearers.includes(connection.NetBearType.BEARER_VPN)) return undefined;
  if (bearers.includes(connection.NetBearType.BEARER_WIFI)) return 'wifi';
  if (bearers.includes(connection.NetBearType.BEARER_CELLULAR)) return 'cellular';
  if (bearers.includes(connection.NetBearType.BEARER_ETHERNET)) return 'ethernet';
  if (bearers.includes(connection.NetBearType.BEARER_BLUETOOTH)) return 'other';
  return undefined;
}

// Keep the existing DNS sources, but only the system default can supply a link.
// A default missing from the enumeration is a torn read, not an offline event.
function readPhysicalNetwork(): NetworkSample | undefined {
  let defaultId: number;
  let nets: connection.NetHandle[];
  try {
    defaultId = connection.getDefaultNetSync().netId;
    if (defaultId === 0) return OFFLINE;
    nets = connection.getAllNetsSync();
    // Prefer the default DNS servers. Enumeration order can change between events.
    nets.sort((a: connection.NetHandle, b: connection.NetHandle) =>
      (a.netId === defaultId ? 0 : a.netId) - (b.netId === defaultId ? 0 : b.netId));
  } catch (_error) {
    return undefined;
  }
  const snapshot: NetworkSnapshot = { servers: [] };
  let key: string | undefined = undefined;
  for (let i = 0; i < nets.length; i++) {
    const net = nets[i];
    const isDefault = net.netId === defaultId;
    let caps: connection.NetCapabilities;
    let props: connection.ConnectionProperties;
    try {
      caps = connection.getNetCapabilitiesSync(net);
      const type = physicalType(caps.bearerTypes);
      if (type === undefined) {
        if (isDefault) return OFFLINE;
        continue;
      }
      props = connection.getConnectionPropertiesSync(net);
      if (isDefault) {
        // An omitted capability list is an incomplete read, not a confirmed loss.
        const capabilities = caps.networkCap;
        if (capabilities === undefined) return undefined;
        if (!capabilities.includes(connection.NetCap.NET_CAPABILITY_INTERNET)) return OFFLINE;
        if (props.interfaceName === 'vpn-tun') return OFFLINE;
        if (!props.interfaceName) return undefined;
        snapshot.link = {
          name: props.interfaceName, type: type, mtu: props.mtu ?? 0,
          expensive: !capabilities.includes(connection.NetCap.NET_CAPABILITY_NOT_METERED)
        };
        key = pathKey(defaultId, props);
      }
    } catch (_error) {
      if (isDefault) return undefined;
      continue;
    }
    if (props.interfaceName === 'vpn-tun') continue;
    const dnses = props.dnses ?? [];
    for (let j = 0; j < dnses.length && snapshot.servers.length < MAX_LOCAL_DNS_SERVERS; j++) {
      const addr = (dnses[j].address ?? '').trim();
      if (isSafePhysicalDnsAddress(addr) && !snapshot.servers.includes(addr)) snapshot.servers.push(addr);
    }
  }
  if (key === undefined) return undefined;
  return { pathKey: key, key: key + '|' + JSON.stringify(snapshot), snapshot: snapshot };
}

function unregister(conn: connection.NetConnection): void {
  try {
    conn.unregister(() => {});
  } catch (_error) {
    // The platform may already have released the listener.
  }
}

/** The same sampler seeds the core before start and handles serialized updates while connected. */
export class HarmonyNetworkMonitor implements NetworkMonitor {
  private netCon: connection.NetConnection | undefined = undefined;
  private registered: boolean = false;
  // In-memory comparison only. Never log or persist interface details.
  private appliedKey: string | undefined = undefined;
  private appliedPathKey: string | undefined = undefined;
  private generation: number = 0;
  private readonly publish: (snapshotJson: string) => Promise<void>;

  constructor(publish: (snapshotJson: string) => Promise<void>) {
    this.publish = publish;
  }

  async refresh(): Promise<boolean> {
    const generation = this.generation;
    try {
      const sample = readPhysicalNetwork();
      if (sample === undefined) {
        vpnLog.warn('network snapshot unavailable');
        return false;
      }
      if (sample.key !== this.appliedKey) {
        if (sample.pathKey !== undefined && this.appliedPathKey !== undefined && sample.pathKey !== this.appliedPathKey) {
          sample.snapshot.pathChanged = true;
        }
        await this.publish(JSON.stringify(sample.snapshot));
        if (generation !== this.generation) return false;
        this.appliedKey = sample.key;
        this.appliedPathKey = sample.pathKey;
        vpnLog.info('network snapshot applied', sample.snapshot.servers.length);
      }
      return sample.snapshot.link !== undefined;
    } catch (_error) {
      vpnLog.warn('network snapshot update failed');
      return false;
    }
  }

  start(onChange: () => void): void {
    if (this.netCon !== undefined) this.releaseListener();
    try {
      const conn = connection.createNetConnection({
        netCapabilities: {
          bearerTypes: [
            connection.NetBearType.BEARER_CELLULAR,
            connection.NetBearType.BEARER_WIFI,
            connection.NetBearType.BEARER_ETHERNET,
            connection.NetBearType.BEARER_BLUETOOTH
          ]
        }
      });
      const notify = (): void => {
        if (this.netCon === conn) onChange();
      };
      conn.on('netAvailable', notify);
      conn.on('netCapabilitiesChange', notify);
      conn.on('netConnectionPropertiesChange', notify);
      conn.on('netLost', notify);
      conn.on('netUnavailable', notify);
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
        notify();
      });
    } catch (_error) {
      // The startup check still compares against the successfully seeded snapshot.
      this.releaseListener();
      vpnLog.warn('netConnection unavailable');
    }
  }

  stop(): void {
    this.generation++;
    this.appliedKey = undefined;
    this.appliedPathKey = undefined;
    this.releaseListener();
  }

  private releaseListener(): void {
    const conn = this.netCon;
    this.netCon = undefined;
    // A pending registration releases itself in its completion callback.
    if (conn !== undefined && this.registered) unregister(conn);
    this.registered = false;
  }
}
