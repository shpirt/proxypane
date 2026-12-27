const assert = require('node:assert/strict');
const { fake, load } = require('./resolve.cjs');
const {
  SessionPreferencesStore, defaultSessionPreferences, sanitizeNodeSelections, getProfileNodeSelections, MAX_PREF_BYTES,
  MAX_PREF_GROUPS_PER_PROFILE
} = require('@proxypane/contract');

const saved = { ...defaultSessionPreferences(), themeMode: 'dark', nodeSelections: { saved: { group: 'node' } },
  appProxyOnlyBundles: ['org.example.keep'] };

async function startup() {
  const writes = [];
  let release, reads = 0;
  const slow = new Promise(resolve => { release = resolve; });
  const store = new SessionPreferencesStore({
    read: () => { reads++; return slow; },
    write: async data => writes.push(JSON.parse(data))
  });
  const first = store.load();
  const second = store.load();
  const changes = [store.updateNodeLayout('list'), store.setNodeSelection('other', 'a', 'b')];
  const policy = { ...saved.policy, routingMode: 'direct' };
  changes.push(store.updatePolicy(policy));
  policy.routingMode = 'rule';
  assert.equal(writes.length, 0, 'startup must not write a partial snapshot');
  release(JSON.stringify(saved));
  const expected = { ...saved, nodeLayout: 'list', nodeSelections: { ...saved.nodeSelections, other: { a: 'b' } },
    policy: { ...saved.policy, routingMode: 'direct' } };
  assert.deepEqual(structuredClone(await first), expected);
  assert.deepEqual(structuredClone(await second), expected);
  assert.equal(reads, 1);
  assert.deepEqual(await Promise.all(changes), [true, true, true]);
  assert.deepEqual(writes, [expected]);
}

async function unreadable() {
  for (const invalid of [null, '', '{', '[]', '{"version":99}']) {
    let readsFailed = 0, writes = 0, disk = JSON.stringify(saved);
    const store = new SessionPreferencesStore({
      read: async () => { if (disk === null) throw Error('io'); return disk; },
      write: async data => { writes++; disk = data; }
    }, () => assert.fail('no write was attempted'), () => readsFailed++);
    await store.load();
    disk = invalid;
    const loading = store.load();
    const during = store.updateThemeMode('light');
    assert.deepEqual(structuredClone(await loading), { ...saved, themeMode: 'light' });
    assert.equal(await during, false);
    assert.equal(await store.updateNodeLayout('list'), false);
    store.updateAppProxyLists(['org.example.bypass'], []);
    assert.deepEqual(store.current().appProxyBypassBundles, ['org.example.bypass']);
    assert.equal(readsFailed, 1);
    assert.equal(writes, 0);
    assert.equal(disk, invalid);
    disk = JSON.stringify(saved);
    assert.deepEqual(structuredClone(await store.load()), saved);
    assert.equal(await store.updateThemeMode('light'), true);
    assert.deepEqual(JSON.parse(disk), { ...saved, themeMode: 'light' });
  }
}

async function failureFeedback() {
  let generic = 0;
  const store = new SessionPreferencesStore({
    read: async () => undefined,
    write: async () => { throw Error('disk'); }
  }, () => generic++);
  const select = () => store.setNodeSelection('profile', 'group', 'node', 'caller');
  assert.equal(await select(), false);
  assert.equal(generic, 0, 'the node controller reports the partial success');
  for (const write of [
    () => store.updateNodeLayout('list', 'caller'),
    () => store.updateNodeSortMode('default', 'caller'),
    () => store.updateThemeMode('dark', 'caller'),
    () => store.updateNodeProbeUrl('https://example.org/', 'caller')
  ]) {
    assert.equal(await write(), false);
    assert.equal(generic, 0, 'a specific failure must not also raise a generic error');
  }
  assert.deepEqual(await Promise.all([select(), store.updateThemeMode('light')]), [false, false]);
  assert.equal(generic, 1, 'another change in the same batch still gets its failure');
  assert.equal(await store.setNodeSelection('profile', 'group', 'other'), false);
  assert.equal(generic, 2, 'a global exit change has no node-specific receipt');
}

async function fullGroupSelection() {
  const groups = Object.fromEntries(Array.from({ length: MAX_PREF_GROUPS_PER_PROFILE }, (_, i) => [`group-${i}`, 'old']));
  let disk = JSON.stringify({ ...saved, nodeSelections: { saved: groups } });
  let writes = 0, generic = 0;
  const store = new SessionPreferencesStore({
    read: async () => disk,
    write: async data => { writes++; disk = data; }
  }, () => generic++);
  const loading = store.load();
  const renamed = store.setNodeSelection('saved', 'new-subscription-group', 'new', 'caller');
  const existing = store.setNodeSelection('saved', 'group-0', 'new', 'caller');
  await loading;
  assert.deepEqual(await Promise.all([renamed, existing]), [false, true]);
  assert.equal(generic, 0);
  assert.equal(await store.setNodeSelection('saved', 'new-subscription-group', 'new'), false);
  assert.equal(generic, 1);
  assert.equal(writes, 1, 'only the existing group can be saved at capacity');
  const expected = { ...groups, 'group-0': 'new' };
  assert.deepEqual(structuredClone(store.nodeSelectionsFor('saved')), expected);
  assert.deepEqual(JSON.parse(disk).nodeSelections.saved, expected);
}

