import { abilityDelegatorRegistry, Component, Driver, MatchPattern, ON, Rect } from '@kit.TestKit';
import { members } from './Profiles';

async function tile(driver: Driver, index: number): Promise<Component> {
  const id = 'node-0-' + index;
  const row = await driver.findComponent(ON.id(id));
  if (!row || !await driver.findComponent(ON.text(members[index]).within(ON.id(id)))) {
    throw new Error('Wrong member at ' + id);
  }
  return row;
}

async function verify(driver: Driver, index: number, step: number, area: Rect): Promise<void> {
  const name = members[index];
  if (!await driver.waitForComponent(ON.text(' ' + name, MatchPattern.ENDS_WITH).within(ON.id('node-group-0')), 3000)) {
    throw new Error('Missing header ' + name);
  }
  const selected: string[] = [];
  const ticks: string[] = [];
  for (let i = 0; i < members.length; ++i) {
    if (await driver.findComponent(ON.type('SymbolGlyph').within(ON.id('node-0-' + i)))) ticks.push(members[i]);
    if (await (await tile(driver, i)).isSelected()) selected.push(members[i]);
  }
  const cache = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  if (!await driver.screenCapture(cache + '/pp-grid-' + step + '.png', area)) throw new Error('Capture failed');
  if (selected.length !== 1 || selected[0] !== name) {
    throw new Error('N01_STALE header=' + name + ' selected=' + selected.join(','));
  }
  if (ticks.length !== 1 || ticks[0] !== name) throw new Error('Wrong checkmark ' + ticks.join(','));
}

export async function checkGrid(driver: Driver): Promise<void> {
  if (!await driver.waitForComponent(ON.id('node-0-0'), 3000)) throw new Error('No tile');
  if (!await driver.findComponent(ON.text('Manual').within(ON.id('node-group-0')))) throw new Error('Wrong group');
  const first = await (await tile(driver, 0)).getBounds();
  const second = await (await tile(driver, 1)).getBounds();
  const next = await (await tile(driver, 4)).getBounds();
  if (first.top !== second.top || next.top < first.bottom) throw new Error('Grid precondition');
  const area: Rect = { left: first.left, top: first.top, right: Math.max(second.right, next.right), bottom: next.bottom };
  const order = [0, 1, 4, 0];
  for (let step = 0; step < order.length; ++step) {
    const index = order[step];
    if (step > 0) await (await tile(driver, index)).click();
    await verify(driver, index, step, area);
  }
}
