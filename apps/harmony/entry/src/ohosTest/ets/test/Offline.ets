import { Driver, MatchPattern, ON } from '@kit.TestKit';
import { bounds, gone, keyboard } from './Checks';
import { uiSignals } from './UiSignals';
import { appLabel, captureFeedback, inside, nodes, required, restart, tab, tap } from './Actions';

export async function selected(driver: Driver, id: string, value: boolean): Promise<void> {
  if (!await driver.waitForComponent(ON.id(id).selected(value), 3000)) throw new Error('Selection ' + id);
}

async function checkProfileChoice(driver: Driver, index: number): Promise<void> {
  for (const i of [0, 1]) {
    const id = 'switch-profile-item-' + i;
    await selected(driver, id, i === index);
    const tick = await driver.findComponent(ON.type('SymbolGlyph').within(ON.id(id)));
    if (!!tick !== (i === index)) throw new Error('Wrong checkmark on ' + id);
  }
}

export async function option(driver: Driver, id: string): Promise<void> {
  await tap(driver, 'nodes-sort-btn');
  await tap(driver, id);
  const deadline = Date.now() + 3000;
  while (await driver.findComponent(ON.id(id))) {
    if (Date.now() > deadline) throw new Error('Sheet still open');
    await driver.delayMs(80);
  }
}

async function beryl(driver: Driver, index: number): Promise<void> {
  const row = 'node-0-' + index;
  await inside(driver, row, 'Beryl');
  await inside(driver, row, 'socks');
  await inside(driver, row, '11 ms');
  await selected(driver, row, true);
  if (!await driver.findComponent(ON.type('SymbolGlyph').within(ON.id(row)))) throw new Error('Missing tick');
}

export async function reorder(driver: Driver): Promise<void> {
  await nodes(driver);
  await tap(driver, 'node-0-1');
  await beryl(driver, 1);
  await option(driver, 'node-layout-list-btn');
  const first = await (await required(driver, 'node-0-0')).getBounds();
  if ((await (await required(driver, 'node-0-1')).getBounds()).top < first.bottom) throw new Error('Still grid');
  await beryl(driver, 1);
  await tap(driver, 'nodes-search-toggle-btn');
  await (await required(driver, 'nodes-search-input')).inputText('Beryl', { paste: true });
  await required(driver, 'nodes-search-clear-btn');
  await beryl(driver, 0);
  await tap(driver, 'nodes-search-clear-btn');
  await beryl(driver, 1);
  await tap(driver, 'nodes-search-toggle-btn');
  await option(driver, 'node-sort-latency-btn');
  await inside(driver, 'node-0-0', 'Beryl');
  if (!await (await required(driver, 'node-0-0')).isSelected() &&
    await (await required(driver, 'node-0-1')).isSelected()) throw new Error('N02_STALE sorted=Beryl selected=Atlas');
  await beryl(driver, 0);
  await inside(driver, 'node-0-1', 'Atlas');
  await inside(driver, 'node-0-1', '42 ms');
  await selected(driver, 'node-0-1', false);
  await option(driver, 'node-layout-grid-btn');
  await beryl(driver, 0);
  await restart(driver);
  await nodes(driver);
  await beryl(driver, 0);
  const top = (await (await required(driver, 'node-0-0')).getBounds()).top;
  if ((await (await required(driver, 'node-0-1')).getBounds()).top !== top) throw new Error('Grid not restored');
  await option(driver, 'node-sort-default-btn');
  await beryl(driver, 1);
  await tap(driver, 'toggle-group-0');
  await tap(driver, 'toggle-group-1');
  if (await (await required(driver, 'node-1-0')).isEnabled()) throw new Error('Selectable automatic group');
}

async function chooseB(driver: Driver): Promise<void> {
  await tab(driver, 'profiles');
  await inside(driver, 'profile-select-0', 'UI-A');
  await inside(driver, 'profile-select-1', 'UI-B');
  await selected(driver, 'profile-select-0', true);
  await tap(driver, 'profile-select-1');
  await selected(driver, 'profile-select-1', true);
  await selected(driver, 'profile-select-0', false);
  await tab(driver, 'home');
  await inside(driver, 'home-profile-row', 'UI-B');
}

