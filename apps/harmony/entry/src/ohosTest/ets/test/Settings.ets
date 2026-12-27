import { uiSignals } from './UiSignals';
import { SettingsSignals, settingsSignals } from './SettingsSignals';
import { abilityDelegatorRegistry, Driver, ON } from '@kit.TestKit';
import { parseSessionPreferences, SessionPreferences } from '@proxypane/contract';
import { HarmonyPreferencesStorage } from '../../../main/ets/control/HarmonyPreferencesStorage';
import { appLabel, captureFeedback, inside, nodes, reopenDuringExit, required, restart, tab, tap } from './Actions';
import { bounds, gone, keyboard, openSetting } from './Checks';
import { option, selected } from './Offline';

export async function filter(driver: Driver): Promise<void> {
  await nodes(driver);
  await required(driver, 'toggle-group-1');
  await gone(driver, 'node-1-0');
  await tap(driver, 'nodes-sort-btn');
  await required(driver, 'node-sort-hide-timeout-btn');
  await reopenDuringExit(driver, 'sort', 'node-sort-hide-timeout-btn');
  await tap(driver, 'node-sort-hide-timeout-btn');
  await gone(driver, 'node-sort-hide-timeout-btn');
  await gone(driver, 'toggle-group-0');
  await required(driver, 'toggle-group-1');
  await tap(driver, 'nodes-toggle-all-btn');
  if (!await driver.waitForComponent(ON.text('Beryl').within(ON.id('node-1-0')), 3000)) {
    throw new Error('N04_EXPAND_MISSING_BERYL');
  }
  await tap(driver, 'nodes-toggle-all-btn');
  await gone(driver, 'node-1-0');
  await option(driver, 'node-sort-default-btn');
  await inside(driver, 'node-0-0', 'Atlas');
  await gone(driver, 'node-1-0');
  await tap(driver, 'nodes-search-toggle-btn');
  await (await required(driver, 'nodes-search-input')).inputText('Auto', { paste: true });
  if (!await driver.waitForComponent(ON.text('Beryl').within(ON.id('node-1-0')), 3000)) {
    throw new Error('N04_SEARCH_MISSING_BERYL');
  }
  await tap(driver, 'nodes-toggle-all-btn');
  await gone(driver, 'node-1-0');
  await tap(driver, 'nodes-search-clear-btn');
  await inside(driver, 'node-0-0', 'Atlas');
  await gone(driver, 'node-1-0');
  await tap(driver, 'nodes-search-toggle-btn');
  await gone(driver, 'nodes-search-input');
}

async function prefs(): Promise<SessionPreferences> {
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  return parseSessionPreferences(new HarmonyPreferencesStorage(ctx).readSync() ?? '');
}

async function dismissed(driver: Driver, signals: SettingsSignals, before: number): Promise<void> {
  const deadline = Date.now() + 3500;
  while (signals.dismissals === before) {
    if (Date.now() >= deadline) throw new Error('Sheet did not disappear');
    await driver.delayMs(80);
  }
}

async function onlyTick(driver: Driver, rows: string[], current: string): Promise<void> {
  for (const row of rows) {
    await required(driver, row);
    const tick = await driver.findComponent(ON.type('SymbolGlyph').within(ON.id(row)));
    if (Boolean(tick) !== (row === current)) throw new Error('Wrong checkmark on ' + row);
  }
}

async function rejectPolicy(driver: Driver, code: string, label: string, action: () => Promise<void>): Promise<void> {
  const signals = uiSignals();
  const toasts: string[] = [];
  signals.nextPolicyError = code;
  signals.policyToasts = toasts;
  try {
    await action();
    await required(driver, 'home-status-card');
    const deadline = Date.now() + 3000;
    while (toasts.length === 0) {
      if (Date.now() >= deadline) throw new Error('Missing policy toast for ' + code);
      await driver.delayMs(50);
    }
    if (!await driver.waitForIdle(400, 3500)) throw new Error('Home did not settle after ' + code);
    if (signals.nextPolicyError || toasts.length !== 1 || toasts[0] !== await appLabel(label)) {
      throw new Error('Expected one ' + label + ' toast after ' + code);
    }
    if (await driver.findComponent(ON.id('error-banner'))) throw new Error('Persistent home error after ' + code);
  } finally {
    signals.nextPolicyError = '';
    signals.policyToasts = undefined;
  }
}

