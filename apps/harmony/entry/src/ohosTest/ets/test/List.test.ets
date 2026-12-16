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
    await scenario(driver);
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
    it('H01', 0, async () => { await offline(modes); });
  });
}
