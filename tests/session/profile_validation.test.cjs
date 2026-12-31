// Use the real import and policy adapters. Only storage and HarmonyOS APIs are replaced.
const assert = require('node:assert/strict');
const path = require('node:path');
const { fake, load, output } = require('./resolve.cjs');
const profiles = require(path.join(output, 'modules/profile-store/Index.js'));
fake('@proxypane/profile-store', profiles);
fake('@proxypane/profile-store/harmony/HarmonyStore', {
  openProfileStore: context => context.store,
  storeRoot: context => context.root,
  openProfileReaderAt: root => root.reader
});

async function main() {
  fake('@kit.ArkTS', { taskpool: { execute: (run, ...args) => run(...args) } });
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
  const unsupported = JSON.stringify({ ...JSON.parse(body), outbounds: [{ type: 'tor', tag: 'direct' }] });
  await assert.rejects(manager.importFile('example', unsupported, false),
    { code: 'invalid_profile', detailCode: 'unsupported:outbound.tor' });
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
  // Detail reads the requested revision and never checks the native core, selection or running policy.
  const { loadProfileCompatibility } = load('ProfileCompatibility');
  const context = { root: { reader: store } };
  assert.deepEqual(await loadProfileCompatibility(context, 'a:r1'), []);
  assert.equal(await loadProfileCompatibility(context, 'missing:r1'), null);
  assert.deepEqual(refs.slice(-2), ['a:r1', 'missing:r1']);
  store.readBody = async () => '{}';
  assert.equal(await loadProfileCompatibility(context, 'bad:r1'), null);
  const evaluate = extra => {
    store.readBody = async () => JSON.stringify({ ...JSON.parse(body), ...extra });
    return loadProfileCompatibility(context, 'a:r2');
  };
  const route = { final: 'direct', find_process: true };
  assert.deepEqual(await evaluate({ route }), ['process']);
  assert.deepEqual(await evaluate({ route: { ...route, default_network_type: 'wifi' } }), ['process', 'network']);
  assert.deepEqual(await evaluate({ route: { final: 'direct', default_network_type: 'cellular' } }), ['network']);
  assert.deepEqual(await evaluate({ inbounds: [{ type: 'tun', include_package: ['org.example'] }] }), []);
  assert.deepEqual(await evaluate({
    inbounds: [{ type: 'tun', mtu: 1400, auto_route: true }],
    log: { output: 'ignored.log' }, experimental: { clash_api: { secret: 'example' } },
    route: { ...route, rules: [{ process_name: 'example', action: 'reject' }] }
  }), ['process', 'managed', 'ignored']);
  assert.equal(calls.length, 5);
  console.log('PASS: native import outcomes and revision-specific offline preflight');
}

process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch(require('../mutation_failure.cjs'));