export async function settings(driver: Driver): Promise<void> {
  const close = 'settings-sheet-cancel-btn';
  const presets = ['probe-preset-gstatic-btn', 'probe-preset-cf-btn', 'probe-custom-row-btn'];
  const dnsOptions = ['dns-profile-btn', 'dns-prefer4-btn', 'dns-ipv4-btn', 'dns-prefer6-btn', 'dns-ipv6-btn'];
  const signals = settingsSignals();
  await inside(driver, 'home-profile-row', 'UI-A');
  await rejectPolicy(driver, 'policy_global_no_proxy', 'error_no_proxy_outbound',
    (): Promise<void> => tap(driver, 'mode-global-btn'));
  await selected(driver, 'mode-rule-btn', true);
  signals.permissionFailure = true;
  try {
    await openSetting(driver, 'notify');
    const error = await required(driver, 'notification-error');
    if (await error.getText() !== await appLabel('could_not_check_notification_permission')) {
      throw new Error('Missing permission read feedback');
    }
    await captureFeedback(driver, 'notify-read-error');
    const button = 'notification-action-btn';
    const initial = await bounds(driver, button);
    signals.permissionFailure = false;
    await tap(driver, button);
    await gone(driver, 'notification-error');
    if (await (await required(driver, 'notification-status-text')).getText() !== await appLabel('off') ||
      Math.abs((await bounds(driver, button)).top - initial.top) > 2) throw new Error('Permission retry moved');
    const beforeDismiss = signals.dismissals;
    await tap(driver, close);
    await dismissed(driver, signals, beforeDismiss);
  } finally {
    signals.permissionFailure = false;
  }
  await openSetting(driver, 'dns');
  await required(driver, 'dns-profile-btn');
  await reopenDuringExit(driver, 'dns', 'dns-profile-btn');
  await rejectPolicy(driver, 'profile_apply_required', 'error_profile_apply_required', async (): Promise<void> => {
    const beforeDismiss = signals.dismissals;
    await tap(driver, 'dns-prefer4-btn');
    await dismissed(driver, signals, beforeDismiss);
    await tab(driver, 'home');
  });
  await openSetting(driver, 'dns');
  await onlyTick(driver, dnsOptions, 'dns-profile-btn');
  await tap(driver, 'dns-prefer4-btn');
  await gone(driver, close);
  await restart(driver);
  await openSetting(driver, 'probe-url');
  await tap(driver, 'probe-preset-cf-btn');
  await gone(driver, close);
  await restart(driver);
  await openSetting(driver, 'probe-url');
  await onlyTick(driver, presets, 'probe-preset-cf-btn');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Probe sheet still opening');
  const custom = await bounds(driver, 'probe-custom-row-btn');
  await tap(driver, 'probe-custom-row-btn');
  const input = await required(driver, 'probe-url-input');
  await onlyTick(driver, presets, 'probe-custom-row-btn');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Probe sheet still expanding');
  const expanded = await bounds(driver, 'probe-custom-row-btn');
  // FIT_CONTENT can move the sheet as a whole when the editor appears.
  if (custom.left !== expanded.left || custom.right !== expanded.right ||
    Math.abs((custom.bottom - custom.top) - (expanded.bottom - expanded.top)) > 1) {
    throw new Error(`Probe row resized ${custom.right - custom.left}x${custom.bottom - custom.top} to ` +
      `${expanded.right - expanded.left}x${expanded.bottom - expanded.top}`);
  }
  const save = 'probe-url-save-btn';
  if (await (await required(driver, save)).isEnabled()) throw new Error('Empty URL accepted');
  await input.inputText('invalid', { paste: true });
  const keyboardTop = uiSignals().width === 'sm' ? await keyboard(driver, true) : 0;
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Probe input moving');
  const field = await bounds(driver, 'probe-url-input');
  const label = ON.text(await appLabel('probe_url'));
  const heading = await driver.findComponent(label);
  if (!heading) throw new Error('Missing sheet title');
  const title = await heading.getBounds();
  const before = await bounds(driver, close);
  await tap(driver, save);
  const feedback = await required(driver, 'probe-sheet-error');
  await captureFeedback(driver, 'probe-url-error');
  const correction = await feedback.getBounds();
  const current = await bounds(driver, 'probe-url-input');
  if (await feedback.getText() !== await appLabel('probe_url_error') || correction.bottom > current.top + 2 ||
    correction.top < before.bottom || Math.abs(current.top - field.top) > 2 ||
    (keyboardTop && current.bottom > keyboardTop + 2) || !await input.isFocused() || await input.getText() !== 'invalid') {
    throw new Error('Probe feedback or input moved out of view');
  }
  const after = await bounds(driver, close);
  const checked = await driver.findComponent(label);
  if (!checked || Math.abs((await checked.getBounds()).top - title.top) > 2) throw new Error('Title moved');
  if (before.left !== after.left || Math.abs(before.top - after.top) > 2) throw new Error('Header moved');
  const previous = signals.dismissals;
  await driver.pressBack();
  await keyboard(driver, false);
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Probe keyboard still closing');
  if (await driver.findComponent(ON.id(close))) await driver.pressBack();
  await gone(driver, close);
  await dismissed(driver, signals, previous);
  await tap(driver, 'settings-probe-url-row');
  await required(driver, close);
  await onlyTick(driver, presets, 'probe-preset-cf-btn');
  await gone(driver, 'probe-url-input');
  await gone(driver, 'probe-sheet-error');
  const reopened = signals.dismissals;
  await tap(driver, close);
  await gone(driver, close);
  await dismissed(driver, signals, reopened);
  await openSetting(driver, 'theme');
  await tap(driver, 'theme-dark-btn');
  await gone(driver, close);
  await restart(driver);
  const saved = await prefs();
  if (saved.themeMode !== 'dark' || saved.policy.dnsStrategy !== 'prefer_ipv4' ||
    saved.nodeProbeUrl !== 'https://cp.cloudflare.com/generate_204') {
    throw new Error('Settings not retained');
  }
  await openSetting(driver, 'probe-url');
  await onlyTick(driver, presets, 'probe-preset-cf-btn');
  await gone(driver, 'probe-url-input');
  const restored = signals.dismissals;
  await tap(driver, close);
  await dismissed(driver, signals, restored);
  await tap(driver, 'settings-dns-row');
  await onlyTick(driver, dnsOptions, 'dns-prefer4-btn');
  const dns = signals.dismissals;
  await tap(driver, close);
  await dismissed(driver, signals, dns);
  await tap(driver, 'settings-theme-row');
  await onlyTick(driver, ['theme-system-btn', 'theme-light-btn', 'theme-dark-btn'], 'theme-dark-btn');
  await tap(driver, close);
  await gone(driver, close);
}

