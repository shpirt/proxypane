import { vpnExtension } from '@kit.NetworkKit';
import { appManager, common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import probe from 'libnativeprobe.so';
import { ABILITY, BUNDLE, delay, log, now, put, read } from '../vpn/Channel';

async function listed(pid: number): Promise<boolean> {
  const processes = await appManager.getRunningProcessInformation();
  for (const item of processes) {
    if (item.pid === pid) return true;
  }
  return false;
}

@Entry
@Component
struct Index {
  @State mounted: boolean = true;

  build() {
    Column() {
      if (this.mounted) {
        Runner({ rebuild: () => {
          this.mounted = false;
          setTimeout(() => { this.mounted = true; }, 300);
        } })
      }
    }.width('100%').height('100%')
  }
}

@Component
struct Runner {
  rebuild: () => void = () => {};
  private closeAbility: boolean = false;

  aboutToDisappear(): void {
    log('runner disposed');
  }

  @State status: string = 'Idle';
  private busy: boolean = false;
  private base: string = '';
  private previous: number = 0;
  private lastToken: string = '';
  private cancelled: boolean = false;

  private async response(token: string, state: string): Promise<number> {
    const deadline = now() + 5000;
    while (now() < deadline) {
      if (fs.accessSync(this.base + '.ack')) {
        const parts = read(this.base + '.ack').split(':');
        if (parts[0] === token && parts[2] === state && /^[1-9][0-9]*$/.test(parts[1])) {
          return Number(parts[1]);
        }
      }
      await delay(10);
    }
    throw new Error('missing ' + state);
  }

  private sample(pid: number): number {
    return probe.gate(this.base + '.lock', pid, 0);
  }

  private async waitExit(pid: number, fault: number): Promise<void> {
    const start = now();
    let last = '';
    let releasedLive = false;
    let timedOut = false;
    while (now() - start < 5000) {
      const bits = this.sample(pid);
      const state = bits + '/listed=' + (await listed(pid));
      const elapsed = now() - start;
      if (state !== last) log('observe ' + pid + ' ' + state + ' ms=' + elapsed);
      last = state;
      if (bits < 0) throw new Error('unknown process');
      if (bits === 1) releasedLive = true;
      if (fault === 2 && elapsed >= 100 && !timedOut) {
        timedOut = true;
        log('timeout ' + pid);
      }
      if (bits === 0) {
        if (this.cancelled || timedOut) throw new Error(this.cancelled ? 'cancelled' : 'timeout');
        if (fault === 1 && !releasedLive) throw new Error('early release not observed');
        return;
      }
      await delay(10);
    }
    throw new Error('exit unconfirmed');
  }

  private async cycle(core: number, fault: number, stale: boolean = false, detach: boolean = false): Promise<void> {
    if (this.cancelled || !probe.run(0) || (this.previous && this.sample(this.previous) !== 0)) {
      throw new Error('start blocked');
    }
    const token = now().toString();
    log('request ' + token + ' core=' + core + ' fault=' + fault);
    put(this.base + '.cmd', token + ':' + core + ':' + this.previous + ':' + fault);
    await vpnExtension.startVpnExtensionAbility({ bundleName: BUNDLE, abilityName: ABILITY });
    const pid = await this.response(token, core === 4 ? 'rejected' : 'ready');
    this.previous = pid;
    if (core === 4) {
      log('rejected ' + pid);
      await this.waitExit(pid, 0);
      return;
    }
    const live = this.sample(pid);
    log('live ' + pid + ' bits=' + live + ' listed=' + (await listed(pid)));
    if (live !== 3) throw new Error('missing live proof');
    if (detach) {
      put(this.base + '.resume', token + ':' + pid + ':ready');
      log('detach ' + pid);
      if (this.closeAbility) {
        const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
        await ctx.terminateSelf();
      } else {
        this.rebuild();
      }
      return;
    }
    if (stale) {
      put(this.base + '.cmd', this.lastToken + ':stop');
      if (await this.response(token, 'ignored') !== pid || this.sample(pid) !== 3) throw new Error('stale stop');
    }
    this.lastToken = token;
    put(this.base + '.cmd', token + ':stop');
    if (fault !== 3) {
      if (await this.response(token, 'acked') !== pid) throw new Error('wrong reply');
      log('ack ' + pid);
    }
    if (fault === 4) this.cancelled = true;
    await this.waitExit(pid, fault);
  }

  aboutToAppear(): void {
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.base = ctx.filesDir + '/m4b';
    log('runner created');
    if (fs.accessSync(this.base + '.resume')) this.start(true);
  }

  private async resume(): Promise<void> {
    const expected = read(this.base + '.resume');
    fs.unlinkSync(this.base + '.resume');
    const parts = expected.split(':');
    const pid = Number(parts[1]);
    if (!/^[0-9]+:[1-9][0-9]*:ready$/.test(expected) || !probe.run(0) ||
      read(this.base + '.ack') !== expected || this.sample(pid) !== 3 ||
      read(this.base + '.cmd').split(':')[0] !== parts[0]) throw new Error('cannot attach');
    log('reattach ' + pid);
    this.previous = pid;
    put(this.base + '.cmd', parts[0] + ':stop');
    if (await this.response(parts[0], 'acked') !== pid) throw new Error('wrong reply');
    log('ack ' + pid);
    await this.waitExit(pid, 0);
    await this.cycle(2, 0);
    if (!probe.run(0)) throw new Error('UI loaded');
  }

  private async suite(): Promise<void> {
    if (fs.accessSync(this.base + '.ack')) {
      this.previous = Number(read(this.base + '.ack').split(':')[1]);
      if (!(this.previous > 0)) throw new Error('bad prior pid');
    }
    await this.cycle(1, 0);
    await this.cycle(1, 1, true);
    await this.cycle(2, 0, true);
    await this.cycle(1, 3);
    await this.cycle(4, 0);
    for (const fault of [2, 4]) {
      try {
        await this.cycle(1, fault);
        await this.cycle(2, 0);
        throw new Error('unexpected switch');
      } catch (e) {
        if ((e as Error).message !== (fault === 2 ? 'timeout' : 'cancelled')) throw new Error((e as Error).message);
        log('blocked ' + (e as Error).message);
        this.cancelled = false;
      }
    }
    if (!probe.run(0)) throw new Error('UI loaded');
    await this.cycle(1, 0, false, true);
  }

  private start(resume: boolean = false): void {
    if (this.busy) { log('duplicate blocked'); return; }
    this.busy = true;
    this.cancelled = false;
    this.status = 'Running';
    (resume ? this.resume() : this.suite()).then(() => { this.status = resume ? 'PASS' : 'Reopen'; }).catch((e: Error) => {
      this.status = 'FAIL ' + e.message;
    }).finally(() => { log('result ' + this.status); this.busy = false; });
  }

  build() {
    Column({ space: 12 }) {
      Text('ProxyPane · M4-B').fontSize(24)
      Text(this.status)
      Button('Run B').id('exit-run').onClick(() => { this.start(); })
      Button('Run B + close UIAbility').id('exit-close').onClick(() => {
        if (!this.busy) {
          this.closeAbility = true;
          this.start();
        }
      })
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
