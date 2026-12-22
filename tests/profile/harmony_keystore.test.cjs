// Fault injection at the actual Harmony adapter boundary. No keys or files are created.
const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { fake } = require('../session/resolve.cjs');
const { StoreError } = require(process.argv[2]);

const warnings = [];
const huks = {
  HuksTag: {}, HuksKeyAlg: {}, HuksKeySize: {}, HuksKeyPadding: {},
  HuksCipherMode: {}, HuksAuthStorageLevel: {}, HuksKeyPurpose: {}
};
const cryptoFramework = { CryptoMode: {} };
fake('@kit.UniversalKeystoreKit', { huks });
fake('@kit.CryptoArchitectureKit', { cryptoFramework });
fake('@kit.PerformanceAnalysisKit', { hilog: { warn: (...values) => warnings.push(values) } });
const { hilog } = require('@kit.PerformanceAnalysisKit');
fake('@kit.ArkTS', { util: { TextEncoder, TextDecoder: { create: () => new TextDecoder() } } });
fake('@kit.CoreFileKit', { fileIo: {} });
fake('@kit.AbilityKit', { contextConstant: { AreaMode: { EL2: 2 } } });
const { HuksKeyWrapper, FrameworkAead, openProfileStore } = require(path.join(path.dirname(process.argv[2]), 'harmony/HarmonyStore.js'));
const providerError = code => Object.assign(new Error('private provider detail'), { code });
function storeError(expected) {
  return error => {
    assert.ok(error instanceof StoreError);
    assert.equal(error.code, expected);
    assert.doesNotMatch(error.message, /private provider detail/);
    return true;
  };
}

test('recreated UI entries share one serialized writer only within their own EL2 store', () => {
  const context = { area: 2, filesDir: '/sandbox/a' };
  const writer = openProfileStore(context);
  assert.equal(openProfileStore({ ...context }), writer);
  assert.notEqual(openProfileStore({ ...context, filesDir: '/sandbox/b' }), writer);
  assert.throws(() => openProfileStore({ ...context, area: 1 }), storeError('invalid_argument'));
});

test('random provider setup and incomplete results do not yield usable key material', () => {
  const aead = new FrameworkAead();
  cryptoFramework.createRandom = () => { throw providerError(17620001); };
  assert.throws(() => aead.random(32), storeError('keystore_error'));
  cryptoFramework.createRandom = () => ({ generateRandomSync: () => ({ data: new Uint8Array(1) }) });
  assert.throws(() => aead.random(32), storeError('keystore_error'));
});

const unwrap = () => new HuksKeyWrapper('unused')
  .unwrap(new Uint8Array(60), new Uint8Array(1));

for (const synchronous of [true, false]) {
  test(`finish failure survives ${synchronous ? 'synchronous' : 'asynchronous'} abort and lookup errors`, async t => {
    t.mock.method(Date, 'now', () => synchronous ? 10000 : 15000);
    const calls = [];
    const fail = () => {
      if (synchronous) throw providerError(12000005);
      return Promise.reject(providerError(12000005));
    };
    huks.initSession = async () => ({ handle: 5 });
    huks.finishSession = async () => { throw providerError(12000006); };
    huks.abortSession = handle => { calls.push(['abort', handle]); return fail(); };
    huks.hasKeyItem = () => { calls.push(['lookup']); return fail(); };
    warnings.length = 0;
    await assert.rejects(unwrap(), error => {
      storeError('keystore_error')(error);
      assert.match(error.message, /12000006/);
      return true;
    });
    assert.deepEqual(calls, [['abort', 5], ['lookup']]);
    assert.equal(warnings.length, 2);
    for (const warning of warnings) assert.deepEqual(warning.slice(0, 2), [0xD403, 'PPProfile']);
    assert.doesNotMatch(JSON.stringify(warnings), /private provider detail/);
  });
}

test('broken log sink cannot mask finish failure or interrupt abort and lookup', async t => {
  const calls = [];
  t.mock.method(Date, 'now', () => 20000);
  t.mock.method(hilog, 'warn', () => { calls.push('log'); throw new Error('sink failed'); });
  huks.initSession = async () => ({ handle: 9 });
  huks.finishSession = async () => { throw providerError(12000006); };
  huks.abortSession = async () => { calls.push('abort'); throw providerError(12000005); };
  huks.hasKeyItem = async () => { calls.push('lookup'); throw providerError(12000005); };
  await assert.rejects(unwrap(), storeError('keystore_error'));
  assert.deepEqual(calls, ['abort', 'log', 'lookup', 'log']);
});

test('missing key and unavailable provider stay distinct without a live handle', async () => {
  let aborted = 0;
  huks.abortSession = async () => { aborted++; };
  huks.initSession = async () => { throw providerError(12000011); };
  huks.hasKeyItem = () => { throw providerError(12000005); };
  await assert.rejects(unwrap(), storeError('key_unavailable'));
  huks.initSession = async () => { throw providerError(12000006); };
  await assert.rejects(unwrap(), storeError('keystore_error'));
  huks.hasKeyItem = async () => false;
  await assert.rejects(unwrap(), storeError('key_unavailable'));
  huks.initSession = async () => ({ handle: 7 });
  huks.finishSession = async () => ({ outData: new Uint8Array(32) });
  assert.equal((await unwrap()).length, 32);
  assert.equal(aborted, 0);
});

test('a failed key query never triggers key generation', async () => {
  let created = 0;
  huks.hasKeyItem = async () => { throw providerError(12000005); };
  huks.generateKeyItem = async () => { created++; };
  await assert.rejects(new HuksKeyWrapper('unused').currentKeyId(), storeError('keystore_error'));
  assert.equal(created, 0);
});

test('a missing session handle is not proof of key loss', async () => {
  huks.initSession = async () => ({ handle: 0 });
  huks.finishSession = async () => { throw providerError(12000011); };
  let aborted;
  huks.abortSession = async handle => { aborted = handle; };
  huks.hasKeyItem = async () => true;
  await assert.rejects(unwrap(), storeError('keystore_error'));
  assert.equal(aborted, 0);
  huks.hasKeyItem = async () => false;
  await assert.rejects(unwrap(), storeError('key_unavailable'));
});

for (const step of ['init', 'update', 'doFinal']) {
  test(`crypto operation error at ${step} is classified at the correct stage`, async () => {
    const fail = async () => { throw providerError(17630001); };
    const body = new Uint8Array([1, 2, 3]);
    cryptoFramework.createSymKeyGenerator = () => ({ convertKey: async () => ({}) });
    cryptoFramework.createCipher = () => ({
      init: async () => {},
      update: async () => ({ data: body }),
      doFinal: async () => {},
      [step]: fail
    });
    const aead = new FrameworkAead();
    const open = aead.open(new Uint8Array(32), new Uint8Array(12), new Uint8Array(1), new Uint8Array(19));
    await assert.rejects(open, storeError(step === 'doFinal' ? 'integrity' : 'keystore_error'));
    if (step === 'doFinal') assert.ok(body.every(byte => byte === 0));
  });
}
