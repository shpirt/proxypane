// Fault-test the actual probe Ability after syntax transpilation, without platform APIs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require(process.argv[2]);
const source = fs.readFileSync('spikes/harmony-vpn/entry/src/main/ets/vpn/ProbeVpnAbility.ets', 'utf8');
const output = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS
} }).outputText;
function fixture(start, close) {
  const calls = [];
  const native = { boxStart: start, boxStop: async () => { calls.push('close'); return close; },
    boxSnapshot: () => '{}', processStats: () => '{}' };
  const exports = {};
  vm.runInNewContext(output, { exports, require(name) {
    if (name === '@kit.NetworkKit') return { VpnExtensionAbility: class {} };
    if (name === '@kit.PerformanceAnalysisKit') return { hilog: { error() {} } };
    if (name === '@kit.ArkTS') return { process: { pid: 1 } };
    if (name === 'libnativeprobe.so') return { default: native };
    if (name === './ProbeChannel') return { errorText: error => error.message };
    return {};
  }, clearTimeout, clearInterval, setTimeout, setInterval });
  const ability = new exports.default();
  ability.context = { filesDir: 'private-test-dir' };
  ability.connection = { async destroy() { calls.push('destroy'); } };
  ability.fd = 9;
  ability.inspectFd = () => ({ closed: true, detail: 'test observation' });
  ability.publish = () => calls.push(`publish:${ability.phase}`);
  return { ability, calls };
}
async function main() {
  for (const start of [async () => '{"started":false}', async () => { throw Error('queue failed'); }]) {
    const { ability, calls } = fixture(start, '{"closed":false}');
    await assert.rejects(ability.startBox(ability.connection, undefined));
    await ability.cleanup();
    assert.equal(ability.boxAttempted, true);
    assert.equal(ability.phase, 'failed');
    assert.ok(calls.includes('close'));
    assert.ok(!calls.includes('destroy'));
  }
  {
    const { ability, calls } = fixture(async () => '{"started":false}', '{"closed":true}');
    await assert.rejects(ability.startBox(ability.connection, undefined));
    await ability.cleanup();
    assert.equal(ability.boxAttempted, false);
    assert.equal(ability.phase, 'stopped');
    assert.ok(calls.indexOf('close') < calls.indexOf('destroy'));
  }
  {
    const { ability, calls } = fixture(async () => '', '{"closed":false}');
    ability.boxAttempted = ability.boxRunning = true;
    await ability.cleanup();
    assert.equal(ability.boxRunning, true);
    assert.ok(!calls.includes('destroy'));
  }
  console.log('PASS: probe retains failed core acquisitions and rejects unconfirmed cleanup');
}
const watchdog = setTimeout(() => { console.error('FAIL: probe test hung'); process.exit(1); }, 5000);
main().then(() => clearTimeout(watchdog), error => {
  clearTimeout(watchdog); console.error(error); process.exitCode = 1;
});
