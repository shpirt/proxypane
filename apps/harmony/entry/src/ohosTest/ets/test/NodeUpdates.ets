import { KeyCode } from '@kit.InputKit';
import { abilityDelegatorRegistry, Driver, ON } from '@kit.TestKit';
import { inside, nodes, required, restart, tab, tap } from './Actions';
import { gone } from './Checks';
import { option, selected } from './Offline';

async function publish(phase: string): Promise<void> {
  const entry = await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility();
  entry.context.eventHub.emit('ui-node-sample', phase);
}

async function closeSheet(driver: Driver, id: string): Promise<void> {
  await required(driver, id);
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Sheet still opening');
  await driver.pressBack();
  await gone(driver, id);
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Sheet still closing');
}

async function focusExit(driver: Driver, id: string): Promise<void> {
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Exit sheet still opening');
  for (let i = 0; i < 8; i++) {
    await driver.triggerKey(KeyCode.KEYCODE_TAB);
    if (await (await required(driver, id)).isFocused()) return;
  }
  throw new Error('Exit not keyboard reachable');
}

async function openExit(driver: Driver): Promise<void> {
  await required(driver, 'home-global-exit-row');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Policy transition still running');
  await tap(driver, 'home-global-exit-row');
  await required(driver, 'global-exit-item-0');
}

export async function nodeUpdates(driver: Driver): Promise<void> {
  await nodes(driver);
  const first = 'node-0-0';
  const second = 'node-0-1';
  await inside(driver, first, 'Atlas');
  await inside(driver, first, 'socks');
  await inside(driver, first, '42 ms');
  await publish('grid');
  await inside(driver, first, 'http');
  await inside(driver, first, '33 ms');
  await tap(driver, 'nodes-sort-btn');
  await closeSheet(driver, 'node-layout-list-btn');
  await option(driver, 'node-layout-list-btn');
  await inside(driver, first, 'http');
  await publish('list');
  await inside(driver, first, 'tls');
  await inside(driver, first, '26 ms');
  await option(driver, 'node-sort-latency-btn');
  await inside(driver, first, 'Beryl');
  await inside(driver, second, 'Atlas');
  await publish('probe');
  await inside(driver, first, 'Atlas');
  await inside(driver, first, '5 ms');
  await inside(driver, second, 'Beryl');
  await tap(driver, second);
  await inside(driver, first, 'Beryl');
  await selected(driver, first, true);
  await restart(driver);
  await nodes(driver);
  await inside(driver, first, 'Beryl');
  await selected(driver, first, true);

  await tab(driver, 'home');
  await tap(driver, 'mode-global-btn');
  await openExit(driver);
  const atlas = 'global-exit-item-2';
  await inside(driver, atlas, 'Atlas');
  await inside(driver, atlas, 'socks');
  await focusExit(driver, atlas);
  await publish('type');
  await inside(driver, atlas, 'http');
  if (!await (await required(driver, atlas)).isFocused()) throw new Error('Focus lost after type');
  await publish('delay');
  await inside(driver, atlas, '17 ms');
  if (!await (await required(driver, atlas)).isFocused()) throw new Error('Focus lost after delay');
  await closeSheet(driver, atlas);
  await openExit(driver);
  await inside(driver, atlas, 'Atlas');
  await tap(driver, atlas);
  await gone(driver, atlas);
  await inside(driver, 'home-global-exit-row', 'Atlas');
  await openExit(driver);
  await selected(driver, atlas, true);
  if (!await driver.findComponent(ON.type('SymbolGlyph').within(ON.id(atlas)))) throw new Error('Missing exit tick');
  const row = await (await required(driver, atlas)).getBounds();
  const x = Math.floor((row.left + row.right) / 2);
  const last = ON.text('Exit-24');
  for (let i = 0; i < 8 && !await driver.findComponent(last); i++) {
    await driver.swipe(x, row.bottom + 2 * (row.bottom - row.top), x, row.top, 3000);
    await driver.waitForIdle(350, 3000);
  }
  const exit = await driver.findComponent(last);
  if (!exit) throw new Error('Last exit not reachable');
  await exit.click();
  await inside(driver, 'home-global-exit-row', 'Exit-24');
}
