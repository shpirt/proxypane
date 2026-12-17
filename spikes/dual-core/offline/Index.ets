import { childProcessManager, common } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import probe from 'libnativeprobe.so';

@Entry
@Component
struct Index {
  @State status: string = 'Idle';

  aboutToAppear(): void {
    this.run().catch((e: BusinessError) => { this.report('error=' + e.code); });
  }

  private report(value: string): void {
    this.status = value;
    hilog.info(0, 'PPOffline', '%{public}s', value);
  }

  private async run(): Promise<void> {
    if (!probe.run(0)) { this.report('UI FAIL'); return; }
    this.report('native=' + childProcessManager.isNativeChildProcessSupported() +
      ' ark=' + childProcessManager.isArkChildProcessSupported());
    const ctx = this.getUIContext().getHostContext() as common.UIAbilityContext;
    // Intentionally call even on unsupported devices to record the actual platform error.
    try {
      const pid = await childProcessManager.startNativeChildProcess('libnativeprobe.so:CheckOffline',
        { entryParams: ctx.cacheDir });
      this.report('started pid=' + pid);
    } finally {
      if (!probe.run(0)) this.report('UI FAIL');
    }
  }

  build() {
    Column({ space: 12 }) {
      Text('ProxyPane · M4-C').fontSize(24)
      Text(this.status)
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
