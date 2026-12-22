import { window } from '@kit.ArkUI';
import { applyApplicationColorMode } from '../../../main/ets/theme/ThemeTokens';
import { abilityDelegatorRegistry, Driver, MatchPattern, ON } from '@kit.TestKit';
import { appLabel, required, tab, tap } from './Actions';
import { bounds } from './Checks';
import { selected } from './Offline';

async function geometry(driver: Driver): Promise<string> {
  const first = await bounds(driver, 'profile-quota-0');
  const second = await bounds(driver, 'profile-quota-1');
  if (first.left !== second.left || first.right !== second.right) throw new Error('Misaligned quota columns');
  const edges: number[] = [first.left, first.right, first.top, first.bottom, second.top, second.bottom];
  for (const id of ['profile-card-0', 'profile-card-1', 'profile-name-0', 'profile-name-1',
    'profile-refresh-1', 'profile-more-1']) {
    const rect = await bounds(driver, id);
    edges.push(rect.left, rect.top, rect.right, rect.bottom);
  }
  return edges.join(',');
}

async function selectionMarker(driver: Driver, index: number): Promise<void> {
  const marker = await bounds(driver, 'profile-indicator-' + index);
  const name = await bounds(driver, 'profile-name-' + index);
  const other = await bounds(driver, 'profile-name-' + (1 - index));
  if (marker.left >= marker.right || marker.right > name.left || marker.top >= name.bottom ||
    marker.bottom <= name.top || name.left !== other.left) throw new Error('Misaligned selection marker');
  if (await driver.findComponent(ON.id('profile-indicator-' + (1 - index)))) throw new Error('Stale selection');
}

async function subscriptionTitle(driver: Driver): Promise<void> {
  const name = await bounds(driver, 'profile-name-0');
  const refresh = await bounds(driver, 'profile-refresh-0');
  if (name.right > refresh.left || name.right <= name.left) throw new Error('Long title overlaps actions');
}

async function capture(driver: Driver, phase: string, baseline: string): Promise<void> {
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Unstable ' + phase);
  if (await geometry(driver) !== baseline) throw new Error('Profile layout moved ' + phase);
  if (await driver.findComponent(ON.text(await appLabel('in_use')))) throw new Error('Unexpected running label');
  const locked = phase === 'switching' || phase === 'reconnecting';
  for (const id of ['profile-select-0', 'profile-select-1']) {
    if (!await driver.findComponent(ON.id(id).enabled(!locked))) throw new Error('Selection lock ' + phase);
  }
  const cache = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  if (!await driver.screenCapture(cache + '/profile-' + phase + '.png')) throw new Error('Missing ' + phase);
}

export async function profileCards(driver: Driver): Promise<void> {
  await tab(driver, 'profiles');
  await selected(driver, 'profile-select-0', true);
  await selectionMarker(driver, 0);
  if (await driver.findComponent(ON.id('profiles-refresh-all-btn'))) throw new Error('Duplicate refresh');
  await required(driver, 'profile-refresh-1');
  const time = await (await required(driver, 'profile-time-1')).getText();
  if (!time.trim()) throw new Error('Missing update time');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Profiles still opening');
  const baseline = await geometry(driver);
  await tap(driver, 'profile-select-1');
  await selected(driver, 'profile-select-1', true);
  await selected(driver, 'profile-select-0', false);
  await selectionMarker(driver, 1);
  const entry = await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility();
  try {
    await capture(driver, 'normal', baseline);
    if (await driver.findComponent(ON.id('profile-pending-1'))) throw new Error('Pending while offline');
    await transition(driver, 'switching', 'profile_switching', baseline);
    await transition(driver, 'reconnecting', 'profile_reconnecting', baseline);
    entry.context.eventHub.emit('ui-profile-sample', 'a');
    const pending = ' · ' + await appLabel('profile_pending_reconnect');
    if (!await driver.waitForComponent(ON.id('profile-pending-1').text(pending), 3000)) {
      throw new Error('Missing reconnect label');
    }
    await capture(driver, 'pending', baseline);
    if (await driver.findComponent(ON.id('profile-time-1')) ||
      await driver.findComponent(ON.id('profile-pending-0'))) throw new Error('Incorrect pending target');
    entry.context.eventHub.emit('ui-profile-sample', 'b');
    if (!await driver.waitForComponent(ON.id('profile-time-1').text(time), 3000)) {
      throw new Error('Update time not restored');
    }
    await capture(driver, 'restored', baseline);
    if (await driver.findComponent(ON.id('profile-pending-1'))) throw new Error('Stale reconnect label');
    entry.context.eventHub.emit('ui-profile-sample', 'a');
    await required(driver, 'profile-pending-1');
  } finally {
    entry.context.eventHub.emit('ui-profile-sample', 'offline');
  }
  if (await (await required(driver, 'profile-time-1')).getText() !== time ||
    await geometry(driver) !== baseline) throw new Error('Disconnect did not restore the card');
  try {
    await transition(driver, 'failed', 'profile_switch_failed', baseline);
    await tap(driver, 'profile-recover-home');
    await required(driver, 'home-status-card');
  } finally {
    entry.context.eventHub.emit('ui-profile-sample', 'offline');
  }
}

