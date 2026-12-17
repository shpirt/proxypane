import { abilityDelegatorRegistry, Driver, Rect } from '@kit.TestKit';
import { fileIo } from '@kit.CoreFileKit';
import { required } from './Actions';
import { pending } from './Pending';

class Trace {
  areas: Rect[] = [];
  times: number[] = [];
  phases: string[] = [];
}

export async function visualMode(driver: Driver): Promise<void> {
  const cache = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  const trace = new Trace();
  await required(driver, 'home-policy-groups-row');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Unstable home');
  for (const id of ['connect-btn', 'home-app-proxy-card', 'home-profile-row']) {
    trace.areas.push(await (await required(driver, id)).getBounds());
  }
  const sample = async (phase: string, count: number): Promise<void> => {
    for (let i = 0; i < count; i++) {
      const path = cache + '/visual-' + trace.times.length + '.png';
      if (!await driver.screenCapture(path)) throw new Error('Frame missing');
      trace.times.push(Date.now());
      trace.phases.push(phase);
    }
  };
  await sample('before', 3);
  await pending(driver, 'ui-policy', 'mode-global-btn', async (): Promise<void> => {
    await sample('pending', 6);
  });
  await required(driver, 'home-global-exit-row');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Unstable global mode');
  await sample('after', 3);
  const file = fileIo.openSync(cache + '/visual.json',
    fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
  try {
    fileIo.writeSync(file.fd, JSON.stringify(trace));
  } finally {
    fileIo.closeSync(file);
  }
}