async function manual(driver: Driver, text: string): Promise<void> {
  await tap(driver, 'app-proxy-open-manual-row');
  const input = await required(driver, 'manual-bundle-input');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Manual sheet still opening');
  await input.inputText(text, { paste: true });
  if (!await driver.waitForComponent(ON.id('manual-bundle-input').text(text), 3000) ||
    !await driver.waitForComponent(ON.id('manual-bundle-submit-btn').enabled(true), 3000)) {
    throw new Error('Manual bundle draft not ready');
  }
  await tap(driver, 'manual-bundle-submit-btn');
}

async function editable(driver: Driver): Promise<void> {
  await tap(driver, 'home-app-proxy-card');
  await selected(driver, 'app-proxy-mode-profile', true);
  await required(driver, 'app-proxy-scope-hint');
  await gone(driver, 'app-proxy-open-manual-row');
  await tap(driver, 'app-proxy-mode-all');
  await selected(driver, 'app-proxy-mode-all', true);
  await gone(driver, 'app-proxy-open-catalog-row');
  await tap(driver, 'app-proxy-mode-except');
  await selected(driver, 'app-proxy-mode-except', true);
  await required(driver, 'app-proxy-empty-warn');
  await tap(driver, 'app-proxy-mode-only');
  await selected(driver, 'app-proxy-mode-only', true);
  await required(driver, 'app-proxy-empty-warn');
}

async function checkAppScope(driver: Driver, key: string): Promise<void> {
  await selected(driver, 'app-proxy-mode-profile', true);
  if (!await driver.waitForComponent(ON.id('app-proxy-scope-hint').text(await appLabel(key)), 3000)) {
    throw new Error('Expected app scope ' + key);
  }
}

