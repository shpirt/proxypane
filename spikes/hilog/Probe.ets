import { hilog } from '@kit.PerformanceAnalysisKit';
import { fileIo } from '@kit.CoreFileKit';
import bridge from 'libproxypane.so';

@Entry
@ComponentV2
struct Index {
  @Local result: string = '检测中';
  @Local busy: boolean = false;
  private begin: number = 0;
  private timer: number = -1;

  aboutToDisappear(): void {
    if (this.timer >= 0) clearTimeout(this.timer);
    if (this.busy) this.restore();
  }

  private restore(): void {
    this.timer = -1;
    this.busy = false;
    try {
      hilog.setOutputType(hilog.OutputType.DEFAULT);
      hilog.warn(0xD402, 'PPOutside', 'AFTER%{public}s', this.begin.toString());
    } catch (_) {
      this.result += '\n输出恢复失败';
    }
  }

  aboutToAppear(): void {
    this.run();
  }

  private run(): void {
    if (this.busy) return;
    this.busy = true;
    this.begin = Date.now();
    this.result = '本轮 ' + this.begin.toString();
    try {
      hilog.warn(0xD402, 'PPOutside', 'BEFORE%{public}s', this.begin.toString());
      hilog.setOutputTypeByDomainID(hilog.OutputType.PRIVATE_SANDBOX_ONLY, [0xD401, 0xD405], false);
      for (let i = 0; i < 3; i++) {
        if (i === 1) hilog.setLogLevel(hilog.LogLevel.INFO, hilog.PreferStrategy.PREFER_CLOSE_LOG);
        if (i === 2) hilog.setLogLevel(hilog.LogLevel.INFO, hilog.PreferStrategy.PREFER_OPEN_LOG);
        const tag = 'PP016' + i.toString();
        this.result += '\n' + ['初始', 'CLOSE', 'OPEN'][i] + '  D/I/W  ' +
          [hilog.LogLevel.DEBUG, hilog.LogLevel.INFO, hilog.LogLevel.WARN].map((level: hilog.LogLevel): string =>
            hilog.isLoggable(0xD401, tag, level) ? '1' : '0').join('');
        const code = i.toString() + '_' + this.begin.toString();
        hilog.debug(0xD401, tag, 'ARKD%{public}s', code);
        hilog.info(0xD401, tag, 'ARKI%{public}s', code);
        hilog.warn(0xD401, tag, 'ARKW%{public}s', code);
        hilog.warn(0xD402, 'PPOutside', 'OUTW%{public}s', code);
        this.result += '  N ' + bridge.logProbe(code);
      }
      this.timer = setTimeout((): void => {
        try {
          hilog.flush();
        } catch (_) {
          this.result += '\n刷新失败';
        }
        this.timer = setTimeout((): void => {
          this.inspect();
          this.restore();
        }, 1600);
      }, 1200);
    } catch (_) {
      this.result += '\n设置失败';
      this.restore();
    }
  }

  private inspect(): void {
    try {
      const files = hilog.getLogFile(300);
      if (files.length > 8) throw new Error('probe_too_many_files');

      let text: string = '';
      let size = 0;
      for (const path of files) {
        const local = path.startsWith('/') ? path : hilog.getOutputDir() + '/' + path;

        const expected = fileIo.statSync(local).size;
        if (expected >= 65536) throw new Error('probe_file_too_large');
        size += expected;
        const file = fileIo.openSync(local, fileIo.OpenMode.READ_ONLY);
        try {
          const bytes = new ArrayBuffer(65536);
          const count = fileIo.readSync(file.fd, bytes);
          const view = new Uint8Array(bytes);
          if (count !== expected || fileIo.statSync(file.fd).size !== expected) {
            throw new Error('probe_file_changed');
          }

          for (let pos = 0; pos < count; pos++) {
            if (view[pos] >= 32 && view[pos] < 127) text += String.fromCharCode(view[pos]);
          }
        } finally {
          fileIo.closeSync(file);
        }
      }
      this.result += '\n沙箱 ' + files.length.toString() + ' 文件 / ' + size.toString() + ' B';
      for (let i = 0; i < 3; i++) {
        const key = i.toString() + '_' + this.begin.toString();
        this.result += '\n' + ['初始', 'CLOSE', 'OPEN'][i] + '  A ' +
          ['ARKD', 'ARKI', 'ARKW'].map((kind: string): string => text.includes(kind + key) ? '1' : '0').join('') +
          '  N ' + (text.includes('NAT' + key) ? '1' : '0') + '  外 ' + (text.includes('OUTW' + key) ? '1' : '0');
      }
    } catch (_) {
      this.result += '\n读取不完整、文件超过 8 个或单文件达到 64 KiB，请用空白隔离包复测';
    }
  }

  build() {
    Column({ space: 16 }) {
      Text('ProxyPane · 日志自检').fontSize(22).fontWeight(FontWeight.Bold)
      Text(this.result).fontSize(16).lineHeight(25).id('sandbox-result')
      Text('上半部为打印许可，下半部为文件实读。\nA 为 ArkTS，N 为 Native，外为对照域。').fontSize(13)
      Button('再次检测（初始等级以冷启动为准）').enabled(!this.busy).onClick((): void => this.run())
    }.width('100%').height('100%').justifyContent(FlexAlign.Center)
  }
}
