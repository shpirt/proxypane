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

test('offline validation uses the native code and never stores error text', async () => {
  fake('@kit.ArkTS', {});
  fake('@kit.CoreFileKit', {});
  fake('@proxypane/profile-store/harmony/HarmonyFileIo', {});
  fake('@proxypane/profile-store/harmony/HarmonySubscriptionTransport', { HarmonySubscriptionTransport: class {} });
  let failure = Object.assign(new Error('accessToken=placeholder'), { code: 'invalid_config' });
  const calls = [];
  fake('libproxypane.so', { default: { checkConfig(...args) {
    calls.push(args);
    if (failure === undefined) return Promise.resolve();
    if (failure.code === 'work_unavailable') throw failure;
    return Promise.reject(failure);
  } } });
  const { createProfileManager } = load('HarmonyProfileAccess');
  const store = {
    async create(input, validate) {
      const result = await validate(input.body);
      if (!result.ok) throw new profiles.StoreError('invalid_profile', result.code);
      return { nodeCount: input.nodeCount, appScope: input.appScope, appCount: input.appCount };
    }
  };
  const manager = createProfileManager(store, 'sandbox', () => false, () => '');
  const body = JSON.stringify({
    dns: { servers: [{ type: 'local', tag: 'local' }] },
    outbounds: [{ type: 'direct', tag: 'direct' }],
    route: { final: 'direct' }
  });
  const importFile = () => manager.importFile('example', body, false);
  await assert.rejects(manager.importFile('example', '{}', false),
    { code: 'invalid_profile', detailCode: 'missing:dns.servers' });
  assert.deepEqual(calls, []);
  const expected = [require('@proxypane/vpn').deriveProfileCheck(body).config, 'sandbox'];
  await assert.rejects(importFile(), { code: 'invalid_profile', detailCode: 'invalid_config' });
  for (const code of ['work_unavailable', 'unexpected-private-code']) {
    failure = Object.assign(new Error('invalid_config'), { code });
    await assert.rejects(importFile(), {
      code: 'store_error', detailCode: 'validation_unavailable', message: 'store_error: validation_unavailable'
    });
  }
  failure = undefined;
  const accepted = await importFile();
  assert.deepEqual(accepted.meta, { nodeCount: 0, appScope: 'all', appCount: 0 });
  assert.deepEqual(calls, [expected, expected, expected, expected]);
});

test('validation reads the supplied revision even when no selection has loaded', async () => {
  const refs = [];
  const store = { async readBody(ref) { refs.push(ref); throw new Error('missing'); } };
  const binding = new ProfileBinding({ context: { store }, disposed: () => false });
  assert.equal(await binding.validate({}, 'a:r1'), 'store_error');
  assert.deepEqual(refs, ['a:r1']);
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

test('local import names tolerate malformed escapes and strip directional controls', () => {
  const { profileName } = load('HarmonyProfileAccess');
  assert.equal(profileName('file:///100%.json'), '100%');
  assert.equal(profileName('file:///100%25.JSON'), '100%');
  assert.equal(profileName('file:///hello%20world%E2%80%AE.json'), 'hello world');
  assert.equal(profileName('file:///a\u202eb%zz.json'), 'ab%zz');
});