async function transition(driver: Driver, phase: string, key: string, baseline: string): Promise<void> {
  const entry = await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility();
  entry.context.eventHub.emit('ui-profile-sample', phase);
  const label = ' · ' + await appLabel(key);
  if (!await driver.waitForComponent(ON.id('profile-pending-1').text(label), 3000)) {
    throw new Error('Missing ' + phase);
  }
  if (await driver.findComponent(ON.id('profile-pending-0'))) throw new Error('Wrong transition target');
  await capture(driver, phase, baseline);
}

export async function profileSubscriptions(driver: Driver): Promise<void> {
  await tab(driver, 'profiles');
  await required(driver, 'profiles-refresh-all-btn');
  await required(driver, 'profile-refresh-0');
  await required(driver, 'profile-refresh-1');
  await selected(driver, 'profile-select-0', true);
  await selectionMarker(driver, 0);
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  const win = await window.getLastWindow(ctx);
  const card = await bounds(driver, 'profile-card-0');
  const title = await bounds(driver, 'profiles-title');
  const width = win.getWindowProperties().windowRect.width;
  const ui = win.getUIContext();
  if (ui.px2vp(card.right - card.left) > 1061 || Math.abs(card.left + card.right - width) > 4 ||
    ui.px2vp(Math.abs(title.left - card.left)) > 8) throw new Error('Profile column width or alignment');
  await subscriptionTitle(driver);
  const baseline = await geometry(driver);
  await capture(driver, 'subscriptions', baseline);
  const app = ctx.getApplicationContext();
  const originalScale = ctx.config.fontSizeScale ?? 1;
  try {
    if (!applyApplicationColorMode(ctx, 'dark')) throw new Error('Dark mode rejected');
    app.setFontSizeScale(1.3);
    await driver.delayMs(900);
    if (Math.abs((ctx.config.fontSizeScale ?? 1) - 1.3) > 0.05) throw new Error('Large text not applied');
    if (ui.px2vp(width) < 600 && (await (await required(driver, 'profile-time-0')).getText()).trim().startsWith('·')) {
      throw new Error('Leading separator on large text line');
    }
    await selectionMarker(driver, 0);
    await subscriptionTitle(driver);
    await capture(driver, 'large-dark', await geometry(driver));
  } finally {
    app.setFontSizeScale(originalScale);
    if (!applyApplicationColorMode(ctx, 'system')) throw new Error('Theme cleanup failed');
  }
  await driver.delayMs(900);
  await tap(driver, 'profile-select-1');
  await selected(driver, 'profile-select-1', true);
  await selectionMarker(driver, 1);
  await capture(driver, 'selected', baseline);
  if (!await driver.waitForComponent(ON.id('profiles-refresh-all-btn').enabled(true), 3000)) {
    throw new Error('Batch refresh unavailable');
  }
  await tap(driver, 'profiles-refresh-all-btn');
  for (const index of [0, 1]) {
    if (!await driver.waitForComponent(ON.text('789 B', MatchPattern.CONTAINS)
      .within(ON.id('profile-card-' + index)), 5000)) throw new Error('Missing refreshed quota ' + index);
  }
  await selected(driver, 'profile-select-1', true);
}
