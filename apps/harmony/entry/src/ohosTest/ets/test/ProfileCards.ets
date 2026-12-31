import { pasteboard } from '@kit.BasicServicesKit';
import { image } from '@kit.ImageKit';
import { window } from '@kit.ArkUI';
import { applyApplicationColorMode } from '../../../main/ets/theme/ThemeTokens';
import { abilityDelegatorRegistry, Driver, MatchPattern, ON, Rect } from '@kit.TestKit';
import { pending as pendingOperation } from './Pending';
import { uiSignals } from './UiSignals';
import { appLabel, captureFeedback, inside, required, restart, tab, tap } from './Actions';
import { bounds, gone } from './Checks';
import { selected } from './Offline';

async function geometry(driver: Driver): Promise<string> {
  const first = await bounds(driver, 'profile-quota-0');
  const second = await bounds(driver, 'profile-quota-1');
  if (first.left !== second.left || first.right !== second.right) throw new Error('Misaligned quota columns');
  const edges: number[] = [first.left, first.right, first.top, first.bottom, second.top, second.bottom];
  for (const id of ['profile-card-0', 'profile-card-1', 'profile-name-0', 'profile-name-1',
    'profile-refresh-1', 'profile-more-1']) {
    const rect = await bounds(driver, id);
    edges.push(rect.left, rect.top, rect.bottom);
    // Only the natural text width can change with the selected font weight.
    if (!id.startsWith('profile-name-')) edges.push(rect.right);
  }
  return edges.join(',');
}

