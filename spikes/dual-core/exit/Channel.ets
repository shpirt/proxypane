import { fileIo as fs } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { systemDateTime } from '@kit.BasicServicesKit';

export const BUNDLE = 'com.example.proxypane.vpnspike';
export const ABILITY = 'ProbeVpnAbility';

export function now(): number {
  return systemDateTime.getUptime(systemDateTime.TimeType.STARTUP);
}

export function log(text: string): void {
  hilog.info(0, 'PPExit', '%{public}d %{public}s', now(), text);
}

export function delay(ms: number): Promise<void> {
  return new Promise<void>((done: () => void) => { setTimeout(done, ms); });
}

// Two single-writer files in the probe sandbox. ASCII scalars only.
export function put(path: string, value: string): void {
  const file = fs.openSync(path + '.tmp', fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
  try {
    if (fs.writeSync(file.fd, value) !== value.length) throw new Error('short write');
  } finally {
    fs.closeSync(file);
  }
  fs.renameSync(path + '.tmp', path);
}

export function read(path: string): string {
  return fs.readTextSync(path, { length: 160 });
}
