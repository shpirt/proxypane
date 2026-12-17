import { adaptive } from './Adaptive';
import { visualMode } from './Visual';
import { filter, settings, apps, capacity, catalog } from './Settings';
import { visualLogs, connections, keyboardEmpty, keyboardLong, processLogs } from './Monitoring';
import { blocked, rapid } from './Pending';
import { abilityDelegatorRegistry, Driver, ON } from '@kit.TestKit';
import { describe, expect, it } from '@ohos/hypium';
import { launch, nodes, required } from './Actions';
import { checkGrid } from './Grid';
import { withProfile } from './Profiles';
import { modes, profiles, reorder } from './Offline';

async function offline(scenario: (driver: Driver) => Promise<void>): Promise<void> {
  const initial = await launch();
  await required(initial, 'home-import-local-btn');
  await withProfile(async (): Promise<void> => {
    const driver = await launch();
    await required(driver, 'home-status-card');
    try {
      const width = abilityDelegatorRegistry.getArguments().parameters['-s width'];
      if (width && AppStorage.get<string>('ui-width') !== width) throw new Error('Wrong window breakpoint');
      await scenario(driver);
    } catch (error) {
      await driver.screenCapture(abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir + '/pp-failure.png');
      throw error as Error;
    }
  });
}

export default function suite(): void {
  describe('ProxyPane', () => {
    it('Home', 0, async () => {
      const probe = abilityDelegatorRegistry.getArguments().parameters['-s probe'];
      const driver = await launch();
      const id = probe === 'missing' ? 'missing-control' : 'home-import-local-btn';
      if (!await driver.waitForComponent(ON.id(id), 5000)) throw new Error('Missing ' + id);
      expect(probe === 'assert').assertFalse();
    });

    it('N01', 0, async () => {
      await offline(async (driver: Driver): Promise<void> => {
        await nodes(driver);
        await checkGrid(driver);
      });
    });
    it('N02', 0, async () => { await offline(reorder); });
    it('P01', 0, async () => { await offline(profiles); });
    it('H02', 0, async () => { await offline(blocked); });
    it('N03', 0, async () => { await offline(rapid); });
    it('N04', 0, async () => {
      AppStorage.setOrCreate('ui-filter', true);
      try {
        await offline(filter);
      } finally {
        AppStorage.setOrCreate('ui-filter', false);
      }
    });
    it('S01', 0, async () => { await offline(settings); });
    it('A01', 0, async () => { await offline(apps); });
    it('A01Capacity', 0, async () => {
      AppStorage.setOrCreate('ui-capacity', true);
      try {
        await offline(capacity);
      } finally {
        AppStorage.setOrCreate('ui-capacity', false);
      }
    });
    it('A02', 0, async () => { await offline(catalog); });
    it('C01', 0, async () => {
      AppStorage.setOrCreate('ui-connections', true);
      try {
        await offline(connections);
      } finally {
        AppStorage.setOrCreate('ui-connections', false);
      }
    });
    it('L01Empty', 0, async () => { await offline(keyboardEmpty); });
    it('L01Long', 0, async () => {
      AppStorage.setOrCreate('ui-long', true);
      try {
        await offline(keyboardLong);
      } finally {
        AppStorage.setOrCreate('ui-long', false);
      }
    });
    it('L02', 0, async () => {
      AppStorage.setOrCreate('ui-long', true);
      try {
        await offline(processLogs);
      } finally {
        AppStorage.setOrCreate('ui-long', false);
      }
    });
    it('V02', 0, async () => { await offline(adaptive); });
    it('V01Logs', 0, async () => {
      AppStorage.setOrCreate('ui-long', true);
      try {
        await offline(visualLogs);
      } finally {
        AppStorage.setOrCreate('ui-long', false);
      }
    });
    it('V01', 0, async () => { await offline(visualMode); });
    it('H01', 0, async () => { await offline(modes); });
  });
}
