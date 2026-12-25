const assert = require('node:assert/strict');
const { fake, load } = require('./resolve.cjs');
const {
  SessionPreferencesStore, defaultSessionPreferences, sanitizeNodeSelections, getProfileNodeSelections, MAX_PREF_BYTES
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
  await nullPrototypeAndWriteFailure();
  console.log('PASS preference startup, preservation and recovery');
})().catch(error => { console.error(error); process.exitCode = 1; });
