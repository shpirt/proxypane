import { profileCards, profileSubscriptions } from './ProfileCards';
import { uiSignals } from './UiSignals';
import { homeUpdates } from './HomeUpdates';
import { settingsSignals } from './SettingsSignals';
import { nodeUpdates } from './NodeUpdates';
import { monitoringSignals } from './MonitoringSignals';
import { adaptive } from './Adaptive';
import { visualMode } from './Visual';
import { filter, settings, apps, appsWithoutProfiles, capacity, catalog } from './Settings';
import { visualLogs, connections, connectionUpdates, keyboardEmpty, keyboardLong, logUpdates, processLogs } from './Monitoring';
import { blocked, profileRefresh, rapid } from './Pending';
import { abilityDelegatorRegistry, Driver, ON } from '@kit.TestKit';
import { describe, expect, it } from '@ohos/hypium';
import { launch, nodes, required, tab } from './Actions';
import { checkGrid } from './Grid';
import { withProfile } from './Profiles';
import { editProfile, modes, profiles, reorder } from './Offline';

async function withEvidence(scenario: () => Promise<void>): Promise<void> {
  try {
    await scenario();
  } catch (error) {
    // Preserve the original assertion even when the device cannot take a screenshot.
    const token = abilityDelegatorRegistry.getArguments().parameters['-s evidence'];
    if (token && /^[a-f0-9]{24}$/.test(token)) {
      try {
        const dir = abilityDelegatorRegistry.getAbilityDelegator().getAppContext().cacheDir;
        if (!await Driver.create().screenCapture(dir + '/failure-' + token + '.png')) {
          console.warn('UI failure capture unavailable');
        }
      } catch (_) {
        console.warn('UI failure capture unavailable');
      }
    }
    throw error as Error;
  }
}

async function offline(scenario: (driver: Driver) => Promise<void>, withQuotaA: boolean = false,
  subscriptionB: boolean = false, twoSubscriptions: boolean = false): Promise<void> {
  await withEvidence(async (): Promise<void> => {
    const initial = await launch();
    await required(initial, 'home-import-local-btn');
    if (scenario === apps) await appsWithoutProfiles(initial);
    if (scenario === profiles) {
      await tab(initial, 'profiles');
      await required(initial, 'profiles-empty-add-btn');
      await required(initial, 'profiles-refresh-all-btn');
    }
  });
  await withProfile(async (): Promise<void> => {
    // Capture the failing screen before removing the profiles or restoring preferences.
    await withEvidence(async (): Promise<void> => {
      const driver = await launch();
      await required(driver, 'home-status-card');
      const width = abilityDelegatorRegistry.getArguments().parameters['-s width'];
      if (width && uiSignals().width !== width) throw new Error('Wrong window breakpoint');
      await scenario(driver);
    });
  }, withQuotaA, subscriptionB, twoSubscriptions, scenario === nodeUpdates ? 24 : 0);
}

async function monitoring(scenario: (driver: Driver) => Promise<void>, fixture: 'connections' | 'logs'): Promise<void> {
  const signals = monitoringSignals();
  signals.connections = fixture === 'connections';
  signals.longLogs = fixture === 'logs';
  try {
    await offline(scenario);
  } finally {
    signals.connections = false;
    signals.longLogs = false;
    signals.logFailure = false;
    signals.connectionFailure = false;
    signals.historyFailure = false;
    signals.sampleStep = 0;
    signals.logCount = 120;
    signals.failNextPage = false;
    signals.lastPage = 0;
    signals.closeId = '';
    signals.toast = '';
    signals.share = '';
  }
}

export default function suite(): void {
  describe('ProxyPane', () => {
    it('Home', 0, async () => {
      await withEvidence(async (): Promise<void> => {
        const probe = abilityDelegatorRegistry.getArguments().parameters['-s probe'];
        const driver = await launch();
        const id = probe === 'missing' ? 'missing-control' : 'home-import-local-btn';
        if (!await driver.waitForComponent(ON.id(id), 5000)) throw new Error('Missing ' + id);
        expect(probe === 'assert').assertFalse();
      });
    });

    it('N01', 0, async () => {
      await offline(async (driver: Driver): Promise<void> => {
        await nodes(driver);
        await checkGrid(driver);
      });
    });
    it('N02', 0, async () => { await offline(reorder); });
    it('P01', 0, async () => { await offline(profiles); });
    it('P02', 0, async () => { await offline(editProfile, false, true); });
    it('P03', 0, async () => { await offline(profileCards, true, true); });
    it('P04', 0, async () => { await offline(profileSubscriptions, true, true, true); });
    it('P05', 0, async () => { await offline(profileRefresh, false, true); });
    it('H03', 0, async () => { await offline(homeUpdates); });
    it('H02', 0, async () => { await offline(blocked); });
    it('N03', 0, async () => { await offline(rapid); });
    it('N05', 0, async () => { await offline(nodeUpdates); });
    it('N04', 0, async () => {
      uiSignals().filtered = true;
      try {
        await offline(filter);
      } finally {
        uiSignals().filtered = false;
      }
    });
    it('S01', 0, async () => { await offline(settings); });
    it('A01', 0, async () => { await offline(apps); });
    it('A01Capacity', 0, async () => {
      const signals = settingsSignals();
      signals.capacity = true;
      try {
        await offline(capacity);
      } finally {
        signals.capacity = false;
      }
    });
    it('A02', 0, async () => { await offline(catalog); });
    it('C01', 0, async () => {
      await monitoring(connections, 'connections');
    });
    it('C02', 0, async () => {
      await monitoring(connectionUpdates, 'connections');
    });
    it('L01Empty', 0, async () => { await offline(keyboardEmpty); });
    it('L01Long', 0, async () => {
      await monitoring(keyboardLong, 'logs');
    });
    it('L02', 0, async () => {
      await monitoring(processLogs, 'logs');
    });
    it('L03', 0, async () => {
      await monitoring(logUpdates, 'logs');
    });
    it('V02', 0, async () => { await offline(adaptive); });
    it('V01Logs', 0, async () => {
      await monitoring(visualLogs, 'logs');
    });
    it('V01', 0, async () => { await offline(visualMode); });
    it('H01', 0, async () => { await offline(modes, true); });
  });
}
