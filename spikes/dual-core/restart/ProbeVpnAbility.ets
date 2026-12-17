import { vpnExtension, VpnExtensionAbility } from '@kit.NetworkKit';
import { process } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import probe from 'libnativeprobe.so';
import { ABILITY, BUNDLE, log, delay, now, put, read } from './Channel';

export default class ProbeVpnAbility extends VpnExtensionAbility {
  onCreate(): void {
    this.run().catch((e: BusinessError) => { log('D ext error=' + e.code); })
      .finally(() => {
        vpnExtension.stopVpnExtensionAbility({ bundleName: BUNDLE, abilityName: ABILITY })
          .catch(() => { log('D stop error'); });
      });
  }

  private async run(): Promise<void> {
    const base = this.context.filesDir + '/m4d';
    const cmd = read(base + '.cmd');
    if (!/^[0-9]+:[12]:[0-9]+$/.test(cmd)) return;
    const args = cmd.split(':');
    if (read(base + '.core') !== args[1] || probe.gate(base + '.lock', Number(args[2]), 1) !== 0 ||
      !probe.run(Number(args[1]))) throw new Error('binding');
    const connection = vpnExtension.createVpnConnection(this.context);
    try {
      const fd = await connection.create({
        addresses: [{ address: { address: '192.0.2.2', family: 1 }, prefixLength: 32 }],
        routes: [{ interface: 'vpn-tun',
          destination: { address: { address: '192.0.2.1', family: 1 }, prefixLength: 32 },
          gateway: { address: '0.0.0.0', family: 1 }, hasGateway: false, isDefaultRoute: false }],
        trustedApplications: [BUNDLE],
        mtu: 1400, isIPv4Accepted: true, isIPv6Accepted: false, isBlocking: false
      });
      if (fd < 0) throw new Error('fd');
      log('D tun ready pid=' + process.pid + ' core=' + args[1]);
      put(base + '.ack', args[0] + ':' + process.pid);
      const end = now() + 45000;
      while (now() < end && read(base + '.cmd') === cmd) await delay(40);
    } finally {
      await connection.destroy();
      log('D tun destroyed pid=' + process.pid);
      put(base + '.closed', args[0]);
    }
  }
}
