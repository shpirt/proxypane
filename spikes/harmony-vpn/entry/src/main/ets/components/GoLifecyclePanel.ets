import probe, { GoSessionSnapshot } from 'libnativeprobe.so';

@Component
export struct GoLifecyclePanel {
  @State private running: boolean = false;
  @State private report: string = 'Go lifecycle: NOT RUN';
  private session: number = 0;
  private disposed: boolean = false;

  aboutToAppear(): void { this.disposed = false; }
  aboutToDisappear(): void {
    this.disposed = true;
    if (this.session > 0) {
      try {
        probe.goSessionStop(this.session).catch((error: Error) => { this.report += `\npage cleanup: ${error.message}`; });
      } catch (error) { this.report += `\npage cleanup: ${(error as Error).message}`; }
    }
  }
  private delay(ms: number): Promise<void> {
    return new Promise<void>((resolve) => { setTimeout(resolve, ms); });
  }
  private async run(congestion: boolean = false): Promise<void> {
    if (this.running) { return; }
    this.running = true;
    this.report = 'Go lifecycle: running';
    let count: number = 0;
    let badSequence: number = 0;
    let badChecksum: number = 0;
    let late: number = 0;
    let busyRejected: number = 0;
    let staleRejected: number = 0;
    let duplicateMatched: number = 0;
    let previous: number = 0;
    let completed: number = 0;
    let cleanupErrors: number = 0;
    let unexpectedErrors: number = 0;
    let exceptionCallbacks: number = 0;
    let queueFull: number = 0;
    let rows: string = '';
    let first: string = '';
    let last: string = '';
    try {
      for (let round: number = 0; round < 10 && !this.disposed; round++) {
        let sequence: number = 0;
        let stopped: boolean = false;
        this.session = probe.goSessionStart((id: number, seq: number, checksum: number): void => {
          if (stopped) { late++; }
          if (id !== this.session || seq <= sequence) { badSequence++; }
          let expected: number = 0;
          for (let i: number = 0; i < 32768; i++) { expected += ((i + seq) % 256) * ((i % 251) + 1); }
          if (checksum !== expected) { badChecksum++; }
          sequence = seq;
          count++;
          if (congestion && round === 1 && seq === 1) {
            // Deliberately stall this test callback once, targeting 400 ms,
            // so the independent producer can fill the bounded TSFN queue.
            // This is fault injection, never a production callback strategy.
            const deadline: number = Date.now() + 400;
            while (Date.now() < deadline) {}
          }
          if (round === 9) { exceptionCallbacks++; throw new Error('Deliberate probe callback exception'); }
        });
        try { probe.goSessionStart((): void => {}); } catch (error) { if ((error as Error).message === 'Previous session has not stopped') { busyRejected++; } else { unexpectedErrors++; } }
        if (previous > 0) {
          try { await probe.goSessionStop(previous); } catch (error) { if ((error as Error).message === 'Unknown or stale session ID') { staleRejected++; } else { unexpectedErrors++; } }
        }
        // Round zero deliberately cancels before the first 20 ms tick.
        if (round > 0) { await this.delay(congestion && round === 1 ? 800 : 240); }
        last = await probe.goSessionStop(this.session);
        stopped = true;
        if (round > 0 && sequence === 0) { unexpectedErrors++; }
        const stats: GoSessionSnapshot = JSON.parse(last) as GoSessionSnapshot;
        queueFull += stats.queueFull ?? 0;
        if (congestion && round === 1 && (stats.queueFull ?? 0) === 0) { unexpectedErrors++; }
        if ((stats.queueFull ?? 0) > (stats.dropped ?? 0) || stats.callbackErrors !== (round === 9 ? 1 : 0)) { unexpectedErrors++; }
        if (stats.activeWorkers !== 0 || stats.callbackQueueReleased !== true || stats.state !== 'stopped' || stats.reverseErrors !== 0 || (round > 0 && (stats.reverseCallbacks ?? 0) === 0) || stats.produced !== (stats.delivered ?? 0) + (stats.dropped ?? 0)) { cleanupErrors++; }
        rows += `\nr${round + 1}:seen=${sequence},p=${stats.produced},d=${stats.delivered},drop=${stats.dropped},full=${stats.queueFull},err=${stats.callbackErrors},workers=${stats.activeWorkers},queue=${stats.callbackQueueReleased},reverse=${stats.reverseCallbacks},reverseErrors=${stats.reverseErrors}`;
        if (round === 0) { first = last; }
        const again: string = await probe.goSessionStop(this.session);
        if (again === last) { duplicateMatched++; }
        const atStop: number = count;
        await this.delay(80);
        if (count !== atStop) { late += count - atStop; }
        if (probe.goSessionSnapshot() !== last) { cleanupErrors++; }
        previous = this.session;
        this.session = 0;
        completed++;
        this.report = `rounds=${completed}/10 callbacks=${count} sequenceErrors=${badSequence} checksumErrors=${badChecksum} afterStop=${late}`;
      }
      this.report += `\nbusyRejected=${busyRejected} staleRejected=${staleRejected} duplicateMatched=${duplicateMatched} cleanupErrors=${cleanupErrors} unexpectedErrors=${unexpectedErrors} exceptionCallbacks=${exceptionCallbacks} queueFull=${queueFull}${rows}\nimmediate=${first}\nlast=${last}\ncurrent=${probe.goSessionSnapshot()}`;
    } catch (error) {
      this.report += `\nERROR: ${String(error)}`;
      if (this.session > 0) {
        try { await probe.goSessionStop(this.session); } catch (stopError) { this.report += `\ncleanup: ${String(stopError)}`; }
      }
    } finally { this.running = false; }
  }
  build() {
    Column({ space: 8 }) {
      Button('Run Go lifecycle (10 rounds)')
        .id('goLifecycleRun')
        .enabled(!this.running)
        .onClick(() => { this.run(); })
      Button('Run bounded queue congestion (10 rounds)')
        .id('goCongestionRun')
        .enabled(!this.running)
        .onClick(() => { this.run(true); })
      Button('Read current Go snapshot')
        .id('goLifecycleSnapshot')
        .enabled(!this.running)
        .onClick(() => {
          try { this.report = probe.goSessionSnapshot(); }
          catch (error) { this.report = `Snapshot error: ${String(error)}`; }
        })
      Text(this.report).id('goLifecycleResult').fontSize(12).width('100%')
    }.width('100%')
  }
}
