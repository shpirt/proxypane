const assert = require('node:assert/strict');
const path = require('node:path');
const { HarmonyTunnel } = require(path.join(path.dirname(process.argv[2]), 'HarmonyTunnel.js'));
function fixture() {
  const calls = [];
  const config = { addresses: [] }; // synthetic; this test exercises ownership, not valid VPN policy
  const connection = {
    async create(value) { assert.equal(value, config); calls.push('create'); return 9; },
    async protect(fd) { calls.push(`protect:${fd}`); },
    async destroy() { calls.push('destroy'); }
  };
  const tunnel = new HarmonyTunnel(() => { calls.push('factory'); return connection; }, config);
  return { tunnel, connection, calls };
}
async function main() {
  {
    const f = fixture(); await f.tunnel.close(); assert.deepEqual(f.calls, []);
    await assert.rejects(f.tunnel.protect(9), /invalid_protection/);
    assert.equal(await f.tunnel.open(), 9);
    await assert.rejects(f.tunnel.open(), /tunnel_already_opening/);
    await f.tunnel.protect(10); await f.tunnel.close(); await f.tunnel.close();
    await assert.rejects(f.tunnel.protect(10), /invalid_protection/);
    assert.deepEqual(f.calls, ['factory', 'create', 'protect:10', 'destroy']);
  }
  {
    const f = fixture(); f.connection.create = async () => { throw new Error('create failed'); };
    await assert.rejects(f.tunnel.open(), /create failed/);
    await f.tunnel.close(); assert.equal(f.calls.at(-1), 'destroy');
  }
  {
    const f = fixture(); await f.tunnel.open();
    f.connection.destroy = async () => { throw new Error('destroy failed'); };
    await assert.rejects(f.tunnel.close(), /destroy failed/);
    await assert.rejects(f.tunnel.protect(10), /invalid_protection/);
    await assert.rejects(f.tunnel.open(), /tunnel_already_opening/);
    f.connection.destroy = async () => { f.calls.push('retry-destroy'); };
    await f.tunnel.close(); assert.equal(f.calls.at(-1), 'retry-destroy');
  }
  for (const fd of [-1, NaN, 0.5, 2147483648]) {
    const f = fixture(); f.connection.create = async () => fd;
    await assert.rejects(f.tunnel.open(), /invalid_tun_fd/); await f.tunnel.close();
    assert.equal(f.calls.at(-1), 'destroy');
  }
  {
    const f = fixture(); await f.tunnel.open();
    for (const fd of [-1, NaN, 0.5, 2147483648]) await assert.rejects(f.tunnel.protect(fd), /invalid_protection/);
    f.connection.protect = async () => { throw new Error('platform protect failed'); };
    await assert.rejects(f.tunnel.protect(10), /platform protect failed/); await f.tunnel.close();
  }
  {
    const { fake, load } = require('./resolve.cjs');
    let deliver, stopped = 0, cleanups = 0;
    const subscriber = {};
    fake('@kit.PerformanceAnalysisKit', { hilog: { warn() {} } });
    fake('@kit.BasicServicesKit', { commonEventManager: {
      Support: { COMMON_EVENT_SCREEN_OFF: 'off', COMMON_EVENT_SCREEN_ON: 'on' },
      createSubscriber(info, callback) {
        assert.deepEqual(info.events, ['off']);
        callback(null, subscriber);
      },
      subscribe(sub, callback) { assert.equal(sub, subscriber); deliver = callback; },
      unsubscribe(sub) { assert.equal(sub, subscriber); stopped++; }
    } });
    const { HarmonyScreenMonitor } = load('HarmonyScreenMonitor.js');
    const monitor = new HarmonyScreenMonitor();
    monitor.start(() => { cleanups++; });
    deliver(null, { event: 'on' });
    deliver({ code: 1 }, { event: 'off' });
    assert.equal(cleanups, 0);
    deliver(null, { event: 'off' });
    assert.equal(cleanups, 1);
    monitor.stop();
    deliver(null, { event: 'off' });
    assert.equal(cleanups, 1);
    assert.equal(stopped, 1);
  }
  console.log('PASS: Harmony adapter fault injection; actual platform behavior NOT RUN');
}
const watchdog = setTimeout(() => { console.error('FAIL: platform adapter test did not settle'); process.exit(1); }, 5000);
main().then(() => clearTimeout(watchdog), error => {
  clearTimeout(watchdog); console.error(error); process.exitCode = 1;
});
