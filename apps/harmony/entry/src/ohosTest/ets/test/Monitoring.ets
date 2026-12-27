import { uiSignals } from './UiSignals';
import { selected } from './Offline';
import { monitoringSignals } from './MonitoringSignals';
import { fileIo } from '@kit.CoreFileKit';
import { window } from '@kit.ArkUI';
import { abilityDelegatorRegistry, Driver, MatchPattern, ON, Rect } from '@kit.TestKit';
import { appLabel, captureFeedback, inside, reopenDuringExit, required, tap } from './Actions';
import { bounds, gone, keyboard, openSetting } from './Checks';

async function stable(driver: Driver, id: string, before: Rect): Promise<void> {
  const after = await bounds(driver, id);
  if (Math.abs(before.top - after.top) > 2 || Math.abs(before.left - after.left) > 2 ||
    Math.abs(before.right - after.right) > 2) throw new Error('Moved ' + id);
}

async function openLogSearch(driver: Driver): Promise<void> {
  await tap(driver, 'logs-search-btn');
  await required(driver, 'logs-search-input');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Log search still opening');
}

async function focus(driver: Driver, content: string): Promise<void> {
  await openSetting(driver, 'logs');
  await required(driver, content);
  await openLogSearch(driver);
  const field = 'logs-search-input';
  const initial = await bounds(driver, field);
  const levels = await driver.findComponent(ON.id('logs-levels'));
  const track = levels ? await levels.getBounds() : undefined;
  for (let i = 0; i < 2; i++) {
    await tap(driver, field);
    await keyboard(driver, true);
    await stable(driver, field, initial);
    if (track) await stable(driver, 'logs-levels', track);
    await driver.pressBack();
    await keyboard(driver, false);
    await stable(driver, field, initial);
    if (track) await stable(driver, 'logs-levels', track);
    await required(driver, content);
  }
  await tap(driver, 'logs-search-btn');
  await gone(driver, field);
  await required(driver, content);
}

export async function keyboardEmpty(driver: Driver): Promise<void> {
  await focus(driver, 'logs-empty');
}

export async function keyboardLong(driver: Driver): Promise<void> {
  await focus(driver, 'logs-text');
  await tail(driver, 'keyboard');
}

async function tail(driver: Driver, stage: string): Promise<void> {
  if (!await driver.waitForComponent(ON.text('row-120', MatchPattern.CONTAINS), 2500)) {
    throw new Error('Lost tail ' + stage);
  }
}

async function sharing(driver: Driver, action: string, confirm: boolean): Promise<void> {
  monitoringSignals().share = '';
  await tap(driver, 'logs-more-btn');
  await required(driver, 'clear-logs-btn');
  await gone(driver, 'clear-lifecycle-logs-btn');
  if (!await driver.waitForIdle(450, 3500)) throw new Error('Log menu not settled');
  await tap(driver, action === 'copy' ? 'copy-visible-logs-btn' : 'logs-export-btn');
  const warning = ON.text(await appLabel(action === 'copy' ? 'log_sharing_warning' : 'export_log_warning'));
  if (!await driver.waitForComponent(warning, 3000)) throw new Error('Missing privacy warning');
  if (!await driver.waitForIdle(450, 3500)) throw new Error('Share dialog not settled');
  if (monitoringSignals().share) throw new Error('Shared before confirmation');
  const button = await driver.waitForComponent(ON.text(await appLabel(confirm ? action : 'cancel')), 3000);
  if (!button) throw new Error('Missing share action');
  await button.click();
  // Idle can be reported before the native dismissal animation has completed.
  const deadline = Date.now() + 3000;
  while (await driver.findComponent(warning)) {
    if (Date.now() >= deadline) throw new Error('Dialog still open');
    await driver.delayMs(80);
  }
  if (!await driver.waitForIdle(450, 3500)) throw new Error('Log menu still closing');
  if (monitoringSignals().share !== (confirm ? action : '')) throw new Error('Wrong share effect');
}

async function openProcessLogs(driver: Driver): Promise<void> {
  if (uiSignals().width === 'sm') {
    await gone(driver, 'process-logs-btn');
    await tap(driver, 'logs-more-btn');
    await required(driver, 'process-logs-menu-item');
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Log menu still opening');
    if ((await bounds(driver, 'process-logs-menu-item')).top >= (await bounds(driver, 'copy-visible-logs-btn')).top) {
      throw new Error('Process logs must precede sharing actions');
    }
    await tap(driver, 'process-logs-menu-item');
    await gone(driver, 'process-logs-menu-item');
  } else {
    await tap(driver, 'process-logs-btn');
  }
  await required(driver, 'process-more-btn');
}

