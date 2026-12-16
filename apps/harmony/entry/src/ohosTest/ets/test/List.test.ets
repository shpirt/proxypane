import { checkGrid } from './Grid';
import { abilityDelegatorRegistry, Driver, ON } from '@kit.TestKit';
import { describe, expect, it } from '@ohos/hypium';
import { withProfile } from './Profiles';

async function launch(): Promise<Driver> {
  const args = abilityDelegatorRegistry.getArguments();
  if (args.bundleName !== 'com.shpirt.proxypane.uitest') throw new Error('Unexpected bundle');
  await abilityDelegatorRegistry.getAbilityDelegator().startAbility({
    bundleName: args.bundleName, abilityName: 'EntryAbility'
  });
  const driver = Driver.create();
  if (!driver) throw new Error('No UITest driver');
  return driver;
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
      const initial = await launch();
      if (!await initial.waitForComponent(ON.id('home-import-local-btn'), 5000)) throw new Error('Expected empty');
      await withProfile(async (): Promise<void> => {
        const driver = await launch();
        if (!await driver.waitForComponent(ON.id('home-status-card'), 5000)) throw new Error('No profile');
        const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
        const label = ctx.resourceManager.getStringByNameSync('nodes');
        await (await driver.findComponent(ON.text(label).within(ON.id('hdsTabs')))).click();
        if (!await driver.waitForComponent(ON.id('toggle-group-0'), 3000)) throw new Error('No group');
        if (!await driver.findComponent(ON.id('node-0-0'))) {
          await (await driver.findComponent(ON.id('toggle-group-0'))).click();
        }
        await checkGrid(driver);
      });
    });
  });
}
