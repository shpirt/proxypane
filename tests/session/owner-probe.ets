import nativeProbe from 'libproxypane.so';
import { common } from '@kit.AbilityKit';

@Entry
@Component
struct Index {
  @State result: string = 'NOT RUN';
  private started: boolean = false;
  aboutToAppear(): void {
    if (this.started) { return; }
    this.started = true;
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    nativeProbe.runOwnerProbe(context.filesDir).then((value: string) => {
      this.result = value;
    }).catch(() => { this.result = 'FAIL: native probe rejected'; });
  }
  build() {
    Column() {
      Text('Core ownership probe')
      Text(this.result).id('ownerProbeResult')
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
