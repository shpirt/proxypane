import probe from 'libnativeprobe.so';

@Entry
@Component
struct Index {
  @State private started: boolean = false;
  @State private result: string = 'NOT RUN';

  private async check(): Promise<void> {
    if (this.started) { return; }
    this.started = true;
    this.result = 'RUNNING';
    try {
      const value: number = await probe.checkFixture();
      this.result = `RETURNED: ${value}`;
    } catch (error) {
      this.result = `ERROR: ${String(error)}`;
    }
  }

  build() {
    Column({ space: 16 }) {
      Text('sing-box load probe').fontSize(24)
      Text('Fixed configuration check; no VPN or proxy traffic.').fontSize(16)
      Text('One call per process; return value does not verify resource cleanup.').fontSize(14)
      Button('Check fixed configuration').id('singbox-check')
        .enabled(!this.started).onClick(() => { this.check(); })
      Text(this.result).id('singbox-result').fontSize(18)
    }.width('100%').height('100%').justifyContent(FlexAlign.Center).padding(24)
  }
}