// On a portrait phone, opening the keyboard on the first field must also expose the second.
async function checkSubscriptionFields(driver: Driver, editing: boolean): Promise<void> {
  if (uiSignals().width !== 'sm') return;
  const first = editing ? 'edit-prof-name-input' : 'sheet-sub-url-input';
  const last = editing ? 'edit-prof-url-input' : 'sheet-sub-name-input';
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Subscription sheet still opening');
  const save = editing ? 'edit-prof-save-btn' : 'sheet-add-sub-btn';
  const initial = await bounds(driver, save);
  const height = initial.bottom - initial.top;
  let headerTop = -1;
  let fieldTop = -1;
  for (const id of [first, last, first]) {
    await tap(driver, id);
    await keyboard(driver, true);
    if (!await driver.waitForIdle(450, 3500)) throw new Error('Subscription keyboard still moving');
    const keyboardTop = await keyboard(driver, true);
    const header = await bounds(driver, save);
    const upper = await bounds(driver, first);
    const lower = await bounds(driver, last);
    if (!await (await required(driver, id)).isFocused() || upper.top < header.bottom ||
      lower.top < upper.bottom || lower.bottom > keyboardTop + 2 || upper.bottom - upper.top < height - 2 ||
      lower.bottom - lower.top < height - 2) {
      throw new Error('Subscription field clipped or unfocused on ' + id);
    }
    if (headerTop >= 0 && (Math.abs(header.top - headerTop) > 2 || Math.abs(upper.top - fieldTop) > 2)) {
      throw new Error('Subscription form moved on focus ' + id);
    }
    headerTop = header.top;
    fieldTop = upper.top;
  }
  await driver.pressBack();
  await keyboard(driver, false);
  if (!await driver.waitForIdle(450, 3500) || Math.abs((await bounds(driver, save)).top - initial.top) > 2) {
    throw new Error('Subscription sheet did not return after hiding keyboard');
  }
}

async function editName(driver: Driver, index: number, original: string, replacement: string): Promise<void> {
  // Metadata can arrive before refresh unlocks actions. A dismissed sheet can still intercept touches.
  const more = 'profile-more-' + index;
  if (!await driver.waitForComponent(ON.id(more).enabled(true), 5000)) throw new Error('Disabled ' + more);
  if (!await driver.waitForIdle(500, 3500)) throw new Error('Unstable before ' + more);
  await tap(driver, more);
  await tap(driver, 'more-edit-profile-btn');
  if (index === 1) await checkSubscriptionFields(driver, true);
  const field = await required(driver, 'edit-prof-name-input');
  if (await field.getText() !== original) throw new Error('Wrong edit target or leaked draft');
  await field.inputText(replacement, { paste: true });
  if (await field.getText() !== replacement) throw new Error('Edit not entered');
}

async function cardQuota(driver: Driver, total: string): Promise<void> {
  const quota = ON.text(total, MatchPattern.CONTAINS).within(ON.id('profile-card-1'));
  if (!await driver.waitForComponent(quota, 5000)) throw new Error('Missing B quota ' + total);
}