async function checkLogSearch(driver: Driver, open: boolean): Promise<void> {
  const compact = uiSignals().width === 'sm';
  await selected(driver, 'logs-search-btn', open);
  const buttons = await driver.findComponents(ON.id('logs-search-btn'));
  if (buttons.length !== 1) throw new Error('Expected one log search button');
  const search = await buttons[0].getBounds();
  const refresh = await bounds(driver, compact ? 'logs-pause-toggle-btn' : 'auto-logs-toggle');
  if (search.right > refresh.left || Math.abs(search.top + search.bottom - refresh.top - refresh.bottom) > 4) {
    throw new Error('Search must precede refresh on the same row');
  }
  if (compact) {
    if (refresh.right > (await bounds(driver, 'logs-more-btn')).left) throw new Error('Wrong toolbar order');
  } else if (search.top < (await bounds(driver, 'process-logs-btn')).bottom ||
    search.right > (await bounds(driver, 'logs-levels')).right) {
    throw new Error('Search must stay in the kernel log panel');
  }
}

async function checkEmptySearch(driver: Driver, partial: boolean): Promise<void> {
  await keyboard(driver, true);
  await inside(driver, 'logs-empty', await appLabel(partial ? 'no_matching_read_logs' : 'no_matching_logs'));
  await captureFeedback(driver, partial ? 'logs-partial-search' : 'logs-empty-search');
  const panel = await bounds(driver, 'logs-empty');
  const bottom = Math.min(panel.bottom, await keyboard(driver, true));
  for (const id of partial ? ['logs-empty-title', 'logs-continue-btn'] : ['logs-empty-title']) {
    const item = await bounds(driver, id);
    if (item.top < panel.top || item.bottom > bottom || item.bottom <= item.top) {
      throw new Error('Obscured ' + id);
    }
  }
}

export async function processLogs(driver: Driver): Promise<void> {
  await openSetting(driver, 'logs');
  await tail(driver, 'initial');
  await checkLogSearch(driver, false);
  await openLogSearch(driver);
  await gone(driver, 'logs-search-clear-btn');
  await (await required(driver, 'logs-search-input')).inputText('sample', { paste: true });
  await keyboard(driver, true);
  await driver.pressBack();
  await keyboard(driver, false);
  await tail(driver, 'query');
  const full = await bounds(driver, 'logs-text');
  const signals = monitoringSignals();
  signals.historyFailure = true;
  await openProcessLogs(driver);
  await required(driver, 'process-read-error');
  await gone(driver, 'process-empty');
  await required(driver, 'refresh-lifecycle-logs-btn');
  await gone(driver, 'process-retry-btn');
  await captureFeedback(driver, 'process-read-error');
  signals.historyFailure = false;
  await tap(driver, 'refresh-lifecycle-logs-btn');
  await required(driver, 'process-group-0');
  await gone(driver, 'process-read-error');
  const firstGroup = await bounds(driver, 'process-group-0');
  signals.historyFailure = true;
  signals.toast = '';
  await tap(driver, 'refresh-lifecycle-logs-btn');
  await captureFeedback(driver, 'process-refresh-error');
  if (signals.toast !== await appLabel('process_refresh_failed')) throw new Error('Missing history feedback');
  await gone(driver, 'process-refresh-error');
  await stable(driver, 'process-group-0', firstGroup);
  signals.historyFailure = false;
  signals.toast = '';
  await tap(driver, 'refresh-lifecycle-logs-btn');
  const split = uiSignals().width !== 'sm';
  if (split) {
    const part = await bounds(driver, 'logs-text');
    if (part.right >= full.right) throw new Error('Missing split');
    await checkLogSearch(driver, true);
    await tail(driver, 'split');
  }
  await tap(driver, 'process-history-toggle');
  await required(driver, 'process-group-3');
  await tap(driver, 'process-history-toggle');
  await gone(driver, 'process-group-3');
  for (let attempt = 0; attempt < 2; attempt++) {
    await tap(driver, 'process-more-btn');
    await required(driver, 'clear-lifecycle-logs-btn');
    await gone(driver, 'clear-logs-btn');
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Process menu still opening');
    await tap(driver, 'logs-tech-toggle');
    if (!await driver.waitForComponent(ON.id('core-info'), 5000)) {
      throw new Error(attempt === 0 ? 'Technical sheet did not open' : 'Technical sheet did not reopen');
    }
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Technical sheet still opening');
    await driver.pressBack();
    await gone(driver, 'core-info');
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Technical sheet still closing');
  }
  if (split) await tap(driver, 'process-logs-btn');
  else await driver.pressBack();
  await gone(driver, 'process-more-btn');
  await stable(driver, 'logs-text', full);
  await tail(driver, 'return');
  await checkLogSearch(driver, true);
  if (!await driver.findComponent(ON.id('logs-search-input').text('sample'))) throw new Error('Lost query');
  const x = Math.floor((full.left + full.right) / 2);
  await driver.swipe(x, full.top + 50, x, full.bottom - 80, 1100);
  await required(driver, 'logs-latest-btn');
  const rows = await driver.findComponents(ON.text('sample.example row-', MatchPattern.CONTAINS));
  if (rows.length < 3 || await driver.findComponent(ON.text('row-120', MatchPattern.ENDS_WITH))) {
    throw new Error('Cannot read history');
  }
  const first = ON.text(await rows[1].getText());
  await openProcessLogs(driver);
  if (split) {
    if (!await driver.findComponent(first)) throw new Error('History moved on split');
    await tap(driver, 'process-logs-btn');
  } else {
    await driver.pressBack();
  }
  await gone(driver, 'process-more-btn');
  if (!await driver.waitForComponent(first, 3000)) throw new Error('Lost history');
  await (await required(driver, 'logs-search-input')).inputText('absent', { paste: true });
  await checkEmptySearch(driver, false);
  await tap(driver, 'logs-search-clear-btn');
  await gone(driver, 'logs-search-input');
  await keyboard(driver, false);
  await checkLogSearch(driver, false);
  await tail(driver, 'clear search');
  for (const action of ['copy', 'export']) {
    await sharing(driver, action, false);
    await sharing(driver, action, true);
  }
  await tap(driver, 'logs-more-btn');
  await tap(driver, 'clear-logs-btn');
  await required(driver, 'logs-empty');
  await gone(driver, 'logs-text');
}

