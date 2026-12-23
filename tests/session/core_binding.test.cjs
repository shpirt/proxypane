// One installation, independent process-local bridge reads. No user configuration or selection store.
const assert = require('node:assert/strict');
const { fake, load } = require('./resolve.cjs');
const { CONTROL_PROTOCOL, parseRequest } = require('@proxypane/contract');
const install = { name: 'example', versionCode: 1000005, updateTime: 1234567890123 };
fake('@kit.AbilityKit', { bundleManager: {
  BundleFlag: { GET_BUNDLE_INFO_DEFAULT: 0 }, getBundleInfoForSelfSync: () => install
} });
const expected = { version: 1, coreId: 'sing-box', familyId: 'sing-box', abi: 'pp-box-7',
  bound: true, linked: true, loadState: 'idle' };
let current = expected;
let accept = true;
let binds = 0;
fake('libproxypane.so', { default: {
  bindCore(...args) {
    assert.deepEqual(args, [expected.coreId, expected.familyId, expected.abi]);
    binds++;
    return accept;
  },
  coreInfo() { return JSON.stringify(current); }
} });
const { bindAppCore, selfInfo } = load('ControlRevision.js');
function revision(change = {}) {
  current = { ...expected, ...change };
  return selfInfo(bindAppCore()).revision;
}
const initial = selfInfo(bindAppCore());
const idle = initial.revision;
assert.equal(initial.versionCode, install.versionCode);
assert.equal(idle, 'pp-control-2/1000005/1234567890123/sing-box/pp-box-7');
assert.equal(parseRequest(JSON.stringify({ v: CONTROL_PROTOCOL, id: 1, m: 'hello', rev: idle })).rev, idle);
assert.equal(revision({ loadState: 'loading' }), idle);
assert.equal(revision({ loadState: 'ready' }), idle);
assert.equal(binds, 3);
for (const change of [{ coreId: 'other' }, { familyId: 'other' }, { abi: 'pp-box-6' },
  { bound: false }, { bound: undefined }, { linked: false }, { loadState: 'failed' }, { loadState: 'unknown' }]) {
  assert.equal(revision(change), '', JSON.stringify(change));
}
accept = false;
assert.equal(revision(), '');
accept = true;
install.updateTime++;
assert.notEqual(revision(), idle);
console.log('PASS: independent process binding and stable control revision');
