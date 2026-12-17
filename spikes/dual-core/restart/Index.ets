import { common } from '@kit.AbilityKit';
import { vpnExtension } from '@kit.NetworkKit';
import { process } from '@kit.ArkTS';
import { fileIo as fs } from '@kit.CoreFileKit';
import { BusinessError } from '@kit.BasicServicesKit';
import probe from 'libnativeprobe.so';
import { ABILITY, BUNDLE, delay, log, now, put, read } from '../vpn/Channel';

@Entry
@Component
struct Index {
  @State status: string = 'Loading';
  private base: string = '';
  private core: number = 0;
  private busy: boolean = true;
  private previous: number = 0;

  private value(key: string, fallback: string): string {
    const path = this.base + key;
    return fs.accessSync(path) ? read(path) : fallback;
  }

  aboutToAppear(): void {
    this.base = (this.getUIContext().getHostContext() as common.UIAbilityContext).filesDir + '/m4d';
    const choice = this.value('.core', '1');
    const prior = this.value('.ui', '0');
    const ext = this.value('.ext', '0');
    if (!/^[12]$/.test(choice) || !/^\d+$/.test(prior) || !/^\d+$/.test(ext)) return;
    this.previous = Number(ext);
    const gate = probe.gate(this.base + '.ui-lock', Number(prior), 1);
    log('D ui pid=' + process.pid + ' old=' + prior + ' gate=' + gate + ' core=' + choice);
    if (gate !== 0 || (this.previous && probe.gate(this.base + '.lock', this.previous, 0) !== 0) ||
      !probe.run(Number(choice))) {
      this.status = 'Blocked';
      return;
    }
    this.core = Number(choice);
    put(this.base + '.core', choice);
    put(this.base + '.ui', process.pid.toString());
    this.status = (this.core === 1 ? 'sing-box' : 'mihomo') + ' pid=' + process.pid;
    this.busy = false;
    if (this.value('.rapid', '0') === '1') {
      put(this.base + '.rapid', '0');
      setTimeout(() => { this.action(false, false); }, 700);
    }
  }

  private async cycle(): Promise<void> {
    const token = now().toString();
    put(this.base + '.cmd', token + ':' + this.core + ':' + this.previous);
    await vpnExtension.startVpnExtensionAbility({ bundleName: BUNDLE, abilityName: ABILITY });
    const deadline = now() + 10000;
    while (now() < deadline) {
      const ack = this.value('.ack', '').split(':');
      if (ack[0] === token && /^[1-9]\d*$/.test(ack[1])) {
        this.previous = Number(ack[1]);
        put(this.base + '.ext', ack[1]);
        await delay(600);
        put(this.base + '.cmd', 'stop');
        const end = now() + 5000;
        while (now() < end) {
          if (this.value('.closed', '') === token && probe.gate(this.base + '.lock', this.previous, 0) === 0) {
            log('D ext gone pid=' + this.previous);
            return;
          }
          await delay(20);
        }
        throw new Error('exit timeout');
      }
      await delay(50);
    }
    throw new Error('start timeout');
  }

  private async action(tun: boolean, rapid: boolean): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    // No acknowledgement can also mean the Extension is still starting.
    // A failed cycle ends this trial. Only a rejected restart can be retried.
    let canRetry = !tun;
    try {
      if (tun) {
        await this.cycle();
        canRetry = true;
      }
      const target = this.core === 1 ? '2' : '1';
      put(this.base + '.rapid', rapid ? '1' : '0');
      put(this.base + '.core', target);
      log('D request pid=' + process.pid + ' next=' + target);
      const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
      ctx.getApplicationContext().restartApp({ bundleName: BUNDLE, abilityName: 'EntryAbility' });
    } catch (e) {
      put(this.base + '.rapid', '0');
      put(this.base + '.core', this.core.toString());
      this.status = 'error=' + (e as BusinessError).code + ' retained=' + read(this.base + '.core');
      log('D ' + this.status);
      if (canRetry) this.busy = false;
      else this.status = 'Blocked: verify probe exit';
    }
  }

  build() {
    Column({ space: 12 }) {
      Text('M4-D · Restart')
      Text(this.status)
      Button('Switch UI').id('d-ui').onClick(() => { this.action(false, false); })
      Button('Switch with TUN').id('d-tun').onClick(() => { this.action(true, false); })
      Button('Rapid retry').id('d-rapid').onClick(() => { this.action(false, true); })
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
