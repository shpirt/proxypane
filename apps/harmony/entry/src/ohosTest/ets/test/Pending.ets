import { abilityDelegatorRegistry, Driver, ON } from '@kit.TestKit';
import { inside, nodes, required, restart, tap } from './Actions';

export async function pending(driver: Driver, operation: string, first: string, overlap: () => Promise<void>): Promise<void> {
  AppStorage.setOrCreate(operation, true);
  AppStorage.setOrCreate(operation + '-entered', false);
  AppStorage.setOrCreate(operation + '-expired', false);
  try {
    await tap(driver, first);
    const deadline = Date.now() + 4000;
    while (!AppStorage.get<boolean>(operation + '-entered')) {
      if (Date.now() > deadline) throw new Error('Barrier not entered ' + operation);
      await driver.delayMs(50);
    }
    await overlap();
    if (AppStorage.get<boolean>(operation + '-expired')) throw new Error('No overlap');
  } finally {
    AppStorage.setOrCreate(operation, false);
  }
}

export async function blocked(driver: Driver): Promise<void> {
  await pending(driver, 'ui-policy', 'mode-global-btn', async (): Promise<void> => {
    await tap(driver, 'home-app-proxy-card');
    const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
    const message = ctx.resourceManager.getStringByNameSync('policy_update_pending');
    if (!await driver.waitForComponent(ON.text(message), 1500)) throw new Error('No busy feedback');
    if (await driver.findComponent(ON.id('app-proxy-mode-panel'))) throw new Error('Editor opened');
  });
  await required(driver, 'home-global-exit-row');
  await tap(driver, 'mode-rule-btn');
  await required(driver, 'home-policy-groups-row');
}

export async function rapid(driver: Driver): Promise<void> {
  await nodes(driver);
  await pending(driver, 'ui-node', 'node-0-1', async (): Promise<void> => {
    await tap(driver, 'node-0-2');
    await tap(driver, 'node-0-3');
    // The first choice is published after persistence, not at tap time.
    if (await (await required(driver, 'node-0-2')).isSelected() ||
      await (await required(driver, 'node-0-3')).isSelected()) throw new Error('Early completion');
  });
  if (!await driver.waitForComponent(ON.id('node-0-3').selected(true), 4000)) throw new Error('Lost last tap');
  await restart(driver);
  await nodes(driver);
  await inside(driver, 'node-0-3', 'Dune');
  if (!await (await required(driver, 'node-0-3')).isSelected()) throw new Error('Lost persisted selection');
}