export async function appsWithoutProfiles(driver: Driver): Promise<void> {
  await tap(driver, 'home-import-local-btn');
  if (!await driver.waitForComponent(ON.id('home-profile-error-banner').text(await appLabel('error_invalid_json')), 3000)) {
    throw new Error('Missing invalid import feedback before checking app scope');
  }
  await openSetting(driver, 'app-proxy');
  await checkAppScope(driver, 'no_profiles_yet');
}

export async function apps(driver: Driver): Promise<void> {
  await tap(driver, 'home-app-proxy-card');
  await checkAppScope(driver, 'app_scope_no_list');
  await tap(driver, 'app-proxy-mode-except');
  await selected(driver, 'app-proxy-mode-except', true);
  await rejectPolicy(driver, 'unsupported:apps.self_excluded', 'error_apps_self_excluded', async (): Promise<void> => {
    await driver.pressBack();
    await gone(driver, 'app-proxy-mode-panel');
  });
  await inside(driver, 'home-app-proxy-card', await appLabel('use_profile'));
  await editable(driver);
  const clear = 'app-proxy-clear-btn';
  const title = 'app-proxy-list-title';
  await gone(driver, clear);
  const before = await bounds(driver, title);
  await manual(driver, 'org.example.one,org.example.one');
  await gone(driver, 'manual-bundle-input');
  await required(driver, clear);
  await required(driver, 'app-proxy-remove-0');
  await gone(driver, 'app-proxy-remove-1');
  if (!await driver.findComponent(ON.text(await appLabel('unknown_app')))) {
    throw new Error('Missing unknown app');
  }
  if (Math.abs((await bounds(driver, title)).top - before.top) > 2) throw new Error('Title moved');
  await manual(driver, 'org.example.two');
  await required(driver, 'app-proxy-remove-1');
  await tap(driver, 'app-proxy-remove-0');
  await gone(driver, 'app-proxy-remove-1');
  await required(driver, 'app-proxy-remove-0');
  if (!await driver.findComponent(ON.text('org.example.two'))) throw new Error('Wrong remaining app');
  await tap(driver, 'app-proxy-remove-0');
  await required(driver, 'app-proxy-empty-warn');
  await gone(driver, clear);
}

export async function capacity(driver: Driver): Promise<void> {
  const clear = 'app-proxy-clear-btn';
  await tap(driver, 'home-app-proxy-card');
  await tap(driver, 'app-proxy-mode-only');
  await selected(driver, 'app-proxy-mode-only', true);
  await required(driver, clear);
  const original = (await prefs()).appProxyOnlyBundles;
  const limit = (await appLabel('bundle_limit')).replace('{0}', '255');
  await manual(driver, 'org.example.one,org.example.two,org.example.extra');
  if (await (await required(driver, 'manual-bundle-error')).getText() !== limit ||
    (await prefs()).appProxyOnlyBundles.join(',') !== original.join(',')) {
    throw new Error('Over-limit batch must be rejected in full');
  }
  await captureFeedback(driver, 'bundle-error');
  await tap(driver, 'manual-bundle-cancel-btn');
  await gone(driver, 'manual-bundle-input');
  await keyboard(driver, false);
  await manual(driver, 'org.example.one,org.example.two');
  await gone(driver, 'manual-bundle-input');
  await required(driver, clear);
  const full = (await prefs()).appProxyOnlyBundles;
  if (full.length !== 255) throw new Error('Unexpected saved count: ' + String(full.length));
  if (full.join(',') !== original.concat(['org.example.one', 'org.example.two']).join(',')) {
    throw new Error('Unexpected saved entries');
  }
  await manual(driver, 'org.example.extra');
  await required(driver, 'manual-bundle-error');
  if ((await prefs()).appProxyOnlyBundles.join(',') !== full.join(',')) throw new Error('Full list changed');
  await tap(driver, 'manual-bundle-cancel-btn');
  await gone(driver, 'manual-bundle-input');
  await keyboard(driver, false);
  if (!await driver.waitForIdle(600, 4000)) throw new Error('Manual sheet still closing');
  await tap(driver, clear);
  const title = await appLabel('clear_app_list_title');
  if (!await driver.waitForComponent(ON.text(title), 3000)) throw new Error('No confirmation dialog');
  if (!await driver.waitForIdle(450, 3500)) throw new Error('Dialog not settled');
  const actions = await driver.findComponents(ON.text(await appLabel('clear')));
  let confirmed = false;
  for (const action of actions) {
    if (await action.getId() === clear) continue;
    await action.click();
    confirmed = true;
    break;
  }
  if (!confirmed) throw new Error('No clear confirmation');
  await required(driver, 'app-proxy-empty-warn');
  await gone(driver, clear);
}

