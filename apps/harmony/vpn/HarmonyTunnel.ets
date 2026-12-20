import { BusinessError } from '@kit.BasicServicesKit';
import { vpnExtension } from '@kit.NetworkKit';
import { ProcessEventKind, TunnelResource } from '@proxypane/contract';

const ERR_VPN_EXISTS = 2203002;

/** Construct during preparation using a validated, session-private VpnConfig. This adapter does
 * not derive routing/DNS policy. The factory must create a fresh connection for this session.
 * The driver joins open/protect and closes its admission gate before calling close.
 */
export class HarmonyTunnel implements TunnelResource {
  private factory: () => vpnExtension.VpnConnection;
  private config: vpnExtension.VpnConfig;
  private connection: vpnExtension.VpnConnection | undefined = undefined;
  private readonly record: (kind: ProcessEventKind) => void;
  private opened: boolean = false;

  constructor(factory: () => vpnExtension.VpnConnection, config: vpnExtension.VpnConfig,
    record: (kind: ProcessEventKind) => void = (): void => {}) {
    this.record = record;
    this.factory = factory;
    this.config = config;
  }

  async open(): Promise<number> {
    if (this.connection !== undefined) {
      throw new Error('tunnel_already_opening');
    }
    const connection = this.factory();
    this.connection = connection; // Retain it on create failure for cleanup by the driver.
    let fd: number;
    try {
      fd = await connection.create(this.config);
    } catch (error) {
      if ((error as BusinessError)?.code === ERR_VPN_EXISTS) {
        throw new Error('vpn_conflict');
      }
      throw error as Error;
    }
    if (!Number.isInteger(fd) || fd < 0 || fd > 2147483647) {
      throw new Error('invalid_tun_fd');
    }
    this.opened = true;
    this.record('tunnel_created');
    return fd;
  }

  async protect(fd: number): Promise<void> {
    const connection = this.connection;
    if (!this.opened || connection === undefined || !Number.isInteger(fd) || fd < 0 || fd > 2147483647) {
      throw new Error('invalid_protection');
    }
    await connection.protect(fd);
  }

  async close(): Promise<void> {
    this.opened = false;
    const connection = this.connection;
    if (connection !== undefined) {
      await connection.destroy();
      this.connection = undefined;
      this.record('tunnel_destroyed');
    }
    // The platform destroys the original TUN; never close its fd a second time here.
  }
}
