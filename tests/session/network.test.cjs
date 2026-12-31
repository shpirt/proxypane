// Production Extension assembly with a synthetic network, TUN, native core and clock.
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { fake, load } = require('./resolve.cjs');
const { CONTROL_PROTOCOL } = require('@proxypane/contract');

const events = {};
const calls = [];
const replies = [];
const snapshots = [];
let netId = 42, reads = 0, unregisters = 0, lookupFails = false;
let registered, dispatch, writeGate, rejectWrite = false, registrationFails = false;
let dns = '192.0.2.1', routes = [];
fake('@kit.PerformanceAnalysisKit', { hilog: { warn() {}, info() {} } });
fake('@kit.ArkTS', { process: { uid: 100 } });
fake('@kit.BasicServicesKit', {});
fake('@kit.NetworkKit', {
  connection: {
    NetBearType: { BEARER_CELLULAR: 0, BEARER_WIFI: 1, BEARER_BLUETOOTH: 2, BEARER_ETHERNET: 3, BEARER_VPN: 4 },
    NetCap: { NET_CAPABILITY_INTERNET: 12, NET_CAPABILITY_NOT_METERED: 11 },
    getDefaultNetSync() {
      reads++;
      if (lookupFails) throw new Error('unavailable');
      return { netId };
    },
    getAllNetsSync: () => [{ netId }],
    getNetCapabilitiesSync: () => ({ bearerTypes: [1], networkCap: [12, 11] }),
    getConnectionPropertiesSync: () => ({
      interfaceName: 'wlan0', mtu: 1500, dnses: [{ address: dns }], routes, linkAddresses: []
    }),
    createNetConnection: () => ({
      on(name, handler) { events[name] = handler; },
      register(cb) {
        if (registrationFails) throw new Error('unavailable');
        registered = cb;
      },
      unregister() { unregisters++; }
    })
  },
  vpnExtension: {
    createVpnConnection: () => ({
      async create() { calls.push('tun'); return 41; },
      async destroy() { calls.push('destroy'); }
    }),
    async stopVpnExtensionAbility() { calls.push('exit'); }
  }
});
const { openExtensionHost } = load('HarmonyExtensionAssembly.js');
const epoch = '11111111-2222-4333-8444-555555555555';
const revision = 'pp-control-2/1/1';
const profileRef = '0b5f2a8e-1c3d-4e5f-8a9b-0c1d2e3f4a5b:r1';
const start = { op: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', profileRef };
const tick = () => new Promise(resolve => setImmediate(resolve));
async function elapse(ms) {
  mock.timers.tick(ms);
  await tick();
}

function request(id, m, extra) {
  dispatch('frame', 1, 0, 0, JSON.stringify({
    v: CONTROL_PROTOCOL, id, m, ...(m === 'hello' ? { rev: revision } : { epoch }), ...extra
  }));
}

function launch() {
  calls.length = replies.length = snapshots.length = reads = unregisters = 0;
  registered = undefined;
  // No optional mode binding: the network belongs to the session.
  const host = openExtensionHost({
    epoch, revision, context: { filesDir: '/files' }, bundleName: 'com.example.self', abilityName: 'Vpn',
    record() {}, isCurrent: () => true, tunnelState: () => 'up',
    control: {
      controlServerStart(_path, _uid, callback) { dispatch = callback; },
      controlServerSend(_client, frame) { replies.push(JSON.parse(frame)); return true; },
      controlServerClose(client) { dispatch('closed', client); return true; },
      async controlServerStop() { return ''; }
    },
    session: {
      async sessionUpdateNetwork(json) {
        calls.push('update');
        snapshots.push(JSON.parse(json));
        if (writeGate) await writeGate.promise;
        if (rejectWrite) throw new Error('interface_unavailable');
      },
      async sessionStart() { calls.push('start'); },
      async sessionReload() { calls.push('reload'); },
      sessionCancel() {},
      async sessionStop() { calls.push('stop'); },
      async sessionDrain() {}
    },
    profiles: {
      async readBody() {
        return JSON.stringify({ dns: { servers: [{ type: 'local' }] }, outbounds: [{ type: 'direct', tag: 'direct' }] });
      },
      async workDir() { return '/files/test'; }
    }
  });
  dispatch('accepted', 1);
  request(1, 'hello');
  request(2, 'start', { start });
  assert.equal(replies.at(-1).snapshot.session.state, 'Starting');
  return host;
}

async function stop() {
  request(10, 'stop');
  await tick();
  assert.equal(replies.at(-1).snapshot.phase, 'ending');
  dispatch('closed', 1);
  await elapse(0);
  assert.equal(calls.at(-1), 'exit');
}

async function main() {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    writeGate = Promise.withResolvers();
    const host = launch();
    request(3, 'start', { start });
    await tick();
    assert.deepEqual(calls, ['tun', 'update']); // rejects: native start races the network seed
    assert.equal(registered, undefined);
    writeGate.resolve();
    writeGate = undefined;
    await tick();
    assert.deepEqual(calls, ['tun', 'update', 'start']);
    assert.equal(host.snapshot().session.state, 'Connected');
    registered();
    events.netAvailable();
    await elapse(250);
    assert.equal(snapshots.length, 1); // rejects: registration replay resets the network
    await elapse(650);

    // A change at 900 ms straddles the one-second startup confirmation.
    netId++;
    routes = undefined;
    events.netAvailable();
    await elapse(100);
    assert.equal(snapshots.length, 1); // rejects: startup check races a pending change
    await elapse(150);
    await elapse(1000);
    assert.equal(snapshots.length, 2, 'a new netId on the same interface is published even without routes');
    assert.deepEqual(snapshots[1], { ...snapshots[0], pathChanged: true });

    // Reload retains the network. Re-read after it releases the core even if no event arrived.
    routes = [];
    dns = '192.0.2.2';
    request(4, 'reload', { reload: { op: 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee', profileRef } });
    await tick();
    assert.equal(replies.at(-1).change, 'applied');
    assert.equal(calls.at(-1), 'reload');
    await elapse(250);
    assert.deepEqual(snapshots.at(-1).servers, [dns]);
    assert.equal(snapshots.at(-1).pathChanged, undefined, 'DNS after reload is a metadata update');
    events.netConnectionPropertiesChange();
    await elapse(250);
    assert.equal(snapshots.length, 3, 'duplicate DNS notification after reload');

    // A slow live write must settle before the latest snapshot is sampled and sent.
    writeGate = Promise.withResolvers();
    routes = [{ destination: '192.0.2.0/24' }];
    events.netConnectionPropertiesChange();
    await elapse(250);
    assert.equal(snapshots.length, 4, 'same interface, route-only change');
    assert.equal(snapshots.at(-1).pathChanged, true);
    for (dns of ['192.0.2.3', '192.0.2.4']) events.netConnectionPropertiesChange();
    await elapse(250);
    assert.equal(snapshots.length, 4);
    writeGate.resolve();
    writeGate = undefined;
    await tick();
    await elapse(250);
    assert.equal(snapshots.length, 5);
    assert.deepEqual(snapshots.at(-1).servers, [dns]);

    lookupFails = true;
    events.netLost();
    await elapse(250);
    assert.equal(snapshots.length, 5, 'a failed read cannot pause a working link');
    lookupFails = false;
    netId++;
    await elapse(1000);
    assert.equal(snapshots.length, 6, 'single retry recovers a missed change');
    netId = 0;
    events.netLost();
    await elapse(250);
    assert.deepEqual(snapshots.at(-1), { servers: [] });
    netId = 44;
    await elapse(1000);
    assert.equal(snapshots.length, 8, 'same link returns silently after loss');
    assert.equal(snapshots.at(-1).link.name, 'wlan0');

    // Reload bounds the wait for an earlier native write, and does not take ownership on timeout.
    writeGate = Promise.withResolvers();
    netId++;
    events.netAvailable();
    await elapse(250);
    request(5, 'reload', { reload: { op: 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeef', profileRef } });
    await elapse(1000);
    assert.equal(replies.at(-1).error, 'busy');
    assert.equal(calls.filter(call => call === 'reload').length, 1);
    events.netAvailable();
    await stop();
    writeGate.resolve();
    writeGate = undefined;
    events.netAvailable();
    const stoppedReads = reads;
    await elapse(5000);
    assert.equal(reads, stoppedReads, 'no late read after stop');
    assert.equal(unregisters, 1); // rejects: network monitor not stopped on session end

    // Initial failure and another rejection on registration must not consume the key.
    rejectWrite = true;
    const recovered = launch();
    await tick();
    assert.equal(recovered.snapshot().session.state, 'Connected');
    registered();
    await elapse(250);
    assert.equal(snapshots.length, 2); // rejects: failed network write consumes the key
    rejectWrite = false;
    await elapse(1000);
    assert.equal(snapshots.length, 3, 'failed native write retried without a new event');
    events.netAvailable();
    await elapse(250);
    assert.equal(snapshots.length, 3);
    await stop();

    lookupFails = true;
    const unknown = launch();
    await tick();
    assert.equal(unknown.snapshot().session.state, 'Connected');
    assert.deepEqual(snapshots, [], 'unknown startup state is not an explicit offline snapshot');
    lookupFails = false;
    registered();
    await elapse(250);
    assert.equal(snapshots.at(-1).link.name, 'wlan0', 'registration alone covers a failed initial read');
    rejectWrite = true;
    netId++;
    events.netAvailable();
    await elapse(250);
    rejectWrite = false;
    await elapse(1000);
    assert.equal(snapshots.length, 3, 'a transient failure while running retries the unchanged target once');
    assert.equal(snapshots.at(-1).pathChanged, true, 'failed delivery cannot consume the path change');
    await stop();

    netId = 0;
    const offline = launch();
    await tick();
    assert.equal(offline.snapshot().session.state, 'Connected');
    registered();
    await elapse(250);
    await elapse(1000);
    const settledReads = reads;
    await elapse(5000);
    assert.equal(reads, settledReads, 'no persistent polling when offline');
    assert.deepEqual(snapshots, [{ servers: [] }]);
    await stop();

    // A change with no event while registration is pending is covered by startup confirmation.
    launch();
    await tick();
    netId = 42;
    await elapse(1000);
    assert.equal(snapshots.at(-1).link.name, 'wlan0');
    await stop();
    registered();
    assert.equal(unregisters, 1); // rejects: late network registration leaks the listener

    registrationFails = true;
    launch();
    await tick();
    await elapse(1000);
    assert.equal(snapshots.length, 1, 'registration failure must preserve the seeded network key');
    await stop();
  } finally {
    mock.timers.reset();
  }
  console.log('PASS: Extension assembly network ordering, debounce, retry and release with fakes');
}

process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch(require('../mutation_failure.cjs'));