async function rejectSubscriptionUrl(driver: Driver, editing: boolean): Promise<void> {
  const url = editing ? 'edit-prof-url-input' : 'sheet-sub-url-input';
  const save = editing ? 'edit-prof-save-btn' : 'sheet-add-sub-btn';
  const error = editing ? 'edit-sheet-error' : 'add-sheet-error';
  const draft = 'not-a-url';
  // A short centered sheet may require scrolling. The phone must keep both fields visible.
  if (editing && uiSignals().width !== 'sm' && !await driver.findComponent(ON.id(url))) {
    await driver.pressBack();
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Unstable after name input');
  }
  await (await required(driver, url)).inputText(draft, { paste: true });
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Unstable URL input');
  const keyboardTop = await keyboard(driver, true);
  const action = await bounds(driver, save);
  const field = await bounds(driver, url);
  // A keyboard can scroll the hint out of view. Only the body may move to reveal it.
  const fieldHeight = action.bottom - action.top;
  const needsScroll = uiSignals().width === 'lg' && field.top - action.bottom < fieldHeight;
  await tap(driver, save);
  if (!await driver.waitForComponent(ON.id(error).text(await appLabel('error_invalid_url')), 3000)) {
    throw new Error('Missing inline URL correction ' + error);
  }
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Unstable URL error');
  const input = await required(driver, url);
  if (await input.getText() !== draft || !await input.isFocused()) throw new Error('URL draft or focus lost');
  const current = await input.getBounds();
  const feedback = await bounds(driver, error);
  if (feedback.top < action.bottom || feedback.bottom > current.top + 2 ||
    feedback.bottom - feedback.top < fieldHeight * 0.8) throw new Error('URL correction hidden or clipped');
  // A clipped TextInput can still report focus and return the full draft.
  if (await keyboard(driver, true) !== keyboardTop || current.bottom > keyboardTop + 2 ||
    current.bottom - current.top < action.bottom - action.top - 2) {
    throw new Error('URL bounds ' + current.top + '-' + current.bottom + ', keyboard ' + keyboardTop);
  }
  const submit = await bounds(driver, save);
  if ((!needsScroll && Math.abs(current.top - field.top) > 2) || Math.abs(submit.top - action.top) > 2 ||
    current.left !== field.left || current.right !== field.right || submit.left !== action.left) {
    throw new Error('Validation moved form ' + field.top + ' to ' + current.top + ', submit ' + action.top + ' to ' + submit.top);
  }
  await captureFeedback(driver, editing ? 'edit-url-error' : 'add-url-error');
  if (uiSignals().width === 'lg') {
    // Scroll past both edges with the keyboard up. Reverse from between the fields, not the header.
    const name = editing ? 'edit-prof-name-input' : 'sheet-sub-name-input';
    const title = await bounds(driver, 'sheet-title');
    const x = Math.round((title.left + title.right) / 2 - fieldHeight / 4);
    const top = Math.round(action.bottom + fieldHeight * 0.4);
    const bottom = Math.round(keyboardTop - fieldHeight * 1.15);
    const down = Math.round(keyboardTop - fieldHeight * 0.3);
    for (let i = 0; i < 2; i++) {
      await driver.swipe(x, bottom, x, top, 1400);
      if (!await driver.waitForIdle(450, 3500)) throw new Error('Form still moving');
    }
    const lower = await bounds(driver, editing ? url : name);
    if (lower.bottom > keyboardTop || lower.bottom - lower.top < fieldHeight - 2) throw new Error('Lower field clipped');
    await driver.swipe(x, Math.round(lower.top - fieldHeight * 0.86), x, down, 1500);
    if (!await driver.waitForIdle(450, 3500)) throw new Error('Form still moving');
    const upper = await bounds(driver, editing ? name : url);
    if (upper.top < action.bottom || upper.bottom - upper.top < fieldHeight - 2) throw new Error('Cannot return to first field');
    if (editing) {
      await driver.swipe(x, bottom, x, top, 1400);
      if (!await driver.waitForIdle(450, 3500)) throw new Error('Form still moving');
    }
    if (await keyboard(driver, true) !== keyboardTop || (await bounds(driver, save)).top !== action.top ||
      await (await required(driver, url)).getText() !== draft ||
      await (await required(driver, name)).getText() !== (editing ? 'Discarded' : 'Discarded draft')) {
      throw new Error('Lost subscription draft, keyboard or header during scroll');
    }
  }
  if (editing) {
    await input.inputText('correcting', { paste: true });
    await gone(driver, error);
  }
}

export async function editProfile(driver: Driver): Promise<void> {
  await tab(driver, 'profiles');
  await cardQuota(driver, '321 B');
  await tap(driver, 'profile-refresh-1');
  await cardQuota(driver, '789 B');
  await editName(driver, 1, 'UI-B', 'Discarded');
  await rejectSubscriptionUrl(driver, true);
  await tap(driver, 'profile-form-cancel-btn');
  await gone(driver, 'edit-prof-name-input');
  await editName(driver, 0, 'UI-A', 'Renamed');
  await tap(driver, 'edit-prof-save-btn');
  await gone(driver, 'edit-prof-name-input');
  await inside(driver, 'profile-select-0', 'Renamed');
  await inside(driver, 'profile-select-1', 'UI-B');
  await selected(driver, 'profile-select-0', true);
  await restart(driver);
  const title = await driver.waitForComponent(ON.text('Renamed').within(ON.id('home-profile-row')), 3000);
  if (!title) throw new Error('Missing home profile title');
  await title.click();
  await inside(driver, 'switch-profile-item-0', 'Renamed');
  await checkProfileChoice(driver, 0);
  await tap(driver, 'switch-profile-item-1');
  await inside(driver, 'home-profile-row', 'UI-B');
  await tab(driver, 'profiles');
  await cardQuota(driver, '789 B');
  await selected(driver, 'profile-select-1', true);
}

