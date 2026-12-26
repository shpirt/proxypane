// Do not require fakebox.node: it has its own eager dependency on the test library.
const assert = require('node:assert/strict');
const bridge = require(process.env.PP_BRIDGE_ADDON);
const info = () => JSON.parse(bridge.coreInfo());
const check = () => bridge.checkConfig('{}', '/w');
const updateNetwork = () => bridge.sessionUpdateNetwork('{"servers":[]}');

async function run(scenario) {
  assert.equal(info().loadState, 'idle');
  const identity = ['sing-box', 'sing-box', 'pp-box-8'];
  for (const invalid of [[], ['other', ...identity.slice(1)], ['sing-box', 'other', identity[2]],
    [...identity, 'extra'], [identity[0], identity[1], 'pp-box-7'], [identity[0], identity[1], 'pp-box-8\0other']]) {
    assert.equal(bridge.bindCore(...invalid), false);
    assert.equal(info().bound, false);
  }
  for (const call of [check, updateNetwork, () => bridge.sessionStart(7, '{}', '/w', () => {}), () => bridge.sessionReload()]) {
    assert.throws(call, { code: 'core_not_bound' });
  }
  assert.equal(bridge.bindCore(...identity), true);
  assert.equal(bridge.bindCore('other', 'sing-box', 'pp-box-8'), false);
  assert.equal(bridge.bindCore(...identity), true);
  assert.equal(info().bound, true);
  await bridge.sessionStop();
  assert.equal(info().loadState, 'idle');
  if (scenario === 'ready') {
    await Promise.all([updateNetwork(), check(), check(), updateNetwork()]);
    assert.equal(info().loadState, 'ready');
    return;
  }
  const failure = { code: 'core_load_failed' };
  await assert.rejects(check(), failure);
  await assert.rejects(updateNetwork(), failure);
  await assert.rejects(bridge.sessionStart(7, '{}', '/w', () => {}), failure);
  await bridge.sessionStop();
  await bridge.sessionDrain();
  assert.equal(info().loadState, 'failed');
  assert.equal(info().linked, false);
  assert.equal(bridge.bindCore('other', 'sing-box', 'pp-box-8'), false);
  assert.equal(info().bound, true);
}
run(process.argv[2]).then(() => console.log('PASS: loader', process.argv[2])).catch(error => {
  console.error(error);
  process.exit(1);
});
