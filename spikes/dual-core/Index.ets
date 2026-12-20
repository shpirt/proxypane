import { vpnExtension } from '@kit.NetworkKit';
import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import probe from 'libnativeprobe.so';

@Entry
@Component
struct Index {
  @State status: string = 'Ready';
  private labels: string[] = ['sing-box', 'mihomo', 'Missing symbol', 'Wrong ABI', 'Concurrent'];

  aboutToAppear(): void {
    this.status = probe.run(0) ? 'UI clear' : 'UI FAIL';
  }

  private async start(id: number): Promise<void> {
    if (!probe.run(0)) {
      this.status = 'UI FAIL';
      return;
    }
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const f = fs.openSync(ctx.filesDir + '/dual-case', fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
    try {
      fs.writeSync(f.fd, id.toString());
    } finally {
      fs.closeSync(f);
    }
    await vpnExtension.startVpnExtensionAbility({
      bundleName: 'com.example.proxypane.vpnspike', abilityName: 'ProbeVpnAbility'
    });
    this.status = 'Requested ' + id.toString();
  }

  build() {
    Column({ space: 10 }) {
      Text('ProxyPane · M4-A').fontSize(24)
      Text(this.status)
      ForEach(this.labels, (label: string, index: number) => {
        Button(label).width(240).id('dual-' + (index + 1).toString())
          .onClick(() => {
            this.start(index + 1).catch(() => { this.status = 'Start failed'; });
          })
      })
      Button('Check UI').id('dual-0').onClick(() => { this.aboutToAppear(); })
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
