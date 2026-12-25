// Use the real import and policy adapters. Only storage and HarmonyOS APIs are replaced.
const assert = require('node:assert/strict');
const path = require('node:path');
const { fake, load, output } = require('./resolve.cjs');
const profiles = require(path.join(output, 'modules/profile-store/Index.js'));
fake('@proxypane/profile-store', profiles);
fake('@proxypane/profile-store/harmony/HarmonyStore', { openProfileStore: context => context.store });

async function main() {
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
  const { profileName } = load('HarmonyProfileAccess');
  assert.equal(profileName('file:///100%.json'), '100%');
  assert.equal(profileName('file:///100%25.JSON'), '100%');
  assert.equal(profileName('file:///hello%20world%E2%80%AE.json'), 'hello world');
  assert.equal(profileName('file:///a\u202eb%zz.json'), 'ab%zz');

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
  await assert.rejects(importFile(), { code: 'invalid_profile', detailCode: 'invalid_config' }); // rejects: import skips native check
  for (const code of ['work_unavailable', 'unexpected-private-code']) {
    failure = Object.assign(new Error('invalid_config'), { code });
    await assert.rejects(importFile(), {
      code: 'store_error', detailCode: 'validation_unavailable', message: 'store_error: validation_unavailable'
    });
  }
  failure = Object.assign(new Error('private'), { code: 'core_load_failed' });
  await assert.rejects(importFile(), { code: 'store_error', detailCode: 'core_load_failed' });
  failure = undefined;
  const accepted = await importFile();
  assert.deepEqual(accepted.meta, { nodeCount: 0, appScope: 'all', appCount: 0 });
  assert.deepEqual(calls, Array(5).fill(expected));

  const refs = [];
  store.readBody = async (ref, format) => {
    refs.push(ref);
    assert.deepEqual(format, { family: 'sing-box', dialect: 'sing-box-json' });
    if (ref === 'a:r1') return body;
    throw new Error('missing');
  };
  const { ProfileBinding } = load('ProfileBinding');
  const selfBundle = 'org.custom.signed.app';
  const binding = new ProfileBinding({ context: { store, filesDir: 'sandbox' }, selfBundle, disposed: () => false });
  assert.equal(await binding.validate({}, 'missing:r1'), 'store_error');
  binding.controller.snapshot = () => ({ selectedMeta: { id: 'b', current: { rev: 2 } } });
  const policy = { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' };
  const error = await binding.validate(policy, 'a:r1');
  assert.deepEqual(refs, ['missing:r1', 'a:r1']); // rejects: preflight uses selection
  assert.equal(error, '');
  assert.equal(await binding.validate({ ...policy, appProxyMode: 'except', appProxyBundles: [selfBundle] }, 'a:r1'),
    'unsupported:apps.self_excluded');
  assert.equal(await binding.validate({ ...policy, appProxyMode: 'all' }, 'a:r1'), '');
  assert.equal(calls.length, 5);
  console.log('PASS: native import outcomes and revision-specific offline preflight');
}

process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch(require('../mutation_failure.cjs'));
