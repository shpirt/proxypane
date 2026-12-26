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
  {
    const { fake, load } = require('./resolve.cjs');
    const events = {};
    let id = 42, metered = false, mtu = 1500, changes = 0;
    let registered, unregistered = 0, dnsUpdates = 0;
    fake('@kit.NetworkKit', { connection: {
      NetBearType: { BEARER_WIFI: 1, BEARER_VPN: 4 },
      NetCap: { NET_CAPABILITY_INTERNET: 12, NET_CAPABILITY_NOT_METERED: 11 },
      getDefaultNetSync: () => ({ netId: id }),
      getAllNetsSync: () => id ? [{ netId: id }] : [],
      getNetCapabilitiesSync: () => ({ bearerTypes: [1], networkCap: metered ? [12] : [12, 11] }),
      getConnectionPropertiesSync: () => ({ interfaceName: 'test', mtu, dnses: [], routes: [], linkAddresses: [] }),
      createNetConnection: () => ({
        on(name, handler) { events[name] = handler; },
        register(cb) { registered = cb; },
        unregister() { unregistered++; }
      })
    } });
    const { HarmonyNetworkMonitor } = load('HarmonyNetworkMonitor.js');
    const monitor = new HarmonyNetworkMonitor();
    monitor.snapshotDns();
    const start = () => monitor.start(() => { changes++; }, () => { dnsUpdates++; });
    start();
    registered();
    events.netAvailable({ netId: id });
    events.netConnectionPropertiesChange();
    assert.equal(changes, 0, 'initial network replay must not trigger a reset');
    id++;
    events.netAvailable({ netId: id });
    assert.equal(changes, 1, 'new network with identical DNS');
    metered = true;
    events.netCapabilitiesChange();
    events.netCapabilitiesChange();
    assert.equal(changes, 2, 'only distinct capability changes');
    mtu--;
    events.netConnectionPropertiesChange();
    assert.equal(changes, 3, 'same network with changed properties');
    id = 0;
    events.netLost({ netId: 43 });
    id = 43;
    events.netAvailable({ netId: id });
    assert.equal(changes, 5, 'same network returning after loss must wake the core');
    monitor.stop();
    id++;
    events.netAvailable({ netId: id });
    assert.equal(changes, 5, 'late event after stop');
    assert.equal(unregistered, 1);

    monitor.snapshotDns();
    start();
    id++;
    registered();
    assert.equal(changes, 6, 'recheck a network change while registration was pending');
    events.netAvailable({ netId: id });
    id = 0;
    events.netUnavailable();
    events.netUnavailable();
    assert.equal(changes, 7, 'unavailability is a single offline transition');
    monitor.stop();

    monitor.snapshotDns();
    start();
    const late = registered;
    monitor.stop();
    const before = dnsUpdates;
    id = 45;
    late();
    assert.equal(dnsUpdates, before, 'late registration must not publish DNS');
    assert.equal(changes, 7);
    assert.equal(unregistered, 3, 'each successful registration is released once');
  }
  console.log('PASS: Harmony adapter fault injection; actual platform behavior NOT RUN');
}
const watchdog = setTimeout(() => { console.error('FAIL: platform adapter test did not settle'); process.exit(1); }, 5000);
main().then(() => clearTimeout(watchdog), error => {
  clearTimeout(watchdog); console.error(error); process.exitCode = 1;
});
