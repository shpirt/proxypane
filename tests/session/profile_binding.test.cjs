// Run the actual selection, projection and reload boundary with injected store reads.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { fake, load, output } = require('./resolve.cjs');
const profiles = require(path.join(output, 'modules/profile-store/Index.js'));
fake('@proxypane/profile-store', profiles);
fake('@proxypane/profile-store/harmony/HarmonyStore', { openProfileStore: context => context.store });
fake('./HarmonyProfileAccess', {
  createProfileManager(store, _dir, inUse, runningId) {
    store.inUse = inUse;
    store.runningId = runningId;
    return store.manager;
  }
});
const { ProfileBinding } = load('ProfileBinding');

test('a failed body read clears offline nodes without applying the selection, then a retry uses the new ref', async () => {
  const meta = { ...new profiles.ProfileMeta(), id: 'b', current: { rev: 2 } };
  const events = [];
  let readable = false;
  const store = {
    manager: { select: async () => meta, selectedId: async () => meta.id, list: async () => [meta] },
    async readBody(ref) {
      assert.equal(ref, 'b:r2');
      if (!readable) throw new profiles.StoreError('integrity', 'fault');
      return '{"outbounds":[{"type":"direct","tag":"direct"}]}';
    }
  };
  const binding = new ProfileBinding({
    context: { store }, disposed: () => false, onShow() {}, onProfile() {},
    session: {
      setSelectedProfile() {}, isSessionConnected: () => true,
      getRunningProfileId: () => 'a', getRunningProfileRef: () => 'a:r1',
      runReloadSelectedProfile: () => events.push('reload ' + binding.selectedRef())
    },
    nodes: { clearOfflineGroups: () => events.push('clear'), projectOfflineGroups: () => events.push('nodes') },
    preferences: { nodeSelectionsFor: () => [] },
    onOfflineRevision: ref => events.push(ref)
  });
  await binding.controller.select(meta.id);
  assert.deepEqual(events, ['', 'clear']);
  assert.ok(binding.controller.snapshot().profileErrorText);
  readable = true;
  await binding.controller.select(meta.id);
  assert.deepEqual(events, ['', 'clear', 'b:r2', 'nodes', 'reload b:r2']);
  assert.equal(binding.controller.snapshot().profileErrorText, '');
});

test('history cleanup runs once on idle and stops if a new session starts or the page exits', () => {
  let busy = true, ref = 'a:r1', disposed = false;
  const guards = [];
  const store = { async sweep(coreIds, check) {
    assert.deepEqual(coreIds, ['sing-box']);
    guards.push(check);
  } };
  const binding = new ProfileBinding({
    context: { store },
    disposed: () => disposed,
    session: { isVpnSessionActive: () => busy, getRunningProfileRef: () => ref }
  });
  binding.onSessionChange();
  busy = false;
  binding.onSessionChange();
  assert.equal(guards.length, 0);
  ref = '';
  binding.onSessionChange();
  binding.onSessionChange();
  assert.equal(guards.length, 1);
  assert.equal(guards[0](), false);
  busy = true;
  binding.onSessionChange();
  assert.equal(guards[0](), true);
  busy = false;
  binding.onSessionChange();
  disposed = true;
  assert.equal(guards[1](), true);
  assert.equal(store.inUse(), true, 'late writes from a disposed entry cannot delete a running revision');
  assert.equal(store.runningId(), '');
});

test('a running revision can be projected independently and discarded if it ends during the read', async () => {
  let running = 'a:r1';
  const store = { async readBody(ref) {
    assert.equal(ref, 'a:r1');
    return '{"outbounds":[{"type":"direct","tag":"direct"}]}';
  } };
  const binding = new ProfileBinding({ context: { store }, disposed: () => false,
    session: { getRunningProfileRef: () => running } });
  const stale = binding.loadCapabilities(running);
  running = 'a:r2';
  assert.equal(await stale, undefined);
  assert.equal(binding.capabilities('a:r1'), undefined);
  running = 'a:r1';
  const caps = await binding.loadCapabilities(running);
  assert.ok(caps);
  assert.equal(binding.capabilities(running), caps);
  assert.equal(binding.selectedRef(), '');
});