export async function profiles(driver: Driver): Promise<void> {
  await tab(driver, 'profiles');
  await required(driver, 'profile-card-0');
  await tap(driver, 'profiles-add-btn');
  await tap(driver, 'add-menu-local');
  const rejection = ON.text(await appLabel('profile_import_core_failed'));
  if (!await driver.waitForComponent(rejection, 3000)) throw new Error('Missing import rejection toast');
  const deadline = Date.now() + 5000;
  while (await driver.findComponent(rejection)) {
    if (Date.now() >= deadline) throw new Error('Import rejection did not disappear');
    await driver.delayMs(100);
  }
  await gone(driver, 'profiles-error-banner');
  await selected(driver, 'profile-select-0', true);
  await inside(driver, 'profile-select-0', 'UI-A');
  await tap(driver, 'profiles-refresh-all-btn');
  if (!await driver.waitForComponent(ON.text(await appLabel('no_subscriptions_to_update')), 2000)) {
    throw new Error('Missing no-subscriptions toast');
  }
  for (const first of [true, false]) {
    await tap(driver, 'profiles-add-btn');
    await tap(driver, 'add-menu-subscription');
    await required(driver, 'sheet-sub-name-input');
    if (!await driver.waitForIdle(500, 3500)) throw new Error('Subscription sheet still opening');
    if (first) {
      await checkSubscriptionFields(driver, false);
      await (await required(driver, 'sheet-sub-name-input')).inputText('Discarded draft', { paste: true });
      if (!await driver.waitForComponent(ON.id('sheet-sub-name-input').text('Discarded draft'), 3000)) {
        throw new Error('Draft not entered');
      }
      await rejectSubscriptionUrl(driver, false);
    } else if (await (await required(driver, 'sheet-sub-name-input')).getText() === 'Discarded draft' ||
      await driver.findComponent(ON.id('add-sheet-error')) ||
      await (await required(driver, 'sheet-add-sub-btn')).isEnabled()) {
      throw new Error('Cancelled subscription draft or error restored');
    }
    await tap(driver, 'profile-form-cancel-btn');
    await gone(driver, 'sheet-sub-name-input');
  }
  await chooseB(driver);
  const quota = ON.text('321 B', MatchPattern.CONTAINS);
  if (!await driver.waitForComponent(quota, 3000)) throw new Error('No B quota');
  await restart(driver);
  await inside(driver, 'home-profile-row', 'UI-B');
  await nodes(driver);
  await inside(driver, 'node-group-0', 'Auto');
  await inside(driver, 'node-0-7', 'Atlas');
  await inside(driver, 'node-0-7', 'http');
  await tab(driver, 'home');
  await tap(driver, 'home-profile-row');
  await inside(driver, 'switch-profile-item-0', 'UI-A');
  await checkProfileChoice(driver, 1);
  await tap(driver, 'switch-profile-item-0');
  await inside(driver, 'home-profile-row', 'UI-A');
  if (await driver.findComponent(quota)) throw new Error('Stale B quota');
  await restart(driver);
  await inside(driver, 'home-profile-row', 'UI-A');
  await nodes(driver);
  await inside(driver, 'node-group-0', 'Manual');
  await inside(driver, 'node-0-0', 'Atlas');
  await inside(driver, 'node-0-0', 'socks');
}

export async function modes(driver: Driver): Promise<void> {
  if (!await driver.waitForComponent(ON.id('connect-btn').enabled(true), 5000)) {
    throw new Error('First connection unavailable before native load');
  }
  if (await driver.findComponent(ON.id('error-banner'))) throw new Error('Unexpected startup error');
  // Keep the quota branch visible while switching profiles from the home sheet.
  const quotaA = ON.text('654 B', MatchPattern.CONTAINS);
  if (!await driver.waitForComponent(quotaA, 3000)) throw new Error('Missing initial quota');
  const names = ['rule', 'global', 'direct'];
  const rows = ['home-policy-groups-row', 'home-global-exit-row', 'home-direct-row'];
  for (const index of [0, 1, 2, 0]) {
    await tap(driver, 'mode-' + names[index] + '-btn');
    await required(driver, rows[index]);
    for (let i = 0; i < names.length; ++i) {
      await selected(driver, 'mode-' + names[i] + '-btn', i === index);
    }
    await inside(driver, 'home-profile-row', 'UI-A');
    if (!await (await required(driver, 'home-app-proxy-card')).isEnabled()) throw new Error('Disabled app proxy');
  }
  // Tap the usage text below the title, outside the former navigation button.
  const usage = await driver.waitForComponent(quotaA.within(ON.id('home-profile-row')), 3000);
  if (!usage) throw new Error('Missing home profile usage');
  await usage.click();
  await inside(driver, 'switch-profile-item-1', 'UI-B');
  await tap(driver, 'switch-profile-item-1');
  await gone(driver, 'switch-profile-item-1');
  await inside(driver, 'home-profile-row', 'UI-B');
  await required(driver, 'direct-unsupported-hint');
  if (!await driver.waitForComponent(ON.text('321 B', MatchPattern.CONTAINS), 3000) ||
    await driver.findComponent(quotaA)) throw new Error('Stale quota after profile switch');
  if (await (await required(driver, 'mode-direct-btn')).isEnabled()) throw new Error('Direct enabled');
  await selected(driver, 'mode-rule-btn', true);
}
