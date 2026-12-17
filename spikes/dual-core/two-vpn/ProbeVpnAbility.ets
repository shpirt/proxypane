import { vpnExtension, VpnExtensionAbility } from '@kit.NetworkKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { FIRST, put, record, request, waitMs } from './Pair';

export default class ProbeVpnAbility extends VpnExtensionAbility {
  onCreate(): void {
    record('first create');
    this.run().catch((e: BusinessError) => { record('first error=' + e.code); })
      .finally(() => { request(FIRST, false); });
  }

  private async run(): Promise<void> {
    const dir = this.context.filesDir;
    const mode = fs.readTextSync(dir + '/pair', { length: 80 });
    if (!/^[0-9]+:(idle|tun)$/.test(mode)) return;
    let connection: vpnExtension.VpnConnection | undefined = undefined;
    try {
      if (mode.endsWith(':tun')) {
        connection = vpnExtension.createVpnConnection(this.context);
        const fd = await connection.create({
          addresses: [{ address: { address: '192.0.2.2', family: 1 }, prefixLength: 32 }],
          routes: [{ interface: 'vpn-tun',
            destination: { address: { address: '192.0.2.1', family: 1 }, prefixLength: 32 },
            gateway: { address: '0.0.0.0', family: 1 }, hasGateway: false, isDefaultRoute: false }],
          trustedApplications: ['com.example.proxypane.vpnspike'],
          mtu: 1400, isIPv4Accepted: true, isIPv6Accepted: false, isBlocking: false
        });
        if (fd < 0) throw new Error('invalid fd');
        record('tun ready');
      }
      put(dir + '/ready', mode);
      record('first ready');
      await waitMs(6500);
      record('first still alive');
    } finally {
      if (connection) {
        await connection.destroy();
        record('tun destroyed');
      }
    }
  }

  onDestroy(): void { record('first destroy'); }
}
