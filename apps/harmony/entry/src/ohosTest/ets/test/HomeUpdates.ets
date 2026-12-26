import { abilityDelegatorRegistry, Driver, ON } from '@kit.TestKit';
import { appLabel, inside, reopenDuringExit, required, restart, tab, tap } from './Actions';
import { bounds, gone, openSetting } from './Checks';

async function publish(phase: string): Promise<void> {
  const entry = await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility();
  entry.context.eventHub.emit('ui-home-sample', phase);
}

async function traffic(driver: Driver, uptime: string, rx: string, tx: string,
  downloaded: string, uploaded: string): Promise<void> {
  const card = 'home-status-card';
  await inside(driver, card, uptime);
  await inside(driver, card, rx);
  await inside(driver, card, tx);
  const total = await appLabel('session_bytes');
  await inside(driver, card, total.replace('{0}', downloaded));
  await inside(driver, card, total.replace('{0}', uploaded));
}

export async function homeUpdates(driver: Driver): Promise<void> {
  await required(driver, 'connect-btn');
  await inside(driver, 'home-profile-row', 'UI-A');
  await tap(driver, 'home-profile-row');
  await inside(driver, 'switch-profile-item-0', 'UI-A');
  await reopenDuringExit(driver, 'profile', 'switch-profile-item-0');
  await inside(driver, 'switch-profile-item-0', 'UI-A');
  await tap(driver, 'profile-form-cancel-btn');
  await gone(driver, 'switch-profile-item-0');
  await publish('first');
  await required(driver, 'disconnect-btn');
  await traffic(driver, '00:00:03', '12 KB/s', '4 KB/s', '36 KB', '12 KB');
  await publish('tick');
  await traffic(driver, '00:00:04', '19 KB/s', '7 KB/s', '55 KB', '19 KB');
  const status = await bounds(driver, 'home-status-card');
  const next = await bounds(driver, 'home-policy-groups-row');
  for (const phase of ['mismatch', 'refreshing', 'mismatch']) {
    await publish(phase);
    if (!await driver.waitForComponent(ON.id('home-reconnect-btn').enabled(phase !== 'refreshing'), 3000)) {
      throw new Error('Unexpected reconnect availability during ' + phase);
    }
    if (!await driver.findComponent(ON.id('disconnect-btn').enabled(true))) throw new Error('Disconnect blocked');
    await inside(driver, 'home-profile-row', 'UI-B');
    if ((await bounds(driver, 'home-status-card')).bottom !== status.bottom ||
      (await bounds(driver, 'home-policy-groups-row')).top !== next.top) {
      throw new Error('Reconnect notice moved the home controls');
    }
  }
  await publish('unavailable');
  await gone(driver, 'home-reconnect-btn');
  await inside(driver, 'home-profile-row', 'UI-A');
  await inside(driver, 'home-status-card', '00:00:05');
  if ((await bounds(driver, 'home-status-card')).bottom !== status.bottom ||
    (await bounds(driver, 'home-policy-groups-row')).top !== next.top) {
    throw new Error('Clearing the reconnect notice moved the home controls');
  }
  const blank = (await appLabel('session_bytes')).replace('{0}', '—');
  for (const text of ['—', blank]) {
    if ((await driver.findComponents(ON.text(text).within(ON.id('home-status-card')))).length !== 2) {
      throw new Error('Stale traffic after sample loss');
    }
  }
  await publish('offline');
  await required(driver, 'connect-btn');
  await gone(driver, 'uptime-text');
  await gone(driver, 'disconnect-btn');

  // The pages fixture keeps language in this process only. Exercise the real settings event.
  const original = await appLabel('home');
  const english = original !== 'Home';
  await openSetting(driver, 'language');
  await tap(driver, english ? 'language-en' : 'language-zh-Hans');
  await inside(driver, 'hdsTabs', english ? 'Home' : '首页');
  await tab(driver, 'home');
  await inside(driver, 'home-profile-row', 'UI-A');
  await restart(driver);
  await inside(driver, 'hdsTabs', english ? 'Home' : '首页');
  await openSetting(driver, 'language');
  await tap(driver, 'language-system');
  await inside(driver, 'hdsTabs', original);
  await tab(driver, 'home');
  await required(driver, 'connect-btn');
}
