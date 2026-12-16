import { abilityDelegatorRegistry, Component, Driver, ON } from '@kit.TestKit';

export async function launch(): Promise<Driver> {
  const args = abilityDelegatorRegistry.getArguments();
  if (args.bundleName !== 'com.shpirt.proxypane.uitest') throw new Error('Unexpected bundle');
  await abilityDelegatorRegistry.getAbilityDelegator().startAbility({
    bundleName: args.bundleName, abilityName: 'EntryAbility'
  });
  const driver = Driver.create();
  if (!driver) throw new Error('No UITest driver');
  return driver;
}

export async function required(driver: Driver, id: string): Promise<Component> {
  const item = await driver.waitForComponent(ON.id(id), 5000);
  if (!item) throw new Error('Missing ' + id);
  return item;
}

export async function tap(driver: Driver, id: string): Promise<void> {
  await (await required(driver, id)).click();
}

export async function tab(driver: Driver, key: string): Promise<void> {
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  const label = ctx.resourceManager.getStringByNameSync(key);
  const item = await driver.waitForComponent(ON.text(label).within(ON.id('hdsTabs')), 3000);
  if (!item) throw new Error('Missing tab ' + key);
  await item.click();
}

export async function nodes(driver: Driver): Promise<void> {
  await tab(driver, 'nodes');
  await required(driver, 'toggle-group-0');
  if (!await driver.findComponent(ON.id('node-0-0'))) await tap(driver, 'toggle-group-0');
  await required(driver, 'node-0-0');
}

export async function inside(driver: Driver, id: string, text: string): Promise<void> {
  if (!await driver.waitForComponent(ON.text(text).within(ON.id(id)), 3000)) {
    throw new Error('Missing ' + text + ' in ' + id);
  }
}

export async function restart(driver: Driver): Promise<void> {
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  await ctx.terminateSelf();
  await launch();
  await required(driver, 'home-status-card');
}
