import { window } from '@kit.ArkUI';
import { abilityDelegatorRegistry, Driver, ON, Rect } from '@kit.TestKit';
import { required, tab, tap } from './Actions';

export async function gone(driver: Driver, id: string): Promise<void> {
  const end = Date.now() + 3000;
  while (await driver.findComponent(ON.id(id))) {
    if (Date.now() >= end) throw new Error('Still visible ' + id);
    await driver.delayMs(80);
  }
}

export async function bounds(driver: Driver, id: string): Promise<Rect> {
  return (await required(driver, id)).getBounds();
}

export async function keyboard(driver: Driver, shown: boolean): Promise<number> {
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  const win = await window.getLastWindow(ctx);
  const end = Date.now() + 4000;
  do {
    const height = win.getWindowAvoidArea(window.AvoidAreaType.TYPE_KEYBOARD).bottomRect.height;
    if ((height > 0) === shown) return win.getWindowProperties().windowRect.height - height;
    await driver.delayMs(80);
  } while (Date.now() < end);
  throw new Error('Keyboard expected ' + shown);
}

export async function openSetting(driver: Driver, key: string): Promise<void> {
  await tab(driver, 'settings');
  await required(driver, 'settings-dns-row');
  const id = 'settings-' + key + '-row';
  if (!await driver.findComponent(ON.id(id))) {
    const scroll = await driver.findComponent(ON.type('Scroll'));
    if (scroll) await scroll.scrollToBottom();
  }
  await tap(driver, id);
}
