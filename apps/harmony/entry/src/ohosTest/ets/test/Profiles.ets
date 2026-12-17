import { SubscriptionQuota } from '@proxypane/profile-store';
import { defaultSessionPreferences, serializeSessionPreferences } from '@proxypane/contract';
import { HarmonyPreferencesStorage } from '../../../main/ets/control/HarmonyPreferencesStorage';
import { abilityDelegatorRegistry } from '@kit.TestKit';
import { terminateEntry } from './Actions';
import { openProfileStore } from '@proxypane/profile-store/harmony/HarmonyStore';
import { createProfileManager } from '../../../main/ets/control/HarmonyProfileAccess';

export const members = ['Atlas', 'Beryl', 'Cedar', 'Dune', 'Ember', 'Fern', 'Glade', 'Harbor-long-name-0123456789'];

export function profileBody(reverse: boolean): string {
  const names = members.slice();
  if (reverse) names.reverse();
  const filtered = AppStorage.get<boolean>('ui-filter');
  const tags = JSON.stringify(names);
  const groups = [
    `{"type":"selector","tag":"Manual","outbounds":${filtered ? '["Atlas"]' : tags},"default":"Atlas"}`,
    `{"type":"urltest","tag":"Auto","outbounds":${filtered ? '["Beryl"]' : tags}}`
  ];
  if (reverse) groups.reverse();
  const nodes = names.map((name: string): string => {
    const protocol = reverse && name === 'Atlas' ? 'http' : 'socks';
    return `{"type":"${protocol}","tag":"${name}","server":"192.0.2.1","server_port":1080}`;
  });
  const dns = '{"servers":[{"type":"udp","tag":"bootstrap","server":"192.0.2.53"}]}';
  const rules = reverse ? '[{"action":"route","clash_mode":"Global","outbound":"Auto"}]' : '[]';
  return `{"dns":${dns},"outbounds":[${groups.concat(nodes).join(',')}],"route":{"rules":${rules},"final":"Manual"}}`;
}

export async function withProfile(test: () => Promise<void>): Promise<void> {
  const ctx = (await abilityDelegatorRegistry.getAbilityDelegator().getCurrentTopAbility()).context;
  const store = openProfileStore(ctx);
  if ((await store.list()).length !== 0) throw new Error('Expected an empty isolated store');
  const storage = new HarmonyPreferencesStorage(ctx);
  const initial = defaultSessionPreferences();
  if (AppStorage.get<boolean>('ui-capacity')) {
    for (let i = 0; i < 254; i++) initial.appProxyOnlyBundles.push('org.app' + i);
  }
  const defaults = serializeSessionPreferences(initial);
  const previous = storage.readSync() ?? serializeSessionPreferences(defaultSessionPreferences());
  const manager = createProfileManager(store, ctx.filesDir, () => false, () => '');
  const a = await manager.importFile('UI-A', profileBody(false), true);
  try {
    const b = await manager.importFile('UI-B', profileBody(true), false);
    try {
      const quota = new SubscriptionQuota();
      quota.total = 321;
      quota.download = 123;
      await store.touchMetadata(b.meta.id, { quota: quota });
      if (await store.selected() !== a.meta.id) throw new Error('Unexpected active profile');
      // Recreate the ability so the UI reads persisted data through its normal startup path.
      await terminateEntry();
      await storage.write(defaults);
      await test();
    } finally {
      await store.remove(b.meta.id, ['sing-box']);
    }
  } finally {
    try {
      await store.remove(a.meta.id, ['sing-box']);
    } finally {
      await storage.write(previous);
      if (await storage.read() !== previous) throw new Error('Preference cleanup failed');
    }
    if ((await store.list()).length !== 0 || await store.selected() !== '') throw new Error('Cleanup failed');
  }
}