async function rejectedClose(driver: Driver, action: string): Promise<void> {
  await required(driver, action);
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Swipe still moving');
  if (!await (await required(driver, action)).isEnabled()) throw new Error('Close disabled');
  monitoringSignals().closeId = '';
  monitoringSignals().toast = '';
  await tap(driver, action);
  const end = Date.now() + 3000;
  while (!monitoringSignals().closeId || !monitoringSignals().toast) {
    if (Date.now() >= end) {
      throw new Error(monitoringSignals().closeId ? 'No close feedback' : 'No close request');
    }
    await driver.delayMs(80);
  }
  if (monitoringSignals().toast !== await appLabel('close_connection_failed')) {
    throw new Error('Missing failure feedback');
  }
  if (monitoringSignals().closeId !== 'item1') throw new Error('Wrong close request');
}

export async function connections(driver: Driver): Promise<void> {
  const previous = uiSignals().filter;
  try {
    await checkConnections(driver);
  } finally {
    uiSignals().filter = previous;
    if (uiSignals().filter !== previous) throw new Error('Filter cleanup failed');
  }
}

async function checkConnections(driver: Driver): Promise<void> {
  const signals = monitoringSignals();
  signals.connectionFailure = true;
  await openSetting(driver, 'connections');
  await inside(driver, 'conn-error-card', await appLabel('rereading_connections'));
  await gone(driver, 'conn-empty-filtered');
  for (const tab of ['active', 'closed', 'all']) {
    await inside(driver, 'conn-tab-' + tab, (await appLabel('tab_' + tab)).replace('{0}', '—'));
  }
  await captureFeedback(driver, 'connections-read-error');
  await gone(driver, 'conn-error-card-btn');
  await tap(driver, 'conn-pause-toggle-btn');
  await inside(driver, 'conn-paused-card', await appLabel('updates_paused'));
  signals.connectionFailure = false;
  await tap(driver, 'conn-pause-toggle-btn');
  await required(driver, 'conn-row-0');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Connection page still opening');
  await tap(driver, 'conn-tab-active');
  await inside(driver, 'conn-row-0', 'host0.example');
  const firstRow = await bounds(driver, 'conn-row-0');
  signals.connectionFailure = true;
  await required(driver, 'conn-update-delay');
  await captureFeedback(driver, 'connections-refresh-error');
  await tap(driver, 'conn-update-delay');
  await required(driver, 'conn-update-delay-text');
  await captureFeedback(driver, 'connections-delay-text');
  await stable(driver, 'conn-row-0', firstRow);
  signals.connectionFailure = false;
  await gone(driver, 'conn-update-delay');
  if (signals.toast) throw new Error('Unexpected connection feedback');
  await inside(driver, 'conn-row-1', 'host1.example');
  await gone(driver, 'conn-row-2');
  const tabs = ['active', 'closed', 'all'];
  const totals = ['2', '1', '3'];
  for (let i = 0; i < tabs.length; i++) {
    const tab = 'conn-tab-' + tabs[i];
    if (!await driver.findComponent(ON.text(totals[i], MatchPattern.CONTAINS).within(ON.id(tab)))) {
      throw new Error('Incorrect count ' + tab);
    }
  }
  await tap(driver, 'conn-row-1');
  await inside(driver, 'conn-detail-copy-domain', 'host1.example');
  await reopenDuringExit(driver, 'detail', 'conn-detail-copy-domain');
  await inside(driver, 'conn-detail-copy-domain', 'host0.example');
  await tap(driver, 'conn-detail-cancel-btn');
  await gone(driver, 'conn-detail-cancel-btn');
  if (!await driver.waitForIdle(600, 4000)) throw new Error('Connection sheet still closing');
  await tap(driver, 'conn-tab-closed');
  await inside(driver, 'conn-row-0', 'host2.example');
  await gone(driver, 'conn-row-1');
  await tap(driver, 'conn-tab-all');
  await inside(driver, 'conn-row-2', 'host2.example');
  await tap(driver, 'conn-tab-active');
  await gone(driver, 'conn-row-2');
  await tap(driver, 'conn-search-toggle-btn');
  await required(driver, 'conn-search-input');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Search still opening');
  await (await required(driver, 'conn-search-input')).inputText('host1', { paste: true });
  await inside(driver, 'conn-row-0', 'host1.example');
  await gone(driver, 'conn-row-1');
  const keyboardTop = await keyboard(driver, true);
  signals.connectionFailure = true;
  await required(driver, 'conn-update-delay');
  await gone(driver, 'conn-update-delay-text');
  await captureFeedback(driver, 'connections-keyboard');
  const resultRow = await bounds(driver, 'conn-row-0');
  if (resultRow.bottom > keyboardTop || (await bounds(driver, 'conn-update-delay')).bottom > resultRow.top) {
    throw new Error('Connection result obscured');
  }
  signals.connectionFailure = false;
  await gone(driver, 'conn-update-delay');
  await inside(driver, 'conn-row-0', 'host1.example');
  // Only a closed record remains. Changing the query must update the same empty view.
  signals.sampleStep = 5;
  const empty = 'conn-empty-filtered';
  const noMatch = await appLabel('no_matching_connections');
  const category = await appLabel('no_entries_in_this_category');
  await inside(driver, empty, noMatch);
  await (await required(driver, 'conn-search-input')).clearText();
  await inside(driver, empty, category);
  await (await required(driver, 'conn-search-input')).inputText('absent', { paste: true });
  const emptyText = await driver.waitForComponent(ON.text(noMatch).within(ON.id(empty)), 3000);
  if (!emptyText || (await emptyText.getBounds()).bottom > keyboardTop) {
    throw new Error('Missing or obscured connection search message');
  }
  await tap(driver, 'conn-search-clear-btn');
  await gone(driver, 'conn-search-input');
  await inside(driver, empty, category);
  signals.sampleStep = 0;
  await keyboard(driver, false);
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Search still closing');
  await inside(driver, 'conn-row-0', 'host0.example');
  await gone(driver, 'conn-row-2');
  await keyboard(driver, false);
  const left = await bounds(driver, 'conn-row-0');
  const right = await bounds(driver, 'conn-row-1');
  if ((right.left >= left.right) !== (uiSignals().width !== 'sm')) {
    throw new Error('Wrong connection lanes');
  }
  const cache = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  if (!await driver.screenCapture(cache + '/left-before.png', left)) throw new Error('No baseline');
  const y = Math.floor((right.top + right.bottom) / 2);
  await driver.swipe(right.right - 30, y, right.left + 30, y, 1200);
  const action = 'conn-swipe-close-item1';
  await required(driver, action);
  await stable(driver, 'conn-row-0', left);
  if (!await driver.screenCapture(cache + '/left-after.png', left)) throw new Error('No swipe capture');
  await rejectedClose(driver, action);
  await inside(driver, 'conn-row-1', 'host1.example');
  if (!await driver.waitForIdle(450, 3500)) throw new Error('Close not settled');
  const row = await bounds(driver, 'conn-row-1');
  if (row.right >= right.right - 2) {
    await driver.swipe(right.right - 30, y, right.left + 30, y, 1200);
  }
  await rejectedClose(driver, action);
}

