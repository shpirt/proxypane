import { hilog } from '@kit.PerformanceAnalysisKit';
import { taskpool } from '@kit.ArkTS';
import probe from 'libnativeprobe.so';

@Concurrent
function validate(root: string): string {
  return probe.run(root);
}

@Entry
@Component
struct Index {
  @State status: string = 'Running';

  aboutToAppear(): void {
    const ctx = this.getUIContext().getHostContext();
    if (!ctx) return;
    taskpool.execute(validate, ctx.cacheDir).then((value: Object) => {
      this.status = value as string;
      hilog.info(0, 'PPValidate', '%{public}s', this.status);
    }).catch(() => {
      this.status = 'worker-error';
      hilog.error(0, 'PPValidate', 'worker-error');
    });
  }

  build() {
    Column({ space: 20 }) {
      Text('M4-E · mihomo')
      Text(this.status)
    }.width('100%').height('100%').padding(30).justifyContent(FlexAlign.Center)
  }
}
