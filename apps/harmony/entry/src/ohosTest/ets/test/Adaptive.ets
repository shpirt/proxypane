import { uiSignals } from './UiSignals';
import { abilityDelegatorRegistry, Driver, ON } from '@kit.TestKit';
import { window } from '@kit.ArkUI';
import { LanguagePreference, ThemeMode } from '@proxypane/contract';
import { applyApplicationColorMode } from '../../../main/ets/theme/ThemeTokens';
import { required, restart, tap } from './Actions';
import { bounds, gone } from './Checks';
import { selected } from './Offline';

async function screen(driver: Driver, name: string): Promise<void> {
  // UITest can report idle while RenderService is still animating the previous scene.
  await driver.delayMs(900);
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Unstable ' + name);
  const dir = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  if (!await driver.screenCapture(dir + '/' + name + '.png')) throw new Error('Missing ' + name);
}

async function layout(driver: Driver, language: LanguagePreference, theme: ThemeMode, scale: number): Promise<void> {
  uiSignals().language = language;
  await restart(driver);
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  const win = await window.getLastWindow(ctx);
  const orientation = win.getPreferredOrientation();
  const app = ctx.getApplicationContext();
  const original = ctx.config.fontSizeScale ?? 1;
  try {
    if (!applyApplicationColorMode(ctx, theme)) throw new Error('Theme rejected');
    app.setFontSizeScale(scale);
    await screen(driver, language + '-home');
    if (Math.abs((ctx.config.fontSizeScale ?? 1) - scale) > 0.05) throw new Error('Font scale not applied');
    if (uiSignals().width === 'lg') {
      const status = await bounds(driver, 'home-status-card');
      const leftCard = await bounds(driver, 'home-connections-card');
      const rightCard = await bounds(driver, 'home-app-proxy-card');
      const ui = win.getUIContext();
      if (Math.abs(status.left - leftCard.left) > 1 || Math.abs(status.right - rightCard.right) > 1) {
        throw new Error('Quick cards do not reach status card edges');
      }
      if (ui.px2vp(status.right - status.left) >= 310 * scale + 14) {
        if (leftCard.top !== rightCard.top || leftCard.bottom !== rightCard.bottom ||
          Math.abs(ui.px2vp(rightCard.left - leftCard.right) - 14) > 1 ||
          Math.abs((leftCard.right - leftCard.left) - (rightCard.right - rightCard.left)) > 1) {
          throw new Error('Uneven quick card columns');
        }
      } else if (rightCard.top < leftCard.bottom || leftCard.right !== rightCard.right || leftCard.left !== rightCard.left) {
        throw new Error('Narrow overview needs stacked quick cards');
      }
    }
    if (scale >= 1.2 && uiSignals().width === 'sm') {
      const home = await bounds(driver, 'home-profile-row');
      const x = Math.floor((home.left + home.right) / 2);
      await driver.swipe(x, home.top, x, 150, 1200);
      await screen(driver, language + '-cards');
      const first = await bounds(driver, 'home-connections-card');
      const next = await bounds(driver, 'home-app-proxy-card');
      if (next.top < first.bottom || first.left !== next.left || first.right !== next.right) {
        throw new Error('Large text needs full-width cards');
      }
    }
    await tap(driver, 'home-app-proxy-card');
    await required(driver, 'app-proxy-mode-only');
    await tap(driver, 'app-proxy-mode-only');
    await selected(driver, 'app-proxy-mode-only', true);
    const right = await bounds(driver, 'app-proxy-mode-only');
    const left = await bounds(driver, 'app-proxy-mode-except');
    if (right.top < left.bottom && right.left < left.right) throw new Error('Mode overlap');
    await screen(driver, language + '-routing');
    const entry = 'app-proxy-open-manual-row';
    if (!await driver.findComponent(ON.id(entry))) {
      const scroll = await driver.findComponent(ON.type('Scroll'));
      if (scroll) await scroll.scrollToBottom();
    }
    await tap(driver, entry);
    await required(driver, 'manual-bundle-input');
    await screen(driver, language + '-sheet');
    const cancel = await bounds(driver, 'manual-bundle-cancel-btn');
    const submit = await bounds(driver, 'manual-bundle-submit-btn');
    const config = ctx.resourceManager.getConfigurationSync();
    config.locale = language;
    const titleText = ctx.resourceManager.getOverrideResourceManager(config).getStringByNameSync('enter_bundle_names');
    const title = await required(driver, 'sheet-title');
    if (await title.getText() !== titleText) throw new Error('Wrong sheet language: ' + language);
    const area = await title.getBounds();
    if (area.left < cancel.right || area.right > submit.left ||
      area.top < cancel.top - 2 || area.bottom > cancel.bottom + 2) {
      throw new Error('Sheet title outside the action row');
    }
    const rect = win.getWindowProperties().windowRect;
    if (cancel.left < 0 || cancel.right > submit.left || submit.right > rect.width ||
      cancel.top < 0 || submit.bottom > rect.height) throw new Error('Sheet action clipped');
    await tap(driver, 'manual-bundle-cancel-btn');
    await gone(driver, 'manual-bundle-input');
    if (language === 'en') {
      const portrait = rect.height > rect.width;
      await win.setPreferredOrientation(portrait ? window.Orientation.LANDSCAPE : window.Orientation.PORTRAIT);
      const deadline = Date.now() + 4000;
      while (win.getWindowProperties().windowRect.width === rect.width) {
        if (Date.now() > deadline) throw new Error('Rotation not applied');
        await driver.delayMs(100);
      }
      await screen(driver, 'en-rotated');
      const rotated = win.getWindowProperties().windowRect;
      if ((rotated.height > rotated.width) === portrait) throw new Error('Orientation unchanged');
      await selected(driver, 'app-proxy-mode-only', true);
    }
  } finally {
    try {
      await win.setPreferredOrientation(orientation);
    } finally {
      app.setFontSizeScale(original);
      if (!applyApplicationColorMode(ctx, 'system')) throw new Error('Theme cleanup failed');
    }
  }
}

export async function adaptive(driver: Driver): Promise<void> {
  const language = uiSignals().language;
  try {
    await layout(driver, 'zh-Hans', 'light', 1);
    await layout(driver, 'zh-Hant', 'dark', 1);
    await layout(driver, 'en', 'light', 1.3);
  } finally {
    uiSignals().language = language;
  }
}
