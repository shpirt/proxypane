// One scenario per process (the session latch is process-wide); see run_session_tests.py.
'use strict';
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const bridge = require(process.env.PP_BRIDGE_ADDON);
assert.equal(bridge.bindCore('sing-box', 'sing-box', 'pp-box-8'), true);
const fake = require(process.env.PP_FAKE_ADDON);
const CONFIG = '{"log":{"level":"warn"}}', WORK_DIR = '/data/storage/el2/base/session';
const OFFLINE = '{"servers":[]}';
const CLOSED = -1, DISPATCH_FAILED = -2, TIMED_OUT = -3, CAPACITY = -5;

const START = { ok: 0, decodeFails: 1, failsUncertain: 2 }, CLOSE = { ok: 0, fails: 1, joinsDials: 2 };
function configure({ start = 'ok', close = 'ok', dialsDuringStart = 0, dialFd = -1, gate = false } = {}) {
  fake.configure(START[start], CLOSE[close], dialsDuringStart, dialFd, gate);
}
const snapshot = () => {
  const state = JSON.parse(bridge.sessionSnapshot());
  assert.doesNotMatch(state.error, /test_value/);
  return state;
};
const fakeState = () => JSON.parse(fake.state());
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, ms = 2000) {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('condition not reached');
    await delay(5);
  }
}
async function dialResult(handle, ms = 2000) {
  await until(() => fake.dialResult(handle) !== null, ms);
  return fake.dialResult(handle);
}
let files = 0;
function socketStandIn() {
  // A file with its own inode, so a duplicate can be told apart from a reused descriptor number.
  return fs.openSync(path.join(process.env.PP_TEST_DIR, `fd-${process.pid}-${++files}`), 'w');
}
function holds(fd, original) {
  try {
    const a = fs.fstatSync(fd), b = fs.fstatSync(original);
    return a.ino === b.ino && a.dev === b.dev;
  } catch (_error) {
    return false;
  }
}
const refused = code => error => {
  assert.equal(error.message, code);
  return error.code === code;
};
const start = onProtect => bridge.sessionStart(7, CONFIG, WORK_DIR, onProtect);
const settleNow = (id) => { bridge.sessionSettle(id, true); };

