import { uiSignals } from './UiSignals';
import { settingsSignals } from './SettingsSignals';
import { SubscriptionQuota } from '@proxypane/profile-store';
import { defaultSessionPreferences, MAX_ONLY_OTHER_APPS, serializeSessionPreferences } from '@proxypane/contract';
import { HarmonyPreferencesStorage } from '../../../main/ets/control/HarmonyPreferencesStorage';
import { abilityDelegatorRegistry } from '@kit.TestKit';
import { terminateEntry } from './Actions';
import { openProfileStore } from '@proxypane/profile-store/harmony/HarmonyStore';
import { createProfileManager } from '../../../main/ets/control/HarmonyProfileAccess';

// Only the build that replaces the HTTP transport arms subscription tests.
const fixtureUrl = '';

export const members = ['Atlas', 'Beryl', 'Cedar', 'Dune', 'Ember', 'Fern', 'Glade', 'Harbor-long-name-0123456789'];

export function profileBody(reverse: boolean, extraExits: number = 0): string {
  const names = members.slice();
  if (reverse) names.reverse();
  const filtered = uiSignals().filtered;
  const tags = JSON.stringify(names);
  const groups = [
    `{"type":"selector","tag":"Manual","outbounds":${filtered ? '["Atlas"]' : tags},"default":"Atlas"}`,
    `{"type":"urltest","tag":"Auto","outbounds":${filtered ? '["Beryl"]' : tags}}`
  ];
  if (reverse) groups.reverse();
  // Additional global exits are not members of the groups exercised by the grid tests.
  for (let i = 1; i <= extraExits; i++) names.push('Exit-' + i);
  const nodes = names.map((name: string): string => {
    const protocol = reverse && name === 'Atlas' ? 'http' : 'socks';
    return `{"type":"${protocol}","tag":"${name}","server":"192.0.2.1","server_port":1080}`;
  });
  const dns = '{"servers":[{"type":"udp","tag":"bootstrap","server":"192.0.2.53"}]}';
  const rules = reverse ? '[{"action":"route","clash_mode":"Global","outbound":"Auto"}]' : '[]';
  return `{"dns":${dns},"outbounds":[${groups.concat(nodes).join(',')}],"route":{"rules":${rules},"final":"Manual"}}`;
}

export async function withProfile(test: () => Promise<void>, withQuotaA: boolean = false, subscriptionB: boolean = false,
  twoSubscriptions: boolean = false, extraExits: number = 0): Promise<void> {
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  const store = openProfileStore(ctx);
  if ((await store.list()).length !== 0) throw new Error('Expected an empty isolated store');
  const storage = new HarmonyPreferencesStorage(ctx);
  const initial = defaultSessionPreferences();
  if (settingsSignals().capacity) {
    for (let i = 0; i < MAX_ONLY_OTHER_APPS - 2; i++) initial.appProxyOnlyBundles.push('org.app' + i);
  }
  const defaults = serializeSessionPreferences(initial);
  const previous = storage.readSync() ?? serializeSessionPreferences(defaultSessionPreferences());
  const manager = createProfileManager(store, ctx.filesDir, () => false, () => '');
  const owned: string[] = [];
  let failure: Error | undefined = undefined;
  let cleaned = true;
  try {
    const a = twoSubscriptions ?
      await manager.addSubscription('Work profile · Asia Pacific · Primary 01', fixtureUrl + '/second', true) :
      await manager.importFile('UI-A', profileBody(false, extraExits), true);
    owned.push(a.meta.id);
    const b = subscriptionB ? await manager.addSubscription('UI-B', fixtureUrl, false) :
      await manager.importFile('UI-B', profileBody(true), false);
    owned.push(b.meta.id);
    if (withQuotaA) {
      const initialQuota = new SubscriptionQuota();
      initialQuota.total = 654;
      initialQuota.download = 234;
      if (twoSubscriptions) {
        initialQuota.download = 571120000;
        initialQuota.total = 500000000000;
        initialQuota.expire = 1893456000;
      }
      await store.touchMetadata(a.meta.id, { quota: initialQuota });
    }
    const quota = new SubscriptionQuota();
    quota.total = 321;
    quota.download = 123;
    if (twoSubscriptions) {
      quota.download = 100000000000;
      quota.total = 500000000000;
      quota.expire = 1900000000;
    }
    await store.touchMetadata(b.meta.id, { quota: quota });
    if (await store.selected() !== a.meta.id) throw new Error('Unexpected active profile');
    await terminateEntry();
    await storage.write(defaults);
    await test();
    if (subscriptionB && await store.selected() !== b.meta.id) throw new Error('Subscription ID changed');
  } catch (error) {
    failure = error as Error;
  } finally {
    // Attempt every restoration independently. Never replace the original assertion.
    for (const id of owned.reverse()) {
      try {
        await store.remove(id, ['sing-box']);
      } catch (_) {
        cleaned = false;
      }
    }
    try {
      await storage.write(previous);
      if (await storage.read() !== previous) cleaned = false;
    } catch (_) {
      cleaned = false;
    }
    try {
      if ((await store.list()).length !== 0 || await store.selected() !== '') cleaned = false;
    } catch (_) {
      cleaned = false;
    }
  }
  // Fault control: report a failed readback only after real restoration has completed.
  if (abilityDelegatorRegistry.getArguments().parameters['-s probe'] === 'cleanup') cleaned = false;
  if (!cleaned || failure) {
    const message = failure ? failure.message : 'SCENARIO_PASSED';
    throw new Error((cleaned ? 'FIXTURE_OK|' : 'FIXTURE_FAILED|') + message);
  }
}
