import { settingsSignals } from './SettingsSignals';
import { uiSignals } from './UiSignals';
import { i18n } from '@kit.LocalizationKit';
import { resolveLanguage } from '@proxypane/contract';
import { abilityDelegatorRegistry, Component, Driver, ON } from '@kit.TestKit';

export async function captureFeedback(driver: Driver, name: string): Promise<void> {
  // The native navigation transition can outlast the first idle signal.
  await driver.delayMs(450);
  await driver.waitForIdle(350, 2000);
  const cache = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  const token = abilityDelegatorRegistry.getArguments().parameters['-s evidence'];
  const prefix = token && /^[a-f0-9]{24}$/.test(token) ? token + '-' : '';
  if (!await driver.screenCapture(cache + '/' + prefix + name + '.png')) throw new Error('Missing feedback capture ' + name);
}

// The outgoing sheet can still match the same component IDs. Wait for the new appearance.
export async function reopenDuringExit(driver: Driver, key: string, child: string): Promise<void> {
  const signals = settingsSignals();
  try {
    const ready = Date.now() + 4000;
    while (signals.visibleSheet !== key) {
      if (Date.now() >= ready) throw new Error('Sheet did not appear: ' + key);
      await driver.delayMs(50);
    }
    signals.reopen = key;
    await driver.pressBack();
    const deadline = Date.now() + 4000;
    while (signals.reopen || signals.visibleSheet !== key) {
      if (Date.now() >= deadline) throw new Error('Sheet did not reopen: ' + key);
      await driver.delayMs(50);
    }
    await required(driver, child);
  } finally {
    signals.reopen = '';
  }
}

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

// The application overrides its string reader without changing the system locale.
export async function appLabel(key: string): Promise<string> {
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  const config = ctx.resourceManager.getConfigurationSync();
  const preference = uiSignals().language;
  const languages = i18n.System.getPreferredLanguageList();
  config.locale = resolveLanguage(preference, languages.length ? languages : [i18n.System.getSystemLanguage()]);
  return ctx.resourceManager.getOverrideResourceManager(config).getStringByNameSync(key);
}

export async function tab(driver: Driver, key: string): Promise<void> {
  const label = await appLabel(key);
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

export async function terminateEntry(): Promise<void> {
  const delegator = abilityDelegatorRegistry.getAbilityDelegator();
  const entry = await delegator.getCurrentTopAbility();
  let destroyed = false;
  const monitor: abilityDelegatorRegistry.AbilityMonitor = {
    abilityName: 'EntryAbility',
    onAbilityDestroy: (ability): void => { if (ability === entry) destroyed = true; }
  };
  delegator.addAbilityMonitorSync(monitor);
  try {
    await entry.context.terminateSelf();
    const deadline = Date.now() + 5000;
    while (!destroyed) {
      if (Date.now() > deadline) throw new Error('Entry destruction timed out');
      await new Promise<void>((resolve) => { setTimeout(resolve, 50); });
    }
  } finally {
    delegator.removeAbilityMonitorSync(monitor);
  }
}

export async function restart(driver: Driver): Promise<void> {
  await terminateEntry();
  await launch();
  await required(driver, 'home-status-card');
}
