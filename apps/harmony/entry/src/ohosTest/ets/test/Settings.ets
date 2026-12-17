import { abilityDelegatorRegistry, Driver, ON } from '@kit.TestKit';
import { parseSessionPreferences, SessionPreferences } from '@proxypane/contract';
import { HarmonyPreferencesStorage } from '../../../main/ets/control/HarmonyPreferencesStorage';
import { appLabel, inside, nodes, required, restart, tap } from './Actions';
import { bounds, gone, keyboard, openSetting } from './Checks';
import { option, selected } from './Offline';

export async function filter(driver: Driver): Promise<void> {
  await nodes(driver);
  await required(driver, 'toggle-group-1');
  await gone(driver, 'node-1-0');
  await option(driver, 'node-sort-hide-timeout-btn');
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
  await (await required(driver, 'nodes-search-input')).inputText('Auto');
  if (!await driver.waitForComponent(ON.text('Beryl').within(ON.id('node-1-0')), 3000)) {
    throw new Error('N04_SEARCH_MISSING_BERYL');
  }
  await tap(driver, 'nodes-toggle-all-btn');
  await gone(driver, 'node-1-0');
  await tap(driver, 'nodes-search-clear-btn');
  await inside(driver, 'node-0-0', 'Atlas');
  await gone(driver, 'node-1-0');
}

async function prefs(): Promise<SessionPreferences> {
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  return parseSessionPreferences(new HarmonyPreferencesStorage(ctx).readSync() ?? '');
}

export async function settings(driver: Driver): Promise<void> {
  const close = 'settings-sheet-cancel-btn';
  await openSetting(driver, 'dns');
  await tap(driver, 'dns-prefer4-btn');
  await gone(driver, close);
  await restart(driver);
  await openSetting(driver, 'probe-url');
  await tap(driver, 'probe-preset-cf-btn');
  await gone(driver, close);
  await restart(driver);
  await openSetting(driver, 'probe-url');
  await tap(driver, 'probe-custom-row-btn');
  const input = await required(driver, 'probe-url-input');
  const save = 'probe-url-save-btn';
  if (await (await required(driver, save)).isEnabled()) throw new Error('Empty URL accepted');
  await input.inputText('invalid', { paste: true });
  const label = ON.text(await appLabel('probe_url'));
  const heading = await driver.findComponent(label);
  if (!heading) throw new Error('Missing sheet title');
  const title = await heading.getBounds();
  const before = await bounds(driver, close);
  await tap(driver, save);
  await required(driver, 'probe-sheet-error');
  const after = await bounds(driver, close);
  const checked = await driver.findComponent(label);
  if (!checked || Math.abs((await checked.getBounds()).top - title.top) > 2) throw new Error('Title moved');
  if (before.left !== after.left || Math.abs(before.top - after.top) > 2) throw new Error('Header moved');
  await tap(driver, close);
  await gone(driver, close);
  await restart(driver);
  const saved = await prefs();
  if (saved.policy.dnsStrategy !== 'prefer_ipv4' || saved.nodeProbeUrl !== 'https://cp.cloudflare.com/generate_204') {
    throw new Error('Settings not retained');
  }
  await openSetting(driver, 'probe-url');
  await required(driver, 'probe-preset-cf-btn');
  await gone(driver, 'probe-url-input');
  await tap(driver, close);
  await gone(driver, close);
}

async function manual(driver: Driver, text: string): Promise<void> {
  await tap(driver, 'app-proxy-open-manual-row');
  await (await required(driver, 'manual-bundle-input')).inputText(text, { paste: true });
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

export async function apps(driver: Driver): Promise<void> {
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
  await manual(driver, 'org.example.one,org.example.two');
  await gone(driver, 'manual-bundle-input');
  await required(driver, clear);
  if ((await prefs()).appProxyOnlyBundles.length !== 256) throw new Error('Capacity mismatch');
  await manual(driver, 'org.example.extra');
  await required(driver, 'manual-bundle-error');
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
  await editable(driver);
  await tap(driver, 'app-proxy-open-catalog-row');
  await tap(driver, 'catalog-cat-social');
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
  if (AppStorage.get<string>('ui-width') !== 'sm') {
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
  const controller = AppStorage.get<TextAreaController>('ui-manual-controller');
  if (!controller || !await editor.isFocused() || await editor.getText() !== sample) {
    throw new Error('A02_INPUT_FAILED');
  }
  const caret = controller.getCaretOffset();
  if (caret.index !== sample.length || caret.x < 0 || box.left + caret.x >= box.right ||
    caret.y < 0 || box.top + caret.y >= Math.min(box.bottom, limit)) throw new Error('A02_CARET_COVERED');
  await driver.pressBack();
  await keyboard(driver, false);
  await tap(driver, 'manual-bundle-cancel-btn');
  await gone(driver, 'manual-bundle-input');
  await required(driver, 'app-proxy-empty-warn');
}