async function selectionMarker(driver: Driver, index: number): Promise<void> {
  const marker = await bounds(driver, 'profile-indicator-' + index);
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  const ui = (await window.getLastWindow(ctx)).getUIContext();
  if (Math.abs(ui.px2vp(marker.bottom - marker.top) - 28) > 1 ||
    Math.abs(ui.px2vp(marker.right - marker.left) - 4) > 1) throw new Error('Wrong selection marker size');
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

async function stableGeometry(driver: Driver, phase: string): Promise<string> {
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Unstable ' + phase);
  return geometry(driver);
}

async function capture(driver: Driver, phase: string, baseline: string): Promise<void> {
  if (await stableGeometry(driver, phase) !== baseline) throw new Error('Profile layout moved ' + phase);
  const running = ON.text(await appLabel('in_use'));
  const mismatch = phase === 'pending' || phase === 'failed';
  const labels = await driver.findComponents(running);
  if ((labels?.length ?? 0) !== (mismatch ? 1 : 0) ||
    (mismatch && !await driver.findComponent(running.within(ON.id('profile-card-0'))))) {
    throw new Error('Wrong running label during ' + phase);
  }
  const locked = phase === 'switching' || phase === 'reconnecting';
  for (const id of ['profile-select-0', 'profile-select-1', 'profile-refresh-1', 'profiles-refresh-all-btn',
    'profiles-add-btn']) {
    if (!await driver.findComponent(ON.id(id).enabled(!locked))) throw new Error('Write lock ' + id + ' ' + phase);
  }
  const cache = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  if (!await driver.screenCapture(cache + '/profile-' + phase + '.png')) throw new Error('Missing ' + phase);
}

async function sampleRgb(frame: image.PixelMap, card: Rect, y: number, fraction: number = 0.5): Promise<number> {
  const pixels = new ArrayBuffer(4);
  await frame.readPixelsToArea({
    pixels: pixels, offset: 0, stride: 4,
    region: { x: Math.floor(card.left + (card.right - card.left) * fraction), y: y, size: { width: 1, height: 1 } }
  });
  // readPixelsToArea returns BGRA regardless of the decoded pixel format.
  const bgra = new Uint8Array(pixels);
  return bgra[2] * 65536 + bgra[1] * 256 + bgra[0];
}

async function checkCardEdge(frame: image.PixelMap, card: Rect, fill: number, dark: boolean,
  outlined: boolean): Promise<void> {
  const edge = await sampleRgb(frame, card, card.top);
  const expected = outlined ? (dark ? 0x2e2f31 : 0xe8e8e9) : fill;
  // Allow channel rounding when compositing the translucent one-pixel stroke.
  for (const shift of [0, 8, 16]) {
    if (Math.abs(((edge >> shift) & 255) - ((expected >> shift) & 255)) > 1) {
      throw new Error('Wrong card edge ' + edge.toString(16) + '/' + expected.toString(16));
    }
  }
  if (await sampleRgb(frame, card, card.top + 1) !== fill) throw new Error('Thick card edge');
}

async function checkSurfaces(driver: Driver, phase: string, baseline: string, index: number, dark: boolean,
  wide: boolean): Promise<void> {
  await selected(driver, 'profile-select-' + index, true);
  await selected(driver, 'profile-select-' + (1 - index), false);
  await selectionMarker(driver, index);
  await subscriptionTitle(driver);
  await capture(driver, phase, baseline);
  const cache = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  const source = image.createImageSource(cache + '/profile-' + phase + '.png');
  try {
    const frame = await source.createPixelMap();
    try {
      const current = await bounds(driver, 'profile-card-' + index);
      const other = await bounds(driver, 'profile-card-' + (1 - index));
      // Sample inside the top padding, then just below each card in the gap.
      const active = await sampleRgb(frame, current, current.top + 6);
      const idle = await sampleRgb(frame, other, other.top + 6);
      const expectedIdle = dark ? 0x1c1d1f : 0xfcfcfd;
      if (active !== (dark ? 0x2b2d31 : 0xffffff) || idle !== expectedIdle) {
        throw new Error('Wrong card colors ' + phase + ' ' + active.toString(16) + '/' + idle.toString(16));
      }
      await checkCardEdge(frame, current, active, dark, false);
      await checkCardEdge(frame, other, idle, dark, true);
      // Subscription B is 20% used. Sample inside its fill as selection moves in both themes.
      const quota = await bounds(driver, 'profile-quota-1');
      const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
      const ui = (await window.getLastWindow(ctx)).getUIContext();
      const centerY = quota.bottom - Math.round(ui.vp2px(wide ? 2 : 16));
      const bar = await sampleRgb(frame, quota, centerY, 0.1);
      const expectedBar = dark ? 0x719fed : 0x417ae2;
      if (bar !== expectedBar) throw new Error('Wrong quota color ' + phase + ' ' + bar.toString(16));
      const shadow = await sampleRgb(frame, current, current.bottom + 2);
      const canvas = await sampleRgb(frame, other, other.bottom + 2);
      if (canvas !== (dark ? 0x000000 : 0xf1f3f5) || (dark ? shadow !== canvas : shadow >= canvas)) {
        throw new Error('Wrong shadow ' + phase + ' ' + shadow.toString(16) + '/' + canvas.toString(16));
      }
    } finally {
      await frame.release();
    }
  } finally {
    await source.release();
  }
}

async function readOnlyDetails(driver: Driver): Promise<void> {
  await tap(driver, 'profile-more-0');
  await required(driver, 'more-profile-info-btn');
  for (const id of ['more-edit-profile-btn', 'more-reimport-local-btn', 'more-delete-profile-btn']) {
    if (!await driver.findComponent(ON.id(id).enabled(false))) throw new Error('Unlocked ' + id);
  }
  await tap(driver, 'more-profile-info-btn');
  const title = await appLabel('profile_details');
  if (!await driver.waitForComponent(ON.id('sheet-title').text(title), 3000)) throw new Error('Missing details');
  if (!await driver.waitForComponent(ON.text(await appLabel('compatibility_checked')), 3000)) {
    throw new Error('Missing offline compatibility result');
  }
  if (await driver.findComponent(ON.id('profile-info-copy-url'))) throw new Error('Unexpected URL copy action');
  await tap(driver, 'profile-form-cancel-btn');
  await gone(driver, 'sheet-title');
  // On tablets the sheet leaves the UI tree before its exit animation finishes.
  // Keep that animation out of the next screenshot, then check idle and bounds in capture().
  await driver.delayMs(900);
}

async function switchWhileOnline(driver: Driver): Promise<void> {
  const cache = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  const snapshot = async (name: string): Promise<void> => {
    await driver.waitForIdle(400, 2500);
    if (!await driver.screenCapture(cache + '/profile-' + name + '.png')) throw new Error('Missing ' + name);
  };
  await snapshot('before');
  await tap(driver, 'home-profile-row');
  await inside(driver, 'switch-profile-item-0', 'UI-A');
  await pendingOperation(driver, 'ui-reload', 'switch-profile-item-0', async (): Promise<void> => {
    await gone(driver, 'switch-profile-item-0');
    await inside(driver, 'home-profile-row', 'UI-B');
    // Let the native sheet finish fading after it leaves the accessibility tree.
    await driver.delayMs(900);
    await snapshot('during');
    for (const id of ['home-profile-row', 'home-app-proxy-card']) {
      if (!await driver.findComponent(ON.id(id).enabled(false))) throw new Error('Unlocked ' + id);
    }
    for (const id of ['mode-rule-btn', 'home-policy-groups-row']) {
      if (!await driver.findComponent(ON.id(id).enabled(true))) throw new Error('Dimmed ' + id);
    }
    await tap(driver, 'mode-global-btn');
    await tap(driver, 'home-policy-groups-row');
    await required(driver, 'disconnect-btn');
    await selected(driver, 'mode-rule-btn', true);
  });
  await inside(driver, 'home-profile-row', 'UI-A');
  await required(driver, 'disconnect-btn');
  if (uiSignals().reloadCount !== 4) throw new Error('Wrong hot reload count');
  await snapshot('after');
  // Restore the fixture subscription, this time with an immediate reload reply.
  await tap(driver, 'home-profile-row');
  await inside(driver, 'switch-profile-item-1', 'UI-B');
  await tap(driver, 'switch-profile-item-1');
  await gone(driver, 'switch-profile-item-1');
  await inside(driver, 'home-profile-row', 'UI-B');
  if (uiSignals().reloadCount !== 5) throw new Error('Wrong return reload count');
}

export async function profileCards(driver: Driver): Promise<void> {
  await tab(driver, 'profiles');
  await selected(driver, 'profile-select-0', true);
  await selectionMarker(driver, 0);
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
  const pending = await appLabel('profile_not_applied');
  try {
    await capture(driver, 'normal', baseline);
    if (await driver.findComponent(ON.id('profile-pending-1'))) throw new Error('Pending while offline');
    await transition(driver, 'switching', 'profile_switching', baseline);
    await transition(driver, 'reconnecting', 'profile_reconnecting', baseline);
    await readOnlyDetails(driver);
    entry.context.eventHub.emit('ui-profile-sample', 'a');
    if (!await driver.waitForComponent(ON.id('profile-pending-1').text(pending), 3000)) {
      throw new Error('Missing retry label');
    }
    await capture(driver, 'pending', baseline);
    if (await driver.findComponent(ON.id('profile-time-1')) ||
      await driver.findComponent(ON.text(pending).within(ON.id('profile-card-0')))) throw new Error('Incorrect pending target');
    entry.context.eventHub.emit('ui-profile-sample', 'b');
    if (!await driver.waitForComponent(ON.id('profile-time-1').text(time), 3000)) {
      throw new Error('Update time not restored');
    }
    await capture(driver, 'restored', baseline);
    if (await driver.findComponent(ON.id('profile-pending-1'))) throw new Error('Stale retry label');
    entry.context.eventHub.emit('ui-profile-sample', 'a');
    await required(driver, 'profile-pending-1');
  } finally {
    entry.context.eventHub.emit('ui-profile-sample', 'offline');
  }
  if (await (await required(driver, 'profile-time-1')).getText() !== time ||
    await geometry(driver) !== baseline) throw new Error('Disconnect did not restore the card');
  try {
    // Selecting the running A clears the mismatch without reloading.
    entry.context.eventHub.emit('ui-profile-sample', 'retry');
    await required(driver, 'profile-pending-1');
    await tap(driver, 'profile-select-0');
    await selected(driver, 'profile-select-0', true);
    await gone(driver, 'profile-pending-1');
    if (uiSignals().reloadCount !== 0) throw new Error('Reloaded the running profile');
    await tap(driver, 'profile-select-1');
    await selected(driver, 'profile-select-1', true);
    await inside(driver, 'profile-card-1', pending);
    if (uiSignals().reloadCount !== 1) throw new Error('Did not attempt to apply B');
    // B is saved but A is still running. Retry from the sheet, then from the card.
    await tab(driver, 'home');
    await inside(driver, 'home-profile-row', 'UI-A');
    await tap(driver, 'home-profile-row');
    await inside(driver, 'switch-profile-item-0', await appLabel('in_use'));
    await inside(driver, 'switch-profile-item-1', pending);
    await selected(driver, 'switch-profile-item-1', true);
    await tap(driver, 'switch-profile-item-1');
    await gone(driver, 'switch-profile-item-1');
    await inside(driver, 'home-profile-row', 'UI-A');
    await required(driver, 'disconnect-btn');
    await gone(driver, 'error-banner');
    await tab(driver, 'profiles');
    await inside(driver, 'profile-card-1', pending);
    await capture(driver, 'failed', baseline);
    if (uiSignals().reloadCount !== 2 || await driver.findComponent(ON.id('profile-recover-home'))) {
      throw new Error('Missing sheet retry or unexpected home action');
    }
    await tap(driver, 'profile-select-1');
    await gone(driver, 'profile-pending-1');
    await tab(driver, 'home');
    await inside(driver, 'home-profile-row', 'UI-B');
    await required(driver, 'disconnect-btn');
    if (uiSignals().reloadCount !== 3) throw new Error('Wrong card retry count');
    await switchWhileOnline(driver);
  } finally {
    entry.context.eventHub.emit('ui-profile-sample', 'offline');
  }
}

async function transition(driver: Driver, phase: string, key: string, baseline: string): Promise<void> {
  const entry = await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility();
  entry.context.eventHub.emit('ui-profile-sample', phase);
  const label = await appLabel(key);
  if (!await driver.waitForComponent(ON.id('profile-pending-1').text(label), 3000)) {
    throw new Error('Missing ' + phase);
  }
  if (await driver.findComponent(ON.id('profile-pending-0'))) throw new Error('Wrong transition target');
  await capture(driver, phase, baseline);
}

async function brokenUrl(driver: Driver, narrow: boolean): Promise<void> {
  const entry = await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility();
  const cache = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  let switching = '';
  try {
    for (const phase of ['switching', 'failed']) {
      entry.context.eventHub.emit('ui-profile-sample', 'url-' + phase);
      const locked = phase === 'switching';
      const label = await appLabel(locked ? 'profile_switching' : 'profile_not_applied');
      if (!await driver.waitForComponent(ON.id('profile-pending-1').text(label), 3000)) {
        throw new Error('Missing URL repair transition ' + phase);
      }
      if (!await driver.findComponent(ON.id('profile-warning-1').text(await appLabel('fix_url'))) ||
        await driver.findComponent(ON.id('profile-refresh-error-1'))) {
        throw new Error('URL repair must take precedence over the previous refresh failure');
      }
      for (const id of ['profiles-refresh-all-btn', 'profile-refresh-0', 'profile-refresh-1', 'profiles-add-btn']) {
        if (!await driver.findComponent(ON.id(id).enabled(!locked))) throw new Error('Write lock ' + id);
      }
      if (await driver.findComponent(ON.id('profile-recover-home'))) throw new Error('Unexpected home action');
      const layout = await stableGeometry(driver, phase);
      if (locked) switching = layout;
      else if (layout !== switching) throw new Error('URL repair layout moved on switch failure');
      const source = await bounds(driver, 'profile-source-1');
      const progress = await bounds(driver, 'profile-pending-1');
      if (narrow && (progress.top < source.bottom - 1 || progress.left !== source.left)) {
        throw new Error('Expected wrapped metadata at the source edge');
      }
      if (!await driver.screenCapture(cache + '/profile-url-' + phase + '.png')) throw new Error('Missing URL capture');
    }
    // The card prioritizes repair. Details must still explain all three problems for the same profile.
    await tap(driver, 'profile-more-1');
    await tap(driver, 'more-profile-info-btn');
    const status = ON.id('profile-info-status').text(await appLabel('profile_not_applied_detail'));
    const repair = ON.id('profile-info-repair').text(await appLabel('error_unreadable_url'));
    const update = ON.id('profile-info-update').text(await appLabel('error_http_status'), MatchPattern.CONTAINS);
    if (!await driver.waitForComponent(status, 3000) || !await driver.findComponent(repair) ||
      !await driver.findComponent(update)) {
      throw new Error('Missing switch, URL repair or update reason in profile details');
    }
    if (await driver.findComponent(ON.id('profile-info-copy-url'))) throw new Error('Unreadable URL copy action');
    await tap(driver, 'profile-form-cancel-btn');
    await gone(driver, 'sheet-title');
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Profile details still closing');
  } finally {
    entry.context.eventHub.emit('ui-profile-sample', 'offline');
  }
  await gone(driver, 'profile-warning-1');
  await gone(driver, 'profile-recover-home');
  if ((await (await required(driver, 'profile-time-1')).getText()).trim().startsWith('·')) {
    throw new Error('Leading time separator');
  }
}

async function catalogFeedback(driver: Driver, dark: boolean): Promise<void> {
  const entry = await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility();
  const error = await appLabel('profile_list_failed');
  entry.context.eventHub.emit('ui-profile-sample', 'empty-read-error');
  await required(driver, 'profiles-reload-btn');
  await gone(driver, 'profiles-empty-add-btn');
  await gone(driver, 'profiles-empty-import-btn');
  await gone(driver, 'profiles-refresh-all-btn');
  if (!await driver.findComponent(ON.text(error))) throw new Error('Missing catalog failure title');
  await captureFeedback(driver, dark ? 'catalog-empty-dark' : 'catalog-empty');
  await tap(driver, 'profiles-reload-btn');
  await selected(driver, 'profile-select-0', true);
  await gone(driver, 'profiles-reload-btn');
  if (dark) return;

  const before = await geometry(driver);
  uiSignals().failCatalogOnce = true;
  await tap(driver, 'profile-select-1');
  if (!await driver.waitForComponent(ON.text(error), 3000)) throw new Error('Missing catalog Toast');
  await captureFeedback(driver, 'catalog-toast');
  await gone(driver, 'profiles-error-banner');
  await selected(driver, 'profile-select-0', false);
  await selected(driver, 'profile-select-1', false);
  await driver.delayMs(2000);
  if (await driver.findComponent(ON.text(error)) || await geometry(driver) !== before) {
    throw new Error('Catalog failure persisted or moved retained cards');
  }
  await captureFeedback(driver, 'catalog-retained');
  await tap(driver, 'profile-select-0');
  await selected(driver, 'profile-select-0', true);
  await captureFeedback(driver, 'catalog-recovered');
}

async function copyDetails(driver: Driver, index: number, url: string): Promise<void> {
  await tap(driver, 'profile-more-' + index);
  await tap(driver, 'more-profile-info-btn');
  const action = await required(driver, 'profile-info-copy-url');
  const expected = await appLabel(index === 1 ? 'compatibility_network' : 'compatibility_checked');
  if (!await driver.waitForComponent(ON.text(expected), 3000)) throw new Error('Wrong network compatibility result');
  const link = await driver.waitForComponent(ON.text(url), 3000);
  if (!link || (await link.getBounds()).right > (await action.getBounds()).left) {
    throw new Error('Missing or overlapping subscription link');
  }
  const board = pasteboard.getSystemPasteboard();
  if (index === 1) {
    await board.setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, 'sentinel'));
    await link.longClick();
    const copy = await driver.waitForComponent(ON.text(await appLabel('copy')), 2000);
    if (!copy) throw new Error('Missing native copy action');
    await copy.click();
    await verifyPaste(driver, url, true);
    await tap(driver, 'profile-more-' + index);
    await tap(driver, 'more-profile-info-btn');
    await required(driver, 'profile-info-copy-url');
  }
  await board.setData(pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, 'sentinel'));
  await tap(driver, 'profile-info-copy-url');
  await verifyPaste(driver, url, false);
}

