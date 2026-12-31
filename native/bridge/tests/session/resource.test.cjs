// The compiled VPN module (ExtensionSession, ResourceSessionDriver, NativeCoreResource) over the
// real bridge addon and the fake core. One scenario per process; see run_session_tests.py.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const bridge = require(process.env.PP_BRIDGE_ADDON);
assert.equal(bridge.bindCore('sing-box', 'sing-box', 'pp-box-9'), true);
const fake = require(process.env.PP_FAKE_ADDON);
const { ExtensionSession, NativeCoreResource, ResourceSessionDriver } = require(process.env.PP_VPN_MODULE);
const CONFIG = '{"log":{"level":"warn"}}', WORK_DIR = '/data/storage/el2/base/session';
const PLATFORM_REJECTED = -6;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, ms = 2000) {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('condition not reached');
    await delay(5);
  }
}
async function dialResult(handle) {
  await until(() => fake.dialResult(handle) !== null);
  return fake.dialResult(handle);
}
const snapshot = () => JSON.parse(bridge.sessionSnapshot());
const fakeState = () => JSON.parse(fake.state());
function socketStandIn() {
  return fs.openSync(path.join(process.env.PP_TEST_DIR, `resource-${process.pid}`), 'w');
}
function holds(fd, original) {
  try {
    const a = fs.fstatSync(fd), b = fs.fstatSync(original);
    return a.ino === b.ino && a.dev === b.dev;
  } catch (_error) {
    return false;
  }
}

function fixture({ start = 0, close = 0, dialsDuringStart = 0, dialFd = -1, stopTimeoutMs = 10000,
  initializeNetwork } = {}) {
  fake.configure(start, close, dialsDuringStart, dialFd, false);
  const events = [], platform = [], exits = [];
  const tunnel = {
    async open() { events.push('open'); return 7; },
    protect(fd) {
      events.push('protect');
      return new Promise((resolve, reject) => platform.push({ fd, resolve, reject }));
    },
    async close() { events.push('close'); }
  };
  const plan = {
    ipv4: { address: '172.19.0.1', prefixLength: 30 },
    ipv6: { address: 'fdfe:dcba:9876::1', prefixLength: 126 },
    routes: [{ address: '0.0.0.0', prefixLength: 0 }, { address: '::', prefixLength: 0 }],
    dnsServers: ['172.19.0.2'],
    mtu: 1500,
    apps: { mode: 'all', bundles: [] }
  };
  const preparation = {
    async prepare(_ref, _cancellation, policy) {
      events.push('prepare');
      const config = JSON.stringify({ options: JSON.parse(CONFIG), policy: policy?.routingMode === 'global' ?
        { mode: 'global', selector: 'proxy', outbound: policy.globalOutbound } : { mode: 'rule' } });
      return { tunnel, core: new NativeCoreResource(bridge, config, WORK_DIR, initializeNetwork), plan, globalSelectorTag: 'proxy' };
    },
    async prepareReload(profileRef, _cancel, policy) {
      events.push(`prepareReload:${profileRef}`);
      const config = policy?.dnsStrategy === 'ipv4_only' ? '{"__fake_bad_config__":true}' : CONFIG;
      return { plan, config, workDir: WORK_DIR, globalSelectorTag: 'proxy' };
    }
  };
  const exit = { async end() { exits.push(session.snapshot()); } };
  const session = new ExtensionSession(new ResourceSessionDriver(preparation), exit, 10000, stopTimeoutMs);
  return { session, events, platform, exits };
}