const scenarios = {
  async 'tunnel-state'() {
    // Probe the real host interface without assuming that vpn-tun exists.
    const fd = socketStandIn();
    try {
      const before = fs.readdirSync('/dev/fd').length;
      for (let i = 0; i < 64; i++) {
        assert.ok(['up', 'down', 'missing', 'unknown'].includes(bridge.tunnelState()));
      }
      assert.ok(fs.fstatSync(fd).isFile());
      assert.equal(fs.readdirSync('/dev/fd').length, before);
    } finally {
      fs.closeSync(fd);
    }
  },

  async 'single-session'() {
    configure();
    const delivered = [];
    await start((id, fd) => { delivered.push(fd); settleNow(id); });
    assert.equal(snapshot().phase, 'running');
    assert.throws(() => start(settleNow), refused('process_session_used'));
    const logs1 = JSON.parse(bridge.sessionLogs(0, 10));
    assert.equal(logs1.version, 1);
    assert.deepEqual(logs1.entries.map(entry => entry.level),
      ['info', 'warn', 'debug', 'trace', 'error', 'fatal', 'panic', 'error', 'error']);
    assert(logs1.entries.slice(-2).every(entry => entry.text === 'Unsupported sing-box log level'));
    assert.equal(logs1.entries[0].text, 'fake-box started password=secret123');
    assert.equal(logs1.entries[1].text, 'connect https://u:p@example.com/path?token=abc');
    const logs2 = JSON.parse(bridge.sessionLogs(logs1.nextSeq, 10));
    assert.equal(logs2.entries.length, 0);
    assert.throws(() => bridge.sessionLogs(-1, 10), refused('invalid_argument'));
    assert.throws(() => bridge.sessionLogs(0, 65), refused('invalid_argument'));
    const file = socketStandIn();
    assert.equal(await dialResult(fake.dial(file)), 0);
    assert.equal(delivered.length, 1);
    assert.notEqual(delivered[0], file);
    assert(!holds(delivered[0], file), 'settled duplicate was not released');
    bridge.sessionCancel();
    await bridge.sessionStop();
    await bridge.sessionDrain();
    const done = snapshot();
    assert.equal(done.phase, 'released');
    assert.equal(done.dispatcher, 'finalized');
    // The latch survives a clean stop: the process never hosts a second session.
    assert.throws(() => start(settleNow), refused('process_session_used'));
    await bridge.sessionStop();
    await bridge.sessionDrain();
    assert.equal(snapshot().phase, 'released');
    const core = fakeState();
    assert.equal(core.starts, 1);
    assert.equal(core.closes, 1);
    assert.equal(core.lastTunFd, 7);
    assert.equal(core.lastConfigBytes, CONFIG.length);
  },

  async 'invalid-input'() {
    const fn = () => {};
    for (const args of [[-1, CONFIG, WORK_DIR, fn], [1.5, CONFIG, WORK_DIR, fn], [2 ** 31, CONFIG, WORK_DIR, fn],
      [NaN, CONFIG, WORK_DIR, fn], ['7', CONFIG, WORK_DIR, fn], [7, '', WORK_DIR, fn], [7, 'a\0b', WORK_DIR, fn],
      [7, 'x'.repeat(1024 * 1024 + 1), WORK_DIR, fn], [7, CONFIG, '', fn], [7, CONFIG, 'w'.repeat(1025), fn],
      [7, CONFIG, WORK_DIR, 'callback'], [7, CONFIG, WORK_DIR], [7, CONFIG, WORK_DIR, fn, fn]]) {
      assert.throws(() => bridge.sessionStart(...args), refused('invalid_argument'));
    }
    for (const args of [[0, true], [2 ** 32, true], [1, 1], [1.5, false], [1]]) {
      assert.throws(() => bridge.sessionSettle(...args), refused('invalid_argument'));
    }
    // Neither invalid input nor stop/drain before a start consumes the process.
    await bridge.sessionStop();
    await bridge.sessionDrain();
    assert.equal(snapshot().phase, 'unclaimed');
    assert.equal(snapshot().latched, false);
    assert.equal(fakeState().starts, 0);
    configure();
    await start(settleNow);
    await bridge.sessionStop();
    await bridge.sessionDrain();
    assert.equal(snapshot().phase, 'released');
  },

  async 'start-failure-latches'() {
    configure({ start: 'decodeFails' });
    await assert.rejects(start(settleNow), refused('core_start_failed'));
    assert.equal(snapshot().phase, 'start_failed');
    assert.equal(snapshot().error, 'core_start_failed');
    assert.throws(() => start(settleNow), refused('process_session_used'));
    await bridge.sessionStop(); // The core reports nothing held.
    await bridge.sessionDrain();
    assert.equal(snapshot().phase, 'released');
    assert.throws(() => start(settleNow), refused('process_session_used'));
    assert.equal(fakeState().starts, 1);
  },

  async 'uncertain-start'() {
    configure({ start: 'failsUncertain' });
    await assert.rejects(start(settleNow), refused('core_start_failed'));
    for (let i = 0; i < 2; i++) {
      await assert.rejects(bridge.sessionStop(), refused('core_cleanup_failed'));
      await assert.rejects(bridge.sessionDrain(), refused('core_not_stopped'));
    }
    const state = snapshot();
    assert.equal(state.phase, 'core_failed');
    assert.equal(state.dispatcher, 'attached'); // An uncertain core may still call protect.
    assert.throws(() => start(settleNow), refused('process_session_used'));
    assert.equal(fakeState().starts, 1);
    // Protection stays closed: a late core dial ends without a platform call.
    assert.equal(await dialResult(fake.dial(socketStandIn())), CLOSED);
    return 'exit'; // The attached dispatcher keeps the loop alive, as the process boundary intends.
  },

  async 'uncertain-close'() {
    configure({ close: 'fails' });
    await start(settleNow);
    await assert.rejects(bridge.sessionStop(), refused('core_cleanup_failed'));
    await assert.rejects(bridge.sessionStop(), refused('core_cleanup_failed'));
    await assert.rejects(bridge.sessionDrain(), refused('core_not_stopped'));
    assert.equal(snapshot().phase, 'core_failed');
    assert.equal(snapshot().error, 'core_cleanup_failed');
    assert.equal(fakeState().closes, 2);
    assert.throws(() => start(settleNow), refused('process_session_used'));
    return 'exit';
  },

  async 'stop-waits-for-drain-and-finalize'() {
    configure({ close: 'joinsDials' }); // The core's close joins dialers, so the queue must close first.
    const delivered = [];
    await start((id, fd) => { delivered.push({ id, fd }); }); // The platform call stays in flight.
    const file = socketStandIn();
    const dial = fake.dial(file);
    await until(() => delivered.length === 1);
    const { id, fd } = delivered[0];
    assert(holds(fd, file));
    await assert.rejects(bridge.sessionDrain(), refused('core_not_stopped'));
    await bridge.sessionStop();
    await assert.rejects(bridge.sessionUpdateNetwork(OFFLINE), refused('not_running'));
    // Stop woke the waiting core thread long before the 5 s protection deadline.
    assert.equal(await dialResult(dial, 1000), CLOSED);
    assert(holds(fd, file), 'stop closed a duplicate the platform may still use');
    let drained = false;
    const drain = bridge.sessionDrain().then(() => { drained = true; return snapshot(); });
    await delay(300);
    assert.equal(drained, false, 'drain finished while a delivered duplicate was unsettled');
    assert(holds(fd, file));
    assert.equal(snapshot().dispatcher, 'attached');
    await assert.rejects(bridge.sessionDrain(), refused('drain_pending'));
    assert.equal(bridge.sessionSettle(id, true), false); // Late: the dial ended, the duplicate is released.
    const atResolution = await drain;
    assert.equal(atResolution.dispatcher, 'finalized', 'drain resolved before the dispatcher finalized');
    assert.equal(atResolution.phase, 'released');
    assert(!holds(fd, file));
  },

  async 'drain-timeout-retry'() {
    configure();
    const delivered = [];
    await start((id, fd) => { delivered.push({ id, fd }); });
    const file = socketStandIn();
    fake.dial(file);
    await until(() => delivered.length === 1);
    await bridge.sessionStop();
    const begin = Date.now();
    await assert.rejects(bridge.sessionDrain(), refused('callbacks_pending'));
    assert(Date.now() - begin >= 4500, 'drain gave up before its bound');
    const state = snapshot();
    assert.equal(state.phase, 'core_stopped');
    assert.equal(state.heldDuplicates, 1);
    assert.equal(state.dispatcher, 'attached');
    assert(holds(delivered[0].fd, file));
    bridge.sessionSettle(delivered[0].id, false);
    await bridge.sessionDrain();
    assert.equal(snapshot().phase, 'released');
  },

  async 'drain-during-finalize'() {
    configure();
    // Block the worker's event loop after stop so the dispatcher cannot finalize until both drains settle.
    const gate = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    const worker = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      const bridge = require(process.env.PP_BRIDGE_ADDON);
      bridge.sessionStart(7, '{}', '/w', () => {}).then(() => bridge.sessionStop()).then(() => {
        parentPort.postMessage('stopped');
        Atomics.wait(workerData, 0, 0, 20000);
      });
    `, { eval: true, workerData: gate });
    const exited = new Promise(resolve => worker.once('exit', resolve));
    try {
      await once(worker, 'message');
      await Promise.all([
        assert.rejects(bridge.sessionDrain(), refused('dispatcher_pending')),
        until(() => snapshot().dispatcher === 'released').then(() =>
          assert.rejects(bridge.sessionDrain(), refused('drain_pending'))),
      ]);
      assert.equal(snapshot().phase, 'core_stopped');
    } finally {
      Atomics.store(gate, 0, 1);
      Atomics.notify(gate, 0);
    }
    assert.equal(await exited, 0);
    assert.equal(snapshot().dispatcher, 'finalized');
    await bridge.sessionDrain();
    assert.equal(snapshot().phase, 'released');
  },

  async 'cancel-wakes-start'() {
    const file = socketStandIn();
    configure({ dialsDuringStart: 1, dialFd: file });
    const delivered = [];
    let started = false;
    const starting = start((id, fd) => { delivered.push({ id, fd }); }).then(() => { started = true; });
    await until(() => delivered.length === 1);
    await delay(50);
    assert.equal(started, false, 'start returned while its dial waited for protection');
    assert.throws(() => start(settleNow), refused('process_session_used'));
    await assert.rejects(bridge.sessionStop(), refused('start_pending'));
    bridge.sessionCancel();
    await starting;
    assert.deepEqual(fakeState().startDials, [CLOSED]);
    assert(holds(delivered[0].fd, file), 'cancel closed a delivered duplicate');
    assert.equal(snapshot().cancelled, true);
    await bridge.sessionStop();
    assert.equal(bridge.sessionSettle(delivered[0].id, true), false);
    await bridge.sessionDrain();
    assert(!holds(delivered[0].fd, file));
  },

  async 'env-exit-keeps-delivered'() {
    const file = socketStandIn();
    // The session belongs to a worker environment, which exits with a platform call in flight.
    const worker = new Worker(`
      const { parentPort } = require('node:worker_threads');
      const bridge = require(process.env.PP_BRIDGE_ADDON), fake = require(process.env.PP_FAKE_ADDON);
      fake.configure(0, 0, 0, -1, false);
      bridge.sessionStart(7, '{}', '/w', (id, fd) => parentPort.postMessage({ id, fd })).then(() => {
        parentPort.postMessage({ dial: fake.dial(${file}) });
      });
      parentPort.on('message', () => process.exit(0));
    `, { eval: true });
    const messages = [];
    worker.on('message', message => messages.push(message));
    const exited = new Promise(resolve => worker.on('exit', resolve));
    await until(() => messages.some(message => message.fd !== undefined));
    const { fd } = messages.find(message => message.fd !== undefined);
    const { dial } = messages.find(message => message.dial !== undefined);
    assert(holds(fd, file));
    worker.postMessage('exit');
    await exited;
    const state = snapshot();
    assert.equal(state.latched, true);
    assert.equal(state.envExits, 1, 'environment cleanup hook did not run');
    assert.equal(state.envExitPhase, 'running');
    assert.equal(state.envExitHeld, 1);
    assert.equal(state.heldDuplicates, 1);
    assert.equal(state.cancelled, false);
    assert(holds(fd, file), 'environment exit closed a delivered duplicate');
    assert.throws(() => start(settleNow), refused('process_session_used'));
    // The departed environment's dispatcher is never touched again: new dials fail at once.
    assert.equal(await dialResult(fake.dial(socketStandIn()), 1000), DISPATCH_FAILED);
    // The waiting dial ends at its own deadline; its delivered duplicate stays owned.
    assert.equal(await dialResult(dial, 7000), TIMED_OUT);
    assert(holds(fd, file));
    // Stopping from another environment is allowed; draining never claims the in-flight duplicate.
    await bridge.sessionStop();
    await assert.rejects(bridge.sessionDrain(), refused('callbacks_pending'));
    assert(holds(fd, file));
  },

  async 'control-dispatch'() {
    // More than kMaxQueuedFrames: delivery must acknowledge frames to the source server.
    const socket = path.join(process.env.PP_TEST_DIR, 'dispatch.sock');
    const sent = Array.from({ length: 9 }, (_, i) => String(i));
    const received = [];
    bridge.controlServerStart(socket, process.getuid(), (kind, client, pid, uid, data) => {
      if (kind === 'frame') received.push(data);
    });
    // Exiting another environment must not abort the current server's dispatcher.
    const observer = new Worker('require(process.env.PP_BRIDGE_ADDON)', { eval: true });
    assert.deepEqual(await once(observer, 'exit'), [0]);
    assert.equal(snapshot().envExits, 1);
    const peer = require('node:net').createConnection(socket);
    try {
      await once(peer, 'connect');
      peer.write(sent.join('\n') + '\n');
      await until(() => received.length === sent.length);
      assert.deepEqual(received, sent);
    } finally {
      peer.destroy();
      await bridge.controlServerStop();
    }
    assert.ok(!fs.existsSync(socket));
  },

  async 'control-owner-exit'() {
    // Closing the worker must leave the server joinable from the other environment.
    const socket = path.join(process.env.PP_TEST_DIR, 'ctrl.sock');
    const worker = new Worker(`
      const { workerData } = require('node:worker_threads');
      const bridge = require(process.env.PP_BRIDGE_ADDON);
      bridge.controlServerStart(workerData, process.getuid(), () => {});
      process.exit(0);
    `, { eval: true, workerData: socket });
    assert.deepEqual(await once(worker, 'exit'), [0]);
    assert.equal(snapshot().envExits, 1);
    assert.ok(fs.existsSync(socket));
    await bridge.controlServerStop();
    assert.ok(!fs.existsSync(socket));
  },

  async 'env-exit-latches-unused-process'() {
    const worker = new Worker(`require(process.env.PP_BRIDGE_ADDON);`, { eval: true });
    await new Promise(resolve => worker.on('exit', resolve));
    const state = snapshot();
    assert.equal(state.phase, 'unclaimed');
    assert.equal(state.latched, true);
    assert.equal(state.envExits, 1);
    // A fresh environment in this process must inherit the binding without
    // gaining permission to start a session after the previous env exited.
    const next = new Worker(`
      const assert = require('node:assert/strict');
      const bridge = require(process.env.PP_BRIDGE_ADDON);
      assert.equal(JSON.parse(bridge.coreInfo()).bound, true);
      assert.equal(bridge.bindCore('other', 'sing-box', 'pp-box-8'), false);
      assert.equal(bridge.bindCore('sing-box', 'sing-box', 'pp-box-8'), true);
    `, { eval: true });
    assert.equal(await new Promise((resolve, reject) => {
      next.once('error', reject);
      next.once('exit', resolve);
    }), 0);
    configure();
    assert.throws(() => start(settleNow), refused('process_environment_exited'));
    await assert.rejects(bridge.sessionUpdateNetwork(OFFLINE), refused('not_running'));
    assert.equal(fakeState().starts, 0);
  },

  async 'network-snapshot'() {
    assert.equal(bridge.sessionSetLocalDns, undefined);
    assert.equal(bridge.sessionResetNetwork, undefined);
    for (const args of [[], [null], [{}], [''], ['{}\0'], ['{}\n'], [OFFLINE, 'extra'],
      [OFFLINE.padEnd(4097)], [OFFLINE.padEnd(4095) + 'é']]) {
      assert.throws(() => bridge.sessionUpdateNetwork(...args), refused('invalid_argument'));
    }
    await assert.rejects(bridge.sessionUpdateNetwork('not-json'), refused('invalid_argument'));
    assert.equal(fakeState().networkUpdates, 0);
    const online = { servers: ['192.0.2.53'], link: { name: 'wlan0', type: 'wifi', mtu: 1500, expensive: false } };
    assert.equal(await bridge.sessionUpdateNetwork(JSON.stringify(online).padEnd(4096)), undefined);
    assert.deepEqual(fakeState().lastNetwork, online);
    assert.equal(snapshot().latched, false);

    configure({ gate: true });
    const starting = start(settleNow);
    await assert.rejects(bridge.sessionUpdateNetwork(OFFLINE), refused('not_running'));
    fake.openGate();
    await starting;
    const gone = { ...online, link: { ...online.link, name: 'missing0' } };
    await assert.rejects(bridge.sessionUpdateNetwork(JSON.stringify(gone)), refused('interface_unavailable'));
    assert.deepEqual(fakeState().lastNetwork, online);
    assert.equal(await bridge.sessionUpdateNetwork(OFFLINE), undefined);
    assert.deepEqual(fakeState().lastNetwork, { servers: [] });

    bridge.sessionCancel();
    await assert.rejects(bridge.sessionUpdateNetwork(OFFLINE), refused('not_running'));
    await bridge.sessionStop();
    await bridge.sessionDrain();
    await assert.rejects(bridge.sessionUpdateNetwork(OFFLINE), refused('not_running'));
    assert.equal(fakeState().networkUpdates, 2);
  },

  async 'runtime-groups-select-probe'() {
    const info = JSON.parse(bridge.coreInfo());
    assert.equal(info.abi, 'pp-box-8');
    // Offline checkConfig works before start and never latches the process on failure.
    await bridge.checkConfig('{"ok":true}', WORK_DIR);
    await assert.rejects(bridge.checkConfig('{"__fake_bad_config__":true}', WORK_DIR), refused('invalid_config'));
    assert.equal(snapshot().latched, false);

    // Before start: runtime controls fail with not_running without latching the process.
    await assert.rejects(bridge.sessionGroups(0, 16), refused('not_running'));
    await assert.rejects(bridge.sessionSelectNode('proxy', 'direct-b'), refused('not_running'));
    await assert.rejects(bridge.sessionConnections('{"action":"list"}'), refused('not_running'));
    await assert.rejects(bridge.sessionProbe('{"nodeIds":["direct-a"],"timeoutMs":5000}'), refused('not_running'));
    await assert.rejects(bridge.sessionGetMode(), refused('not_running'));
    await assert.rejects(bridge.sessionSetMode('global'), refused('not_running'));
    await assert.rejects(bridge.sessionCloseIdleConnections(), refused('not_running'));
    assert.equal(bridge.sessionPause, undefined);
    assert.equal(bridge.sessionWake, undefined);
    await assert.rejects(bridge.sessionReload(7, '{"ok":true}', WORK_DIR), refused('not_running'));
    assert.equal(snapshot().latched, false);

    assert.throws(() => bridge.sessionGroups(-1, 16), refused('invalid_argument'));
    assert.throws(() => bridge.sessionGroups(0, 33), refused('invalid_argument'));
    assert.throws(() => bridge.sessionSelectNode('', 'direct-b'), refused('invalid_argument'));
    assert.throws(() => bridge.sessionSelectNode('proxy\n', 'direct-b'), refused('invalid_argument'));
    assert.throws(() => bridge.sessionProbe('x'), refused('invalid_argument'));
    assert.throws(() => bridge.checkConfig('', WORK_DIR), refused('invalid_argument'));
    assert.throws(() => bridge.sessionSetMode(''), refused('invalid_argument'));
    assert.throws(() => bridge.sessionSetMode('rule\n'), refused('invalid_argument'));

    configure();
    await start(settleNow);
    const mode0 = JSON.parse(await bridge.sessionGetMode());
    assert.equal(mode0.current, 'Rule');
    assert.deepEqual(mode0.modes, ['Rule', 'Global', 'Direct']);
    await bridge.sessionSetMode('global');
    assert.equal(JSON.parse(await bridge.sessionGetMode()).current, 'Global');
    await assert.rejects(bridge.sessionSetMode('unknown'), refused('mode_not_found'));
    await bridge.sessionCloseIdleConnections();
    await bridge.sessionCloseIdleConnections();
    assert.equal(fakeState().idleCleanups, 2);

    const page1 = JSON.parse(await bridge.sessionGroups(0, 1));
    assert.equal(page1.total, 2);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.nextOffset, 1);
    assert.equal(page1.groups[0].id, 'proxy');
    assert.equal(page1.groups[0].selected, 'direct-a');
    const page2 = JSON.parse(await bridge.sessionGroups(1, 1));
    assert.equal(page2.hasMore, false);
    assert.equal(page2.groups[0].id, 'auto');

    await bridge.sessionSelectNode('proxy', 'direct-b');
    const updated = JSON.parse(await bridge.sessionGroups(0, 1));
    assert.equal(updated.groups[0].selected, 'direct-b');

    await assert.rejects(bridge.sessionSelectNode('auto', 'direct-a'), refused('group_not_selectable'));
    await assert.rejects(bridge.sessionSelectNode('missing', 'direct-a'), refused('group_not_found'));
    await assert.rejects(bridge.sessionSelectNode('proxy', 'missing'), refused('node_not_found'));

    assert.deepEqual(JSON.parse(await bridge.sessionConnections('{"action":"list"}')).records, []);
    const probed = JSON.parse(await bridge.sessionProbe('{"nodeIds":["direct-a","block-out"],"timeoutMs":5000}'));
    assert.equal(probed.version, 1);
    assert.equal(probed.results[0].ok, true);
    assert.equal(probed.results[0].delayMs, 24);
    assert.equal(probed.results[1].ok, false);
    assert.equal(probed.results[1].errorCode, 'unsupported_outbound');

    bridge.sessionCancel();
    await bridge.sessionStop();
    await bridge.sessionDrain();
    await assert.rejects(bridge.sessionGroups(0, 16), refused('not_running'));
  },

  async 'stop-cancels-inflight-probe'() {
    configure();
    await start(settleNow);
    fake.configureProbe(true);
    const firstProbe = bridge.sessionProbe('{"nodeIds":["direct-a"],"timeoutMs":5000}');
    await delay(30);
    await assert.rejects(bridge.sessionProbe('{"nodeIds":["direct-a"],"timeoutMs":5000}'), refused('probe_busy'));
    bridge.sessionCancel();
    await bridge.sessionStop();
    await assert.rejects(firstProbe, e => e.code === 'cancelled' || e.code === 'not_running');
    await bridge.sessionDrain();
    assert.equal(snapshot().phase, 'released');
  },

  async 'reload-happy-and-non-destructive-reject'() {
    configure();
    await start(settleNow);
    assert.equal(fakeState().starts, 1);
    assert.equal(fakeState().lastTunFd, 7);

    // Invalid config fails non-destructively without closing the running box.
    await assert.rejects(bridge.sessionReload(7, '{"__fake_bad_config__":true}', WORK_DIR), refused('invalid_config'));
    assert.equal(snapshot().phase, 'running');
    assert.equal(fakeState().closes, 0);
    assert.equal(fakeState().starts, 1);

    // Valid reload closes old box and starts new box on the same TUN fd.
    await bridge.sessionReload(7, '{"reloaded":true}', WORK_DIR);
    assert.equal(snapshot().phase, 'running');
    assert.equal(fakeState().closes, 1);
    assert.equal(fakeState().starts, 2);
    assert.equal(fakeState().lastTunFd, 7);

    // Protection still works after reload.
    const file = socketStandIn();
    assert.equal(await dialResult(fake.dial(file)), 0);

    await bridge.sessionStop();
    await bridge.sessionDrain();
    assert.equal(snapshot().phase, 'released');
  },

  async 'reload-suspend-wakes-dials-and-resumes'() {
    configure({ close: 'joinsDials' });
    const deliveredIds = [];
    await start((id) => { deliveredIds.push(id); });
    const stuckFile = socketStandIn();
    const stuckDial = fake.dial(stuckFile);
    await until(() => deliveredIds.length === 1);
    // Reload suspends the queue, waking the stuck dial with kClosed so PpBoxClose joins cleanly,
    // while keeping the delivered duplicate owned until JS settles it.
    await bridge.sessionReload(7, '{"reloaded":true}', WORK_DIR);
    assert.equal(await dialResult(stuckDial), CLOSED);
    assert.equal(snapshot().phase, 'running');
    assert.equal(snapshot().heldDuplicates, 1);

    // Late settle of the pre-reload delivered duplicate releases the duplicate (returns false since dial already ended).
    assert.equal(bridge.sessionSettle(deliveredIds[0], false), false);
    assert.equal(snapshot().heldDuplicates, 0);

    // Post-reload dial works after Resume().
    const postFile = socketStandIn();
    const postDial = fake.dial(postFile);
    await until(() => deliveredIds.length === 2);
    assert.equal(bridge.sessionSettle(deliveredIds[1], true), true);
    assert.equal(await dialResult(postDial), 0);

    configure({ close: 'ok' });
    await bridge.sessionStop();
    await bridge.sessionDrain();
    assert.equal(snapshot().phase, 'released');
  },

  async 'reload-close-failure-latches'() {
    configure({ close: 'fails' });
    await start(settleNow);
    await assert.rejects(bridge.sessionReload(7, '{"reloaded":true}', WORK_DIR), refused('core_cleanup_failed'));
    assert.equal(snapshot().phase, 'core_failed');
    assert.equal(snapshot().error, 'core_cleanup_failed');
    await assert.rejects(bridge.sessionStop(), refused('core_cleanup_failed'));
    await assert.rejects(bridge.sessionDrain(), refused('core_not_stopped'));
    return 'exit';
  },

  async 'reload-start-failure-latches'() {
    configure();
    await start(settleNow);
    configure({ start: 'failsUncertain' });
    await assert.rejects(bridge.sessionReload(7, '{"reloaded":true}', WORK_DIR), refused('core_start_failed'));
    assert.equal(snapshot().phase, 'start_failed');
    assert.equal(snapshot().error, 'core_start_failed');
    await assert.rejects(bridge.sessionStop(), refused('core_cleanup_failed'));
    return 'exit';
  },

  async 'reload-cancel-during-reload'() {
    configure();
    const deliveredIds = [];
    await start((id) => { deliveredIds.push(id); });
    const dialFile = socketStandIn();
    // Dial during reload start blocks until sessionCancel() wakes it with kClosed;
    // the delivered duplicate remains owned until sessionSettle releases it.
    configure({ dialsDuringStart: 1, dialFd: dialFile });
    const pendingReload = bridge.sessionReload(7, '{"reloaded":true}', WORK_DIR);
    await until(() => deliveredIds.length === 1);
    await assert.rejects(bridge.sessionUpdateNetwork(OFFLINE), refused('not_running'));
    bridge.sessionCancel();
    await pendingReload;
    assert.deepEqual(fakeState().startDials, [CLOSED]);
    assert.equal(bridge.sessionSettle(deliveredIds[0], false), false);
    await bridge.sessionStop();
    await bridge.sessionDrain();
    assert.equal(snapshot().phase, 'released');
  },

  async 'protect-tsfn-queue-bounded'() {
    configure();
    const delivered = [];
    await start((id, fd) => {
      delivered.push(fd);
      settleNow(id);
    });
    const file = socketStandIn();
    const totalDials = 300;
    const handles = [];
    const burstStart = Date.now();
    for (let i = 0; i < totalDials; i++) {
      handles.push(fake.dial(file));
    }
    // Keep the JS event loop synchronously busy briefly so TSFN callbacks cannot drain during the burst.
    const deadline = Date.now() + 500;
    let fastFailed = 0;
    while (Date.now() < deadline) {
      fastFailed = handles.filter(h => {
        const res = fake.dialResult(h);
        return res === DISPATCH_FAILED || res === CAPACITY;
      }).length;
      if (fastFailed >= totalDials - 256) break;
    }
    assert(fastFailed > 0, `expected excess dials to fail fast, got ${fastFailed}`);
    assert(Date.now() - burstStart < 2000, 'excess dials must fail fast without waiting for timeout');
    const results = await Promise.all(handles.map(h => dialResult(h)));
    const succeeded = results.filter(r => r === 0).length;
    const rejected = results.filter(r => r === DISPATCH_FAILED || r === CAPACITY).length;
    assert.equal(succeeded + rejected, totalDials, `unexpected dial results: ${JSON.stringify(results)}`);
    assert(rejected > 0, 'expected excess dials to be rejected');
    for (const fd of delivered) {
      assert(!holds(fd, file), 'settled duplicate was not released');
    }
    assert.equal(snapshot().heldDuplicates, 0);
    await bridge.sessionStop();
    await bridge.sessionDrain();
    const done = snapshot();
    assert.equal(done.phase, 'released');
    assert.equal(done.dispatcher, 'finalized');
  },
};

const name = process.argv[2];
const watchdog = setTimeout(() => { console.error(`FAIL: ${name} did not settle`); process.exit(1); }, 30000);
watchdog.unref(); // A released session leaves nothing referenced, so the process must exit by itself.
scenarios[name]().then(result => {
  console.log(`PASS: ${name}`);
  if (result === 'exit') process.exit(0);
}, error => {
  console.error(`FAIL: ${name}`);
  console.error(error);
  process.exit(1);
});
