import { abilityDelegatorRegistry, Driver, ON } from '@kit.TestKit';
import { appLabel, required, tab, tap } from './Actions';
import { bounds } from './Checks';
import { selected } from './Offline';

async function geometry(driver: Driver): Promise<string> {
  const first = await bounds(driver, 'profile-quota-0');
  const second = await bounds(driver, 'profile-quota-1');
  if (first.left !== second.left || first.right !== second.right) throw new Error('Misaligned quota columns');
  const edges: number[] = [first.left, first.right, first.top, first.bottom, second.top, second.bottom];
  for (const id of ['profile-card-0', 'profile-card-1', 'profile-refresh-1', 'profile-more-1']) {
    const rect = await bounds(driver, id);
    edges.push(rect.left, rect.top, rect.right, rect.bottom);
  }
  return edges.join(',');
}

async function capture(driver: Driver, phase: string, baseline: string): Promise<void> {
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Unstable ' + phase);
  if (await geometry(driver) !== baseline) throw new Error('Profile layout moved ' + phase);
  if (await driver.findComponent(ON.text(await appLabel('in_use')))) throw new Error('Unexpected running label');
  const cache = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
  if (!await driver.screenCapture(cache + '/profile-' + phase + '.png')) throw new Error('Missing ' + phase);
}

export async function profileCards(driver: Driver): Promise<void> {
  await tab(driver, 'profiles');
  await selected(driver, 'profile-select-0', true);
  await required(driver, 'profile-check-0');
  const time = await (await required(driver, 'profile-time-1')).getText();
  if (!time.trim()) throw new Error('Missing update time');
  if (!await driver.waitForIdle(400, 3500)) throw new Error('Profiles still opening');
  const baseline = await geometry(driver);
  await tap(driver, 'profile-select-1');
  await selected(driver, 'profile-select-1', true);
  await selected(driver, 'profile-select-0', false);
  await required(driver, 'profile-check-1');
  if (await driver.findComponent(ON.id('profile-check-0'))) throw new Error('Stale selection');
  const entry = await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility();
  try {
    await capture(driver, 'normal', baseline);
    if (await driver.findComponent(ON.id('profile-pending-1'))) throw new Error('Pending while offline');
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
}