export async function catalog(driver: Driver): Promise<void> {
  const signals = settingsSignals();
  await editable(driver);
  await tap(driver, 'app-proxy-open-catalog-row');
  await tap(driver, 'catalog-cat-social');
  const target = 'com.tencent.mqq';
  await inside(driver, 'catalog-app-1', target);
  await (await required(driver, 'catalog-search-input')).inputText(target, { paste: true });
  await inside(driver, 'catalog-app-0', target);
  await gone(driver, 'catalog-app-1');
  await tap(driver, 'catalog-app-0');
  await tap(driver, 'catalog-search-clear-btn');
  await inside(driver, 'catalog-app-1', target);
  if (!await (await required(driver, 'catalog-app-1')).isChecked()) throw new Error('Lost selection');
  if (await (await required(driver, 'catalog-app-0')).isChecked()) throw new Error('Selection followed position');
  const saved = (await prefs()).appProxyOnlyBundles;
  if (saved.length !== 1 || saved[0] !== target) throw new Error('Wrong saved bundle');
  await tap(driver, 'catalog-app-1');
  await (await required(driver, 'catalog-search-input')).inputText('com.tencent');
  await tap(driver, 'catalog-toggle-all-btn');
  for (let i = 0; i < 2; i++) {
    if (!await (await required(driver, 'catalog-app-' + i)).isChecked()) throw new Error('Missing match');
  }
  await tap(driver, 'catalog-search-clear-btn');
  if (await (await required(driver, 'catalog-app-2')).isChecked()) throw new Error('Selection leaked');
  await tap(driver, 'catalog-toggle-all-btn');
  await tap(driver, 'catalog-toggle-all-btn');
  await driver.pressBack();
  if (await driver.findComponent(ON.id('catalog-search-input'))) await driver.pressBack();
  await required(driver, 'app-proxy-empty-warn');
  await tap(driver, 'app-proxy-open-manual-row');
  const input = await bounds(driver, 'manual-bundle-input');
  if (uiSignals().width !== 'sm') {
    const screen = await driver.getDisplaySize();
    if (Math.abs(input.left + input.right - screen.x) > 10 || input.top > screen.y * 0.7) {
      throw new Error('Expected centered sheet');
    }
  }
  await tap(driver, 'manual-bundle-input');
  await keyboard(driver, true);
  const field = await required(driver, 'manual-bundle-input');
  if (!await field.isFocused()) throw new Error('A02_NO_FOCUS');
  const sample = 'org.example.ui';
  await field.inputText(sample, { paste: true });
  if (!await driver.waitForIdle(400, 3500)) throw new Error('A02_UNSTABLE');
  const limit = await keyboard(driver, true);
  for (const id of ['manual-bundle-cancel-btn', 'manual-bundle-submit-btn']) {
    const area = await bounds(driver, id);
    if (area.top < 0 || area.bottom <= area.top || area.bottom > limit) throw new Error('A02_ACTION_COVERED');
  }
  const editor = await required(driver, 'manual-bundle-input');
  const box = await editor.getBounds();
  const controller = signals.manualController;
  if (!controller || !await editor.isFocused() || await editor.getText() !== sample) {
    throw new Error('A02_INPUT_FAILED');
  }
  const caret = controller.getCaretOffset();
  if (caret.index !== sample.length || caret.x < 0 || box.left + caret.x >= box.right ||
    caret.y < 0 || box.top + caret.y >= Math.min(box.bottom, limit)) throw new Error('A02_CARET_COVERED');
  await driver.pressBack();
  await keyboard(driver, false);
  const previous = signals.dismissals;
  await reopenDuringExit(driver, 'manual', 'manual-bundle-input');
  if (signals.dismissals !== previous) throw new Error('Released draft during reopen');
  if (await (await required(driver, 'manual-bundle-input')).getText() !== '') throw new Error('Stale manual draft');
  await tap(driver, 'manual-bundle-cancel-btn');
  await gone(driver, 'manual-bundle-input');
  await dismissed(driver, signals, previous);
  if (signals.manualController) throw new Error('Stale manual controller');
  await required(driver, 'app-proxy-empty-warn');
}
