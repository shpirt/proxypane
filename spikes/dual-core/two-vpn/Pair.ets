import { fileIo as fs } from '@kit.CoreFileKit';
import { vpnExtension } from '@kit.NetworkKit';
import { process } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { BusinessError } from '@kit.BasicServicesKit';

export const FIRST = 'ProbeVpnAbility';
export const SECOND = 'SecondVpnAbility';
const BUNDLE = 'com.example.proxypane.vpnspike';

export function record(event: string): void {
  hilog.info(0, 'PPPair', 'pid=%{public}d %{public}s', process.pid, event);
}

export function waitMs(ms: number): Promise<void> {
  return new Promise<void>((resolve: () => void) => { setTimeout(resolve, ms); });
}

export async function request(name: string, start: boolean): Promise<void> {
  const action = (start ? 'start ' : 'stop ') + name;
  record(action);
  try {
    if (start) {
      await vpnExtension.startVpnExtensionAbility({ bundleName: BUNDLE, abilityName: name });
    } else {
      await vpnExtension.stopVpnExtensionAbility({ bundleName: BUNDLE, abilityName: name });
    }
    record(action + ' resolved');
  } catch (e) {
    record(action + ' error=' + (e as BusinessError).code);
  }
}

export function put(path: string, value: string): void {
  const file = fs.openSync(path + '.tmp', fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
  try {
    if (fs.writeSync(file.fd, value) !== value.length) throw new Error('short write');
  } finally {
    fs.closeSync(file);
  }
  fs.renameSync(path + '.tmp', path);
}