// Separate from L01/L02 so recording overhead never changes their functional checks.
export async function visualLogs(driver: Driver): Promise<void> {
  await openSetting(driver, 'logs');
  await tail(driver, 'initial');
  await openLogSearch(driver);
  const field = 'logs-search-input';
  const initial = await bounds(driver, field);
  const cache = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  const times: number[] = [];
  const record = async (count: number): Promise<void> => {
    for (let i = 0; i < count; i++) {
      if (!await driver.screenCapture(cache + '/motion-' + times.length + '.png')) throw new Error('Missing motion');
      times.push(Date.now());
    }
  };
  await keyboard(driver, false);
  await record(2);
  await tap(driver, field);
  await record(6);
  await keyboard(driver, true);
  await stable(driver, field, initial);
  await driver.pressBack();
  await record(6);
  await keyboard(driver, false);
  await stable(driver, field, initial);
  await tail(driver, 'keyboard');
  if (uiSignals().width !== 'sm') {
    const full = await bounds(driver, 'logs-text');
    await tap(driver, 'process-logs-btn');
    await record(6);
    await tail(driver, 'split');
    if ((await bounds(driver, 'logs-text')).right >= full.right) throw new Error('Missing split');
    await tap(driver, 'process-logs-btn');
    await record(6);
    await stable(driver, 'logs-text', full);
    await tail(driver, 'return');
  }
  const file = fileIo.openSync(cache + '/motion.json',
    fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
  try {
    fileIo.writeSync(file.fd, JSON.stringify(times));
  } finally {
    fileIo.closeSync(file);
  }
}

export async function connectionUpdates(driver: Driver): Promise<void> {
  const previous = uiSignals().filter;
  const first = 'conn-row-0';
  const second = 'conn-row-1';
  const action = 'conn-swipe-close-item1';
  try {
    await openSetting(driver, 'connections');
    await required(driver, 'conn-row-0');
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Connection page still opening');
    await tap(driver, 'conn-tab-all');
    await tap(driver, 'conn-more-menu-btn');
    await tap(driver, 'conn-sort-rate');
    await inside(driver, second, 'host1.example');
    await inside(driver, second, await appLabel('idle'));
    monitoringSignals().sampleStep = 1;
    await inside(driver, first, 'host1.example');
    await inside(driver, first, '↓ 500 B/s');
    await inside(driver, first, '↑ 100 B · ↓ 600 B');
    await tap(driver, first);
    if (!await driver.waitForComponent(ON.text('↑ 0 B/s · ↓ 500 B/s'), 3000)) throw new Error('Stale detail');
    await tap(driver, 'conn-detail-cancel-btn');
    await gone(driver, 'conn-detail-cancel-btn');
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Detail still closing');
    const row = await bounds(driver, first);
    const y = Math.floor((row.top + row.bottom) / 2);
    await driver.swipe(row.right - 30, y, row.left + 30, y, 1200);
    await required(driver, action);
    monitoringSignals().sampleStep = 2;
    await inside(driver, first, '↑ 100 B · ↓ 700 B');
    await inside(driver, first, await appLabel('idle'));
    await inside(driver, second, '↓ 700 B/s');
    await rejectedClose(driver, action);
    await inside(driver, second, 'host1.example');
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Reorder still running');
    const open = await bounds(driver, second);
    const center = Math.floor((open.top + open.bottom) / 2);
    await driver.swipe(open.right - 30, center, open.left + 30, center, 1200);
    await required(driver, action);
    // An explicit sort ends the swipe hold, unlike the automatic samples above.
    await tap(driver, 'conn-more-menu-btn');
    await tap(driver, 'conn-sort-total');
    await gone(driver, 'conn-sort-total');
    await gone(driver, action);
    await inside(driver, first, 'host1.example');
    await tap(driver, 'conn-more-menu-btn');
    await tap(driver, 'conn-sort-rate');
    await gone(driver, 'conn-sort-rate');
    await inside(driver, second, 'host1.example');
    if (!await driver.waitForIdle(600, 3500)) throw new Error('Manual sort still moving');
    const sorted = await bounds(driver, second);
    const sortedY = Math.floor((sorted.top + sorted.bottom) / 2);
    await driver.swipe(sorted.right - 30, sortedY, sorted.left + 30, sortedY, 1200);
    if (!await driver.waitForComponent(ON.id(action), 5000)) throw new Error('Missing swipe after manual sort');
    const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
    const ui = (await window.getLastWindow(ctx)).getUIContext();
    const active = 'conn-tab-active';
    const before = ui.getFrameNodeById(active)?.getUniqueId();
    monitoringSignals().sampleStep = 3;
    await inside(driver, second, '↑ 100 B · ↓ 800 B');
    await gone(driver, action);
    if (!await driver.waitForComponent(ON.text('1', MatchPattern.CONTAINS).within(ON.id(active)), 3000)) {
      throw new Error('Active count did not update');
    }
    if (before === undefined || before !== ui.getFrameNodeById(active)?.getUniqueId()) {
      throw new Error('Count update replaced the active button');
    }
    const closed = await bounds(driver, second);
    const mid = Math.floor((closed.top + closed.bottom) / 2);
    await driver.swipe(closed.right - 30, mid, closed.left + 30, mid, 1200);
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Closed gesture still moving');
    await gone(driver, action);
    // On a non-swipeable row ArkUI can dispatch the gesture as a tap.
    if (await driver.findComponent(ON.id('conn-detail-cancel-btn'))) {
      await gone(driver, 'conn-detail-close-btn');
      await tap(driver, 'conn-detail-cancel-btn');
      await gone(driver, 'conn-detail-cancel-btn');
      if (!await driver.waitForIdle(400, 3500)) throw new Error('Closed detail still visible');
    }
    await driver.swipe(row.right - 30, y, row.left + 30, y, 1200);
    await required(driver, 'conn-swipe-close-item0');
    monitoringSignals().sampleStep = 4;
    await gone(driver, 'conn-swipe-close-item0');
    await inside(driver, first, 'host1.example');
    await gone(driver, 'conn-row-2');
    await tap(driver, first);
    await inside(driver, 'conn-detail-copy-domain', 'host1.example');
    await gone(driver, 'conn-detail-close-btn');
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Closed detail still opening');
    await driver.pressBack();
    await gone(driver, 'conn-detail-cancel-btn');
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Closed detail still closing');
    await tap(driver, first);
    await inside(driver, 'conn-detail-copy-domain', 'host1.example');
    monitoringSignals().sampleStep = 5;
    await gone(driver, 'conn-detail-cancel-btn');
    await inside(driver, first, 'host2.example');
  } finally {
    uiSignals().filter = previous;
  }
}

async function logTail(driver: Driver, seq: number): Promise<void> {
  if (!await driver.waitForComponent(ON.text('sample.example row-' + seq), 3000)) {
    throw new Error('Missing log tail ' + seq);
  }
}

async function logLevel(driver: Driver, index: number): Promise<void> {
  const id = 'logs-filter-' + index;
  if (!await driver.findComponent(ON.id(id))) {
    await tap(driver, 'logs-levels-page-btn');
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Filter track still moving');
  }
  await tap(driver, id);
  await selected(driver, id, true);
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Log filter still changing');
}

export async function logUpdates(driver: Driver): Promise<void> {
  const signals = monitoringSignals();
  const compact = uiSignals().width === 'sm';
  const refresh = compact ? 'logs-pause-toggle-btn' : 'auto-logs-toggle';
  signals.logFailure = true;
  await openSetting(driver, 'logs');
  await inside(driver, 'logs-empty', await appLabel('could_not_read_logs'));
  await captureFeedback(driver, 'logs-read-error');
  signals.logFailure = false;
  signals.failNextPage = true;
  await tap(driver, 'logs-retry-btn');
  await required(driver, 'logs-continue-btn');
  await gone(driver, 'logs-retry-btn');
  await captureFeedback(driver, 'logs-partial');
  await logLevel(driver, 4);
  await inside(driver, 'logs-empty', await appLabel('no_matching_read_logs'));
  await captureFeedback(driver, 'logs-partial-filter');
  await openLogSearch(driver);
  await (await required(driver, 'logs-search-input')).inputText('sample', { paste: true });
  await checkEmptySearch(driver, true);
  signals.logCount = 160;
  signals.failNextPage = false;
  await tap(driver, 'logs-continue-btn');
  await gone(driver, 'logs-continue-btn');
  await tap(driver, 'logs-search-clear-btn');
  await gone(driver, 'logs-search-input');
  await keyboard(driver, false);
  if (compact) await selected(driver, refresh, true);
  else if (await (await required(driver, refresh)).isChecked()) throw new Error('Auto enabled by retry');
  await logTail(driver, 160);
  if (await driver.findComponent(ON.text('sample.example row-159'))) throw new Error('Debug includes info');
  await logLevel(driver, 0);
  await logTail(driver, 159);
  await logTail(driver, 160);

  const stream = await bounds(driver, 'logs-text');
  const toggle = await bounds(driver, refresh);
  signals.logFailure = true;
  await tap(driver, refresh);
  await required(driver, 'logs-update-delay');
  if (compact) await selected(driver, refresh, false);
  else if (!await (await required(driver, refresh)).isChecked()) throw new Error('Auto not enabled');
  await stable(driver, 'logs-text', stream);
  await captureFeedback(driver, 'logs-refresh-error');
  await tap(driver, 'logs-update-delay');
  const delay = await bounds(driver, 'logs-update-delay-text');
  if (!compact) {
    await openProcessLogs(driver);
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Log panels still moving');
    const splitDelay = await bounds(driver, 'logs-update-delay-text');
    if (splitDelay.right - splitDelay.left < delay.right - delay.left - 2) {
      throw new Error('Split cropped the log delay message');
    }
    await tap(driver, 'process-logs-btn');
    await gone(driver, 'process-more-btn');
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Log panel still closing');
  }
  await stable(driver, refresh, toggle);
  signals.logFailure = false;
  await gone(driver, 'logs-update-delay');
  await stable(driver, 'logs-text', stream);
  await openLogSearch(driver);
  const full = await bounds(driver, 'logs-text');
  const x = Math.floor((full.left + full.right) / 2);
  await driver.swipe(x, full.top + 50, x, full.bottom - 80, 1100);
  await required(driver, 'logs-latest-btn');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Log scroll still moving');
  const rows = await driver.findComponents(ON.text('sample.example row-', MatchPattern.CONTAINS));
  if (rows.length < 3) throw new Error('Missing history');
  const anchor = ON.text(await rows[1].getText());
  const top = (await rows[1].getBounds()).top;
  await tap(driver, 'logs-search-input');
  const keyboardTop = await keyboard(driver, true);
  signals.logFailure = true;
  await required(driver, 'logs-update-delay');
  await gone(driver, 'logs-update-delay-text');
  if ((await bounds(driver, 'logs-update-delay')).bottom > keyboardTop) throw new Error('Keyboard covers status');
  await captureFeedback(driver, 'logs-keyboard');
  signals.logFailure = false;
  await gone(driver, 'logs-update-delay');
  await driver.pressBack();
  await keyboard(driver, false);
  await logLevel(driver, 1);
  signals.logCount = 200;
  const deadline = Date.now() + 3000;
  while (signals.lastPage !== 200) {
    if (Date.now() > deadline) throw new Error('Append not published');
    await driver.delayMs(80);
  }
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Log append still moving');
  const retained = await driver.findComponent(anchor);
  if (!retained || Math.abs((await retained.getBounds()).top - top) > 2) throw new Error('History moved');
  await tap(driver, 'logs-latest-btn');
  await logTail(driver, 199);
  if (await driver.findComponent(ON.text('sample.example row-200'))) throw new Error('Info includes debug');
  await logLevel(driver, 0);
  await logTail(driver, 200);
  signals.logFailure = true;
  await required(driver, 'logs-update-delay');
  await tap(driver, refresh);
  await gone(driver, 'logs-update-delay');
  signals.logFailure = false;
  signals.logCount = 201;
  await tap(driver, refresh);
  await logTail(driver, 201);
  signals.longLogs = false;
  if (!await driver.waitForComponent(ON.id(refresh).enabled(false), 3000)) throw new Error('Offline refresh enabled');
  await stable(driver, refresh, toggle);
  await gone(driver, 'logs-update-delay');
  await logTail(driver, 201);
}