async function queuedFeedback() {
  for (const [themeFeedback, layoutFeedback, failedWrite, expected, notifications, applied = true] of [
    ['caller', 'store', 2, [true, false], 1],
    ['store', 'caller', 2, [true, false], 0],
    ['store', 'caller', 1, [true, true], 0],
    ['caller', 'store', 1, [false, true], 0, false]
  ]) {
    let writes = 0, generic = 0, disk;
    const store = new SessionPreferencesStore({
      read: async () => disk,
      write: async data => {
        if (++writes === failedWrite) throw Error('disk');
        disk = data;
      }
    }, () => generic++);
    const theme = store.updateThemeMode('dark', themeFeedback, applied);
    const layout = store.updateNodeLayout('list', layoutFeedback);
    assert.deepEqual(await Promise.all([theme, layout]), expected);
    assert.equal(generic, notifications);
    assert.equal(JSON.parse(disk).themeMode, applied ? 'dark' : 'system');
    assert.equal(JSON.parse(disk).nodeLayout, failedWrite === 2 ? 'grid' : 'list');
  }
}

async function themePersistence() {
  let disk = JSON.stringify(saved), writable = false;
  const store = new SessionPreferencesStore({
    read: async () => disk,
    write: async data => {
      if (!writable) throw Error('disk');
      disk = data;
    }
  });
  await store.load();
  const choose = (mode, applied) => store.updateThemeMode(mode, 'caller', applied);
  assert.equal(await choose('light', false), false);
  assert.equal(store.current().themeMode, 'dark', 'a rejected and unsaved theme must be discarded');
  writable = true;
  assert.equal(await store.updateNodeLayout('list'), true);
  assert.deepEqual(JSON.parse(disk), { ...saved, nodeLayout: 'list' });

  writable = false;
  assert.deepEqual(await Promise.all([choose('light', true), choose('system', false), choose('dark', false)]),
    [false, false, false]);
  assert.equal(store.current().themeMode, 'light', 'keep the last applied theme across consecutive failures');
  writable = true;
  assert.equal(await choose('system', false), true);
  assert.equal(store.current().themeMode, 'system');
  assert.equal((await store.load()).themeMode, 'system', 'a saved theme is restored on the next launch');

  const first = choose('light', false);
  writable = false;
  assert.deepEqual(await Promise.all([first, choose('dark', false)]), [true, false]);
  assert.equal(store.current().themeMode, 'light', 'the earlier successful save survives a later failure');
  writable = true;
  const pending = choose('system', false);
  writable = false;
  assert.deepEqual(await Promise.all([pending, choose('dark', true)]), [true, false]);
  assert.equal(store.current().themeMode, 'dark', 'an earlier save cannot replace a newer applied theme');
}

async function storageErrors() {
  let failure, size = 0, closed = 0, writes = 0;
  fake('@kit.CoreFileKit', { fileIo: {
    OpenMode: { READ_ONLY: 0 },
    openSync() { if (failure) throw failure; return { fd: 4 }; },
    statSync: () => ({ size }),
    closeSync() { closed++; }
  } });
  fake('@kit.AbilityKit', { contextConstant: { AreaMode: { EL2: 2 } } });
  fake('@kit.ArkTS', { util: { TextEncoder: class { encodeInto() { return new Uint8Array(1); } } } });
  fake('@proxypane/profile-store/harmony/HarmonyFileIo', { writeAtomicBytesSync: () => writes++ });
  const { HarmonyPreferencesStorage } = load('HarmonyPreferencesStorage');
  const storage = new HarmonyPreferencesStorage({ area: 2, filesDir: '/sandbox' });
  const store = new SessionPreferencesStore(storage);
  failure = { code: 13900002 };
  assert.equal(storage.readSync(), undefined);
  await store.load();
  assert.equal(await store.updateThemeMode('dark'), true);
  failure = { code: 13900012 };
  assert.throws(() => storage.readSync(), e => e === failure);
  await store.load();
  assert.equal(await store.updateThemeMode('light'), false);
  failure = undefined;
  for (size of [0, MAX_PREF_BYTES + 1]) {
    assert.throws(() => storage.readSync(), /invalid_preferences_size/);
    await store.load();
    assert.equal(await store.updateNodeLayout('list'), false);
  }
  assert.equal(closed, 4);
  assert.equal(writes, 1);
}

async function nullPrototypeAndWriteFailure() {
  assert.equal(Object.getPrototypeOf(sanitizeNodeSelections(null)), null);
  assert.equal(Object.getPrototypeOf(getProfileNodeSelections(defaultSessionPreferences(), 'missing')), null);
  assert.equal(Object.getPrototypeOf(getProfileNodeSelections(defaultSessionPreferences(), 'bad/id')), null);

  const unhandled = [];
  const listener = reason => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  try {
    let failWrite = true;
    let failureCallbacks = 0;
    const store = new SessionPreferencesStore({
      read: async () => undefined,
      write: async () => {
        if (failWrite) throw new Error('disk full');
      }
    }, () => {
      failureCallbacks++;
      throw new Error('notify failed');
    });
    await store.load();
    assert.equal(await store.updateThemeMode('dark'), false);
    assert.equal(failureCallbacks, 1);
    failWrite = false;
    assert.equal(await store.updateThemeMode('light'), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', listener);
  }
}

(async () => {
  await startup();
  await storageErrors();
  await unreadable();
  await failureFeedback();
  await fullGroupSelection();
  await queuedFeedback();
  await themePersistence();
  await nullPrototypeAndWriteFailure();
  console.log('PASS preference startup, preservation and recovery');
})().catch(error => { console.error(error); process.exitCode = 1; });
