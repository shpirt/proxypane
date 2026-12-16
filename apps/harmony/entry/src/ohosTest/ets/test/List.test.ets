import { abilityDelegatorRegistry, Driver, ON } from '@kit.TestKit';
import { describe, expect, it } from '@ohos/hypium';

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
  });
}