async function verifyPaste(driver: Driver, url: string, selection: boolean): Promise<void> {
  await tap(driver, 'profile-form-cancel-btn');
  await gone(driver, 'sheet-title');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Details still closing');
  await tap(driver, 'profiles-add-btn');
  await tap(driver, 'add-menu-subscription');
  const field = await required(driver, 'sheet-sub-url-input');
  if (!await driver.waitForIdle(500, 3500)) throw new Error('Subscription sheet still opening');
  await tap(driver, 'sheet-paste-btn');
  const deadline = Date.now() + 3000;
  while (true) {
    const text = await field.getText();
    if (selection ? text.length > 0 && url.includes(text) : text === url) break;
    if (Date.now() >= deadline) throw new Error(selection ? 'Wrong selection paste' : 'Wrong full URL paste');
    await driver.delayMs(100);
  }
  await tap(driver, 'profile-form-cancel-btn');
  await gone(driver, 'sheet-sub-url-input');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Paste sheet still closing');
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
  // Measure against the window so a centered, width-capped tab cannot pass by aligning its own children.
  const wide = ui.px2vp(width) >= 600;
  const add = await bounds(driver, 'profiles-add-btn');
  const next = await bounds(driver, 'profile-card-1');
  const inset = ui.px2vp(card.left);
  if (Math.abs(inset - (ui.px2vp(width) >= 840 ? 32 : (wide ? 24 : 16))) > 1 ||
    Math.abs(card.left + card.right - width) > 4 || Math.abs(add.right - card.right) > 2 ||
    Math.abs(ui.px2vp(title.left - card.left) - 2) > 1) throw new Error('Profile page margins or title alignment');
  if (card.left !== next.left || card.right !== next.right ||
    Math.abs(ui.px2vp(next.top - card.bottom) - (wide ? 16 : 12)) > 1) throw new Error('Profile card spacing');
  for (const row of [card, next]) {
    if (wide && (ctx.config.fontSizeScale ?? 1) === 1 && Math.abs(ui.px2vp(row.bottom - row.top) - 88) > 1) {
      throw new Error('Profile card height');
    }
  }
  const app = ctx.getApplicationContext();
  const originalScale = ctx.config.fontSizeScale ?? 1;
  try {
    if (!applyApplicationColorMode(ctx, 'light')) throw new Error('Light mode rejected');
    await driver.delayMs(900);
    const baseline = await geometry(driver);
    await checkSurfaces(driver, 'subscriptions', baseline, 0, false, wide);
    await copyDetails(driver, 1, 'https://profile.invalid/ui-b');
    await catalogFeedback(driver, false);
    if (!applyApplicationColorMode(ctx, 'dark')) throw new Error('Dark mode rejected');
    app.setFontSizeScale(1.3);
    await driver.delayMs(900);
    if (Math.abs((ctx.config.fontSizeScale ?? 1) - 1.3) > 0.05) throw new Error('Large text not applied');
    if (ui.px2vp(width) < 600 && (await (await required(driver, 'profile-time-0')).getText()).trim().startsWith('·')) {
      throw new Error('Leading separator on large text line');
    }
    const large = await geometry(driver);
    await checkSurfaces(driver, 'large-dark', large, 0, true, wide);
    await copyDetails(driver, 0, 'https://profile.invalid/ui-b/second');
    await catalogFeedback(driver, true);
    await tap(driver, 'profile-select-1');
    await checkSurfaces(driver, 'large-dark-selected', large, 1, true, wide);
    await tap(driver, 'profile-select-0');
    await selected(driver, 'profile-select-0', true);
    app.setFontSizeScale(originalScale);
    if (!applyApplicationColorMode(ctx, 'light')) throw new Error('Light mode rejected');
    await driver.delayMs(900);
    await tap(driver, 'profile-select-1');
    await checkSurfaces(driver, 'selected', baseline, 1, false, wide);
  } finally {
    app.setFontSizeScale(originalScale);
    if (!applyApplicationColorMode(ctx, 'system')) throw new Error('Theme cleanup failed');
  }
  const signals = uiSignals();
  const language = signals.language;
  try {
    signals.profileLanguage = 'en';
    await restart(driver);
    await tab(driver, 'profiles');
    await selected(driver, 'profile-select-1', true);
    if (await (await required(driver, 'profiles-title')).getText() !== 'Profiles') throw new Error('Expected English');
    await brokenUrl(driver, ui.px2vp(width) < 390 && originalScale >= 1);
    if (!await driver.waitForComponent(ON.id('profiles-refresh-all-btn').enabled(true), 3000)) {
      throw new Error('Batch refresh unavailable');
    }
    signals.failSubscriptionB = true;
    const mixed = (await appLabel('subscription_updates_mixed')).replace('{0}', '1').replace('{1}', '1');
    const reason = await appLabel('profile_refresh_http');
    await tap(driver, 'profiles-refresh-all-btn');
    if (!await driver.waitForComponent(ON.text(mixed), 5000)) throw new Error('Missing mixed refresh summary');
    if (!await driver.waitForComponent(ON.id('profile-refresh-error-1').text(reason), 3000) ||
      await driver.findComponent(ON.id('profile-refresh-error-0')) ||
      await driver.findComponent(ON.id('profiles-error-banner'))) {
      throw new Error('Refresh reason must appear only on the failed card');
    }
    signals.failSubscriptionB = false;
    if (!await driver.waitForComponent(ON.id('profiles-refresh-all-btn').enabled(true), 3000)) {
      throw new Error('Refresh still locked after partial failure');
    }
    await tap(driver, 'profiles-refresh-all-btn');
    for (const index of [0, 1]) {
      if (!await driver.waitForComponent(ON.text('789 B', MatchPattern.CONTAINS)
        .within(ON.id('profile-card-' + index)), 5000)) throw new Error('Missing refreshed quota ' + index);
    }
    await gone(driver, 'profile-refresh-error-1');
    await selected(driver, 'profile-select-1', true);

    // Both quotas now match the transport fixture. Only B's refresh status changes on retry.
    const refreshed = await stableGeometry(driver, 'refreshed profiles');
    signals.failSubscriptionB = true;
    await tap(driver, 'profile-refresh-1');
    if (!await driver.waitForComponent(ON.id('profile-refresh-error-1').text(reason), 3000)) {
      throw new Error('Missing single refresh failure');
    }
    if (await stableGeometry(driver, 'refresh failure') !== refreshed) {
      throw new Error('Profile layout moved on refresh failure');
    }
    const entry = await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility();
    try {
      entry.context.eventHub.emit('ui-profile-sample', 'failed');
      const failed = await appLabel('profile_not_applied');
      if (!await driver.waitForComponent(ON.id('profile-warning-1').text(failed), 3000) ||
        !await driver.findComponent(ON.id('profile-refresh-error-1').text(reason)) ||
        await stableGeometry(driver, 'switch and refresh failed') !== refreshed) {
        throw new Error('Switch failure hid the refresh error or moved the card');
      }
    } finally {
      entry.context.eventHub.emit('ui-profile-sample', 'offline');
    }
    signals.failSubscriptionB = false;
    await tap(driver, 'profile-refresh-1');
    await gone(driver, 'profile-refresh-error-1');
    await required(driver, 'profile-source-1');
    await required(driver, 'profile-time-1');
    if (await stableGeometry(driver, 'refresh recovery') !== refreshed) {
      throw new Error('Profile layout moved on refresh recovery');
    }
  } finally {
    signals.failSubscriptionB = false;
    signals.profileLanguage = undefined;
    signals.language = language;
  }
}
