import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { FIRST, SECOND, put, record, request, waitMs } from '../vpn/Pair';

@Entry
@Component
struct Index {
  @State busy: boolean = false;

  private async run(mode: string): Promise<void> {
    if (mode === 'solo') {
      await request(SECOND, true);
      return;
    }
    const dir = (this.getUIContext().getHostContext() as common.UIAbilityContext).filesDir;
    const token = Date.now().toString() + ':' + mode;
    put(dir + '/pair', token);
    await request(FIRST, true);
    for (let i = 0; i < 100; i++) {
      await waitMs(50);
      if (fs.accessSync(dir + '/ready') && fs.readTextSync(dir + '/ready', { length: 80 }) === token) {
        await waitMs(1500);
        await request(SECOND, true);
        return;
      }
    }
    record('no fresh first readiness');
  }

  build() {
    Column({ space: 16 }) {
      Text('ProxyPane · VPN pair').fontSize(24)
      ForEach(['solo', 'idle', 'tun'], (mode: string) => {
        Button(mode).id('pair-' + mode).width(220).enabled(!this.busy).onClick(() => {
          if (this.busy) return;
          this.busy = true;
          this.run(mode).catch(() => { record('UI error'); });
        })
      })
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
