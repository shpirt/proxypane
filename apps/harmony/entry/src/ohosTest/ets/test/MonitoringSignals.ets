import { AppStorageV2 } from '@kit.ArkUI';

// Shared only by the UI suite and the injected pages fixture. No signal is persisted.
@ObservedV2
export class MonitoringSignals {
  connectionFailure: boolean = false;
  @Trace connections: boolean = false;
  @Trace longLogs: boolean = false;
  @Trace logCount: number = 120;
  @Trace publishedCount: number = 0;
  @Trace sampleStep: number = 0;
  @Trace closeId: string = '';
  @Trace toast: string = '';
  @Trace share: string = '';
}

export function monitoringSignals(): MonitoringSignals {
  const signals = AppStorageV2.connect(MonitoringSignals, 'ui-monitoring', () => new MonitoringSignals());
  if (!signals) throw new Error('Monitoring fixture storage unavailable');
  return signals;
}
