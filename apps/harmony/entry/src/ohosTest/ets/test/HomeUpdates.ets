import { abilityDelegatorRegistry, Driver, MatchPattern, ON } from '@kit.TestKit';
import { window } from '@kit.ArkUI';
import { appLabel, captureFeedback, inside, reopenDuringExit, required, restart, tab, tap } from './Actions';
import { bounds, gone, keyboard, openSetting } from './Checks';

async function publish(phase: string): Promise<void> {
  const entry = await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility();
  entry.context.eventHub.emit('ui-home-sample', phase);
}

async function checkBusyCard(driver: Driver, phase: 'starting' | 'stopping'): Promise<void> {
  const id = 'home-profile-row';
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  const ui = (await window.getLastWindow(ctx)).getUIContext();
  const node = ui.getFrameNodeById(id)?.getUniqueId();
  const before = await bounds(driver, id);
  await publish(phase);
  const card = await driver.waitForComponent(ON.id(id).enabled(false), 3000);
  if (!card) throw new Error('Profile card still enabled during ' + phase);
  await inside(driver, id, await appLabel(phase === 'starting' ? 'selected_profile' : 'current_profile'));
  await inside(driver, id, phase === 'starting' ? 'UI-A' : 'UI-B');
  if (node === undefined || node !== ui.getFrameNodeById(id)?.getUniqueId()) {
    throw new Error('Profile card replaced during ' + phase);
  }
  const after = await card.getBounds();
  if (Math.abs((after.bottom - after.top) - (before.bottom - before.top)) > 1) {
    throw new Error('Profile card resized during ' + phase);
  }
  await captureFeedback(driver, 'home-' + phase);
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

async function reopenSubscription(driver: Driver): Promise<void> {
  await tab(driver, 'profiles');
  await tap(driver, 'profiles-add-btn');
  await tap(driver, 'add-menu-subscription');
  const name = 'sheet-sub-name-input';
  const url = 'sheet-sub-url-input';
  await (await required(driver, name)).inputText('Discarded', { paste: true });
  await (await required(driver, url)).inputText('invalid', { paste: true });
  await tap(driver, 'sheet-add-sub-btn');
  await required(driver, 'add-sheet-error');
  await driver.pressBack();
  await keyboard(driver, false);
  await reopenDuringExit(driver, 'profile', url);
  await gone(driver, 'add-sheet-error');
  if (await (await required(driver, name)).getText() || await (await required(driver, url)).getText() ||
    await (await required(driver, 'sheet-add-sub-btn')).isEnabled()) {
    throw new Error('Reopened subscription retained an old draft');
  }
  await tap(driver, 'profile-form-cancel-btn');
  await gone(driver, url);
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
  await checkBusyCard(driver, 'starting');
  await publish('first');
  await required(driver, 'disconnect-btn');
  await inside(driver, 'home-profile-row', await appLabel('current_profile'));
  await traffic(driver, '00:00:03', '12 KB/s', '4 KB/s', '36 KB', '12 KB');
  await publish('tick');
  await traffic(driver, '00:00:04', '19 KB/s', '7 KB/s', '55 KB', '19 KB');
  const status = await bounds(driver, 'home-status-card');
  const next = await bounds(driver, 'home-policy-groups-row');
  await publish('mismatch');
  await inside(driver, 'home-profile-row', 'UI-B');
  const quota = ON.text('321 B', MatchPattern.CONTAINS).within(ON.id('home-profile-row'));
  if (!await driver.waitForComponent(quota, 3000)) throw new Error('Missing running quota');
  await traffic(driver, '00:00:04', '19 KB/s', '7 KB/s', '55 KB', '19 KB');
  if (await driver.findComponent(ON.id('home-reconnect-btn')) || await driver.findComponent(ON.id('error-banner')) ||
    !await driver.findComponent(ON.id('disconnect-btn').enabled(true)) ||
    (await bounds(driver, 'home-status-card')).bottom !== status.bottom ||
    (await bounds(driver, 'home-policy-groups-row')).top !== next.top) {
    throw new Error('Profile mismatch changed the home controls');
  }
  await captureFeedback(driver, 'home-mismatch');
  await publish('revision');
  await inside(driver, 'home-status-card', '00:00:06');
  await inside(driver, 'home-profile-row', 'UI-B');
  const latest = ON.text('654 B', MatchPattern.CONTAINS).within(ON.id('home-profile-row'));
  if (!await driver.waitForComponent(latest, 3000) || await driver.findComponent(quota)) {
    throw new Error('Home did not update the subscription quota for the same profile');
  }
  await publish('mismatch');
  if (!await driver.waitForComponent(quota, 3000)) throw new Error('Quota not restored for matching revision');
  await tap(driver, 'home-profile-row');
  await inside(driver, 'switch-profile-item-1', await appLabel('in_use'));
  await inside(driver, 'switch-profile-item-0', await appLabel('profile_not_applied'));
  for (const phase of ['refreshing', 'mismatch']) {
    await publish(phase);
    if (!await driver.waitForComponent(ON.id('switch-profile-item-0').enabled(phase !== 'refreshing'), 3000)) {
      throw new Error('Unexpected retry availability during ' + phase);
    }
  }
  await tap(driver, 'profile-form-cancel-btn');
  await gone(driver, 'switch-profile-item-0');
  await publish('syncing');
  await inside(driver, 'home-profile-row', await appLabel('profile_confirming'));
  if (await driver.findComponent(quota) || await driver.findComponent(ON.text('UI-A').within(ON.id('home-profile-row'))) ||
    await driver.findComponent(ON.text('UI-B').within(ON.id('home-profile-row')))) {
    throw new Error('Unknown session displayed unconfirmed profile data');
  }
  await captureFeedback(driver, 'home-confirming');
  await publish('unavailable');
  await inside(driver, 'home-profile-row', 'UI-A');
  await inside(driver, 'home-status-card', '00:00:05');
  if ((await bounds(driver, 'home-status-card')).bottom !== status.bottom ||
    (await bounds(driver, 'home-policy-groups-row')).top !== next.top) {
    throw new Error('Restoring the running profile moved the home controls');
  }
  const blank = (await appLabel('session_bytes')).replace('{0}', '—');
  for (const text of ['—', blank]) {
    if ((await driver.findComponents(ON.text(text).within(ON.id('home-status-card')))).length !== 2) {
      throw new Error('Stale traffic after sample loss');
    }
  }
  await publish('mismatch');
  if (!await driver.waitForComponent(quota, 3000)) throw new Error('Missing quota before stop');
  await checkBusyCard(driver, 'stopping');
  if (!await driver.findComponent(quota)) throw new Error('Lost running quota during stop');
  await publish('ended');
  await inside(driver, 'home-status-card', await appLabel('cause_unknown'));
  if (await driver.findComponent(ON.id('home-view-logs-btn')) ||
    !await driver.findComponent(ON.id('connect-btn').enabled(true))) {
    throw new Error('Unexpected recovery actions after service exit');
  }
  await publish('offline');
  await gone(driver, 'error-banner');
  await required(driver, 'connect-btn');
  await inside(driver, 'home-profile-row', await appLabel('selected_profile'));
  await gone(driver, 'uptime-text');
  await gone(driver, 'disconnect-btn');

  await reopenSubscription(driver);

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
