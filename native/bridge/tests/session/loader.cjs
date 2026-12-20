// Do not require fakebox.node: it has its own eager dependency on the test library.
const assert = require('node:assert/strict');
const bridge = require(process.env.PP_BRIDGE_ADDON);
const info = () => JSON.parse(bridge.coreInfo());
const check = () => bridge.checkConfig('{}', '/w');
const dns = () => bridge.sessionSetLocalDns('[]');

async function run(scenario) {
  assert.equal(info().loadState, 'idle');
  await bridge.sessionStop();
  assert.equal(info().loadState, 'idle');
  if (scenario === 'ready') {
    await Promise.all([dns(), check(), check(), dns()]);
    assert.equal(info().loadState, 'ready');
    return;
  }
  const failure = { code: 'core_load_failed' };
  await assert.rejects(check(), failure);
  await assert.rejects(dns(), failure);
  await assert.rejects(bridge.sessionStart(7, '{}', '/w', () => {}), failure);
  await bridge.sessionStop();
  await bridge.sessionDrain();
  assert.equal(info().loadState, 'failed');
  assert.equal(info().linked, false);
}
run(process.argv[2]).then(() => console.log('PASS: loader', process.argv[2])).catch(error => {
  console.error(error);
  process.exit(1);
});