const scenarios = {
  async 'extension-lifecycle'() {
    const { session, events, platform, exits } = fixture();
    session.start('op-1', 'profile', { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'direct-b' });
    await until(() => session.snapshot().state === 'Connected');
    assert.equal(fakeState().lastTunFd, 7);
    assert.equal(JSON.parse(await bridge.sessionGetMode()).current, 'Global');
    const groups = JSON.parse(await bridge.sessionGroups(0, 10));
    assert.equal(groups.groups.find(g => g.id === 'proxy').selected, 'direct-b');
    const file = socketStandIn();
    const allowed = fake.dial(file);
    await until(() => platform.length === 1);
    assert.notEqual(platform[0].fd, file);
    assert(holds(platform[0].fd, file), 'the platform did not receive a duplicate of the dial socket');
    platform[0].resolve();
    assert.equal(await dialResult(allowed), 0);
    assert(!holds(platform[0].fd, file));
    const denied = fake.dial(file);
    await until(() => platform.length === 2);
    platform[1].reject(new Error('platform denied'));
    assert.equal(await dialResult(denied), PLATFORM_REJECTED);
    assert.throws(() => session.start('op-2', 'profile'), /process_session_used/);
    assert.equal(session.start('op-1', 'profile').state, 'Connected');
    await assert.rejects(session.applyChange('op-reload-bad', 'profile', { routingMode: 'global', dnsStrategy: 'ipv4_only', globalOutbound: 'direct-b' }),
      err => err.code === 'invalid_config' && err.nonDestructive === true);
    assert.equal(session.snapshot().state, 'Connected');
    assert.equal(session.snapshot().operationId, 'op-1');
    assert.equal(fakeState().closes, 0);
    assert.equal(fakeState().starts, 1);
    assert.equal(exits.length, 0);
    const stopped = await session.stop();
    assert.equal(stopped.state, 'Idle');
    assert.deepEqual(events, ['prepare', 'open', 'protect', 'protect', 'prepareReload:profile', 'close']);
    assert.equal(snapshot().phase, 'released');
    assert.equal(snapshot().dispatcher, 'finalized');
    await until(() => exits.length === 1);
    assert.equal(exits[0].state, 'Idle', 'the Extension ended before the terminal snapshot');
    assert.equal(session.extensionExit(), 'requested');
    // Terminal: the host and the bridge both refuse another session in this process.
    assert.throws(() => session.start('op-3', 'profile'), /process_session_used/);
    assert.throws(() => bridge.sessionStart(7, CONFIG, WORK_DIR, () => {}), error => error.code === 'process_session_used');
    await session.stop();
    await delay(20);
    assert.equal(exits.length, 1);
    assert.equal(fakeState().starts, 1);
  },

  async 'uncertain-core-ends-extension'() {
    const { session, events, exits } = fixture({ start: 2 });
    session.start('op-1', 'profile');
    await until(() => exits.length === 1);
    assert.equal(exits[0].state, 'Failed');
    assert.equal(exits[0].error, 'cleanup_failed');
    // The platform VPN stays with the process: destroying it under an uncertain core is not safe.
    assert.deepEqual(events, ['prepare', 'open']);
    assert.equal((await session.stop()).state, 'Failed');
    assert.equal(snapshot().phase, 'core_failed');
    await delay(20);
    assert.equal(exits.length, 1);
    assert.throws(() => session.start('op-2', 'profile'), /process_session_used/);
    return 'exit'; // The uncertain core keeps its dispatcher until the process ends.
  },

  async 'cancel-during-network-init'() {
    let resume;
    const pending = new Promise(resolve => { resume = resolve; });
    const { session, events } = fixture({
      async initializeNetwork() {
        await bridge.sessionUpdateNetwork('{"servers":[]}');
        await pending;
        return false;
      }
    });
    session.start('op-1', 'profile');
    await until(() => fakeState().networkUpdates === 1);
    assert.equal(snapshot().phase, 'unclaimed');
    const stopping = session.stop();
    assert.equal(session.snapshot().state, 'Stopping');
    resume();
    assert.equal((await stopping).state, 'Idle');
    assert.deepEqual(events, ['prepare', 'open', 'close']);
    assert.equal(fakeState().starts, 0);
    assert.equal(fakeState().closes, 0);
    assert.equal(snapshot().latched, false);
  },

  async 'cancel-during-start'() {
    const file = socketStandIn();
    const { session, events, platform, exits } = fixture({ dialsDuringStart: 1, dialFd: file, stopTimeoutMs: 200 });
    session.start('op-1', 'profile');
    await until(() => platform.length === 1);
    assert.equal(session.snapshot().state, 'Starting');
    const stopped = await session.stop();
    // Cancellation woke the core's dial at once, but the platform call is still in flight.
    assert.deepEqual(fakeState().startDials, [-1]);
    assert.equal(stopped.state, 'Stopping');
    assert.equal(stopped.error, 'stop_timeout');
    assert(holds(platform[0].fd, file), 'a duplicate was closed before its platform call settled');
    assert.equal(exits.length, 0);
    platform[0].resolve(); // A late success must not revive the cancelled dial.
    await until(() => exits.length === 1);
    assert.equal(exits[0].state, 'Idle');
    assert(!holds(platform[0].fd, file));
    assert.deepEqual(events, ['prepare', 'open', 'protect', 'close']);
    assert.equal(snapshot().phase, 'released');
    assert.equal(snapshot().late, 1);
  },
};

const name = process.argv[2];
const watchdog = setTimeout(() => { console.error(`FAIL: ${name} did not settle`); process.exit(1); }, 30000);
watchdog.unref();
scenarios[name]().then(result => {
  console.log(`PASS: ${name}`);
  if (result === 'exit') process.exit(0);
}, error => {
  console.error(`FAIL: ${name}`);
  console.error(error);
  process.exit(1);
});
