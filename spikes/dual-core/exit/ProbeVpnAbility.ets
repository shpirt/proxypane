import { VpnExtensionAbility, vpnExtension } from '@kit.NetworkKit';
import { process } from '@kit.ArkTS';
import probe from 'libnativeprobe.so';
import { ABILITY, BUNDLE, delay, log, now, put, read } from './Channel';

export default class ProbeVpnAbility extends VpnExtensionAbility {
  onCreate(): void {
    this.exercise().catch(() => { log('extension-error'); }).finally(() => {
      log('self-stop ' + process.pid);
      vpnExtension.stopVpnExtensionAbility({ bundleName: BUNDLE, abilityName: ABILITY })
        .catch(() => { log('stop-error'); });
    });
  }

  private async exercise(): Promise<void> {
    const base = this.context.filesDir + '/m4b';
    const command = read(base + '.cmd');
    if (!/^[0-9]+:[124]:[0-9]+:[0-4]$/.test(command)) return;
    const args = command.split(':');
    const token = args[0];
    const scenario = Number(args[1]);
    const previous = Number(args[2]);
    const fault = Number(args[3]);
    const pid = process.pid;
    const gate = probe.gate(base + '.lock', previous, 1);
    log('claim ' + token + ' pid=' + pid + ' old=' + previous + ' gate=' + gate);
    if (gate !== 0 || !probe.run(0)) return;
    put(base + '.ack', token + ':' + pid + ':claimed');
    if (!probe.run(scenario)) return;
    if (scenario === 4) {
      put(base + '.ack', token + ':' + pid + ':rejected');
      return;
    }
    put(base + '.ack', token + ':' + pid + ':ready');
    const deadline = now() + 15000;
    let stale = false;
    while (now() < deadline) {
      const request = read(base + '.cmd');
      if (request === token + ':stop') break;
      if (request !== command && !stale) {
        log('ignored-stale ' + token);
        stale = true;
        put(base + '.ack', token + ':' + pid + ':ignored');
      }
      await delay(10);
    }
    if (now() >= deadline) { log('lease-expired'); return; }
    log('stop-received ' + token);
    if (fault === 3) probe.gate(base + '.lock', pid, 3);
    if (fault === 1 && probe.gate(base + '.lock', pid, 2) !== 0) return;
    // No TUN in this fixture. Deliberately separate acknowledgement from exit.
    put(base + '.ack', token + ':' + pid + ':acked');
    if (fault !== 0) await delay(fault === 2 ? 800 : 300);
  }

  onDestroy(): void {
    log('destroy ' + process.pid);
  }
}
