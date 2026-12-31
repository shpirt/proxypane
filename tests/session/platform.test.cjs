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
    const events = {}, updates = [];
    let registered, unregistered = 0, notifications = 0;
    let id = 42, networkCap = [12, 11], bearerTypes = [1], missing = false, blocked = false;
    const props = {
      interfaceName: 'wlan0', mtu: 1500, linkAddresses: null,
      dnses: ['192.0.2.1', '192.0.2.1', '127.0.0.1', '172.19.0.2', '::1', 'fdfe:dcba:9876::1']
        .map(address => ({ address }))
    };
    const other = { interfaceName: 'eth0', dnses: [{ address: '192.0.2.2' }] };
    const vpn = { interfaceName: 'vpn-tun', dnses: [{ address: '192.0.2.3' }] };
    let subscribed;
    fake('@kit.NetworkKit', { connection: {
      NetBearType: { BEARER_CELLULAR: 0, BEARER_WIFI: 1, BEARER_BLUETOOTH: 2, BEARER_ETHERNET: 3, BEARER_VPN: 4 },
      NetCap: { NET_CAPABILITY_INTERNET: 12, NET_CAPABILITY_NOT_METERED: 11 },
      getDefaultNetSync: () => ({ netId: id }),
      getAllNetsSync: () => [{ netId: 1 }, { netId: 2 }, ...(missing ? [] : [{ netId: id }])],
      getNetCapabilitiesSync: net => ({
        bearerTypes: net.netId === 1 ? [3] : net.netId === 2 ? [1, 4] : bearerTypes, networkCap
      }),
      getConnectionPropertiesSync(net) {
        if (net.netId === id && blocked) throw new Error('unavailable');
        return net.netId === 1 ? other : net.netId === 2 ? vpn : props;
      },
      createNetConnection(options) {
        subscribed = options.netCapabilities.bearerTypes;
        return {
          on(name, handler) { events[name] = handler; },
          register(cb) { registered = cb; },
          unregister() { unregistered++; }
        };
      }
    } });
    const { HarmonyNetworkMonitor } = load('HarmonyNetworkMonitor.js');
    const monitor = new HarmonyNetworkMonitor(async json => { updates.push(JSON.parse(json)); });
    assert.equal(await monitor.refresh(), true);
    assert.deepEqual(updates[0], {
      servers: ['192.0.2.1', '192.0.2.2'],
      link: { type: 'wifi', name: 'wlan0', mtu: 1500, expensive: false }
    }, 'only the default supplies a link, and private comparison fields stay in memory');
    props.linkAddresses = [];
    props.routes = [];
    assert.equal(await monitor.refresh(), true);
    assert.equal(updates.length, 1, 'empty lists after missing properties do not change the path');
    networkCap = [12];
    await monitor.refresh();
    await monitor.refresh();
    assert.equal(updates.length, 2);
    assert.equal(updates.at(-1).link.expensive, true);
    assert.equal(updates.at(-1).pathChanged, undefined, 'metering only refreshes metadata');
    props.mtu--;
    await monitor.refresh();
    props.linkAddresses = [{ address: '192.0.2.8' }, { address: '192.0.2.9' }];
    await monitor.refresh();
    assert.equal(updates.at(-1).pathChanged, true);
    props.linkAddresses.reverse();
    await monitor.refresh();
    assert.equal(updates.length, 4, 'MTU and address-only changes both matter');
    for (const [bearer, expected] of [[0, 'cellular'], [3, 'ethernet'], [2, 'other']]) {
      bearerTypes = [bearer];
      await monitor.refresh();
      assert.equal(updates.at(-1).link.type, expected);
    }
    missing = true;
    assert.equal(await monitor.refresh(), false);
    missing = false;
    blocked = true;
    assert.equal(await monitor.refresh(), false);
    blocked = false;
    networkCap = undefined;
    assert.equal(await monitor.refresh(), false);
    assert.equal(updates.length, 7, 'missing optional capabilities must not clear DNS or pause the core');
    networkCap = [12];
    await monitor.refresh();
    assert.equal(updates.length, 7, 'transient read failures leave the previous key intact');
    other.dnses = [];
    await monitor.refresh();
    assert.deepEqual(updates.at(-1).servers, ['192.0.2.1']);
    assert.equal(updates.at(-1).pathChanged, undefined, 'removing secondary DNS leaves the path intact');
    networkCap = [];
    assert.equal(await monitor.refresh(), false);
    assert.deepEqual(updates.at(-1), { servers: [] }, 'no physical DNS from a non-default network when offline');
    networkCap = [12];
    bearerTypes = [4, 1];
    await monitor.refresh();
    bearerTypes = [1];
    props.interfaceName = 'vpn-tun';
    await monitor.refresh();
    id = 0;
    await monitor.refresh();
    assert.equal(updates.length, 9, 'all offline causes coalesce');

    const start = () => monitor.start(() => { notifications++; });
    start();
    assert.deepEqual(subscribed.sort(), [0, 1, 2, 3]);
    registered();
    assert.equal(notifications, 1, 'registration requests a fresh sample');
    events.netUnavailable();
    events.netCapabilitiesChange();
    monitor.stop();
    const stale = events.netAvailable;
    start();
    stale();
    monitor.stop();
    registered();
    assert.equal(notifications, 3, 'late events and registration after stop are ignored');
    assert.equal(unregistered, 2, 'each successful registration is released once');
  }
  console.log('PASS: Harmony adapter fault injection; actual platform behavior NOT RUN');
}
const watchdog = setTimeout(() => { console.error('FAIL: platform adapter test did not settle'); process.exit(1); }, 5000);
main().then(() => clearTimeout(watchdog), error => {
  clearTimeout(watchdog); console.error(error); process.exitCode = 1;
});
