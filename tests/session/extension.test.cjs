// ExtensionSession, NativeCoreResource and HarmonyExtensionExit with injected fakes. The same
// classes over the real bridge addon run in native/bridge/tests/run_session_tests.py.
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const directory = path.dirname(process.argv[2]);
const { ExtensionSession } = require(path.join(directory, 'ExtensionSession.js'));
const { NativeCoreResource } = require(path.join(directory, 'NativeCoreResource.js'));
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function hostFixture() {
  const release = deferred(), ends = [];
  const driver = {
    starts: 0, releases: 0,
    async start() { this.starts++; },
    release() { this.releases++; return release.promise; }
  };
  const exit = { end: async () => { ends.push(session.snapshot()); } };
  const session = new ExtensionSession(driver, exit, 10000, 50);
  return { session, driver, release, ends, exit };
}
function cancellation() {
  const fired = deferred();
  return { token: { cancelled: false, whenCancelled: fired.promise }, fire() { this.token.cancelled = true; fired.resolve(); } };
}
function bindingFixture() {
  const calls = [];
  const start = deferred();
  let onProtect;
  const binding = {
    sessionStart(fd, config, dir, callback) { calls.push(`start:${fd}:${config}:${dir}`); onProtect = callback; return start.promise; },
    sessionCancel() { calls.push('cancel'); },
    async sessionStop() { calls.push('stop'); },
    async sessionDrain() { calls.push('drain'); },
    sessionSettle(id, ok) { calls.push(`settle:${id}:${ok}`); return true; }
  };
  return { binding, calls, start, protect: (id, fd) => onProtect(id, fd) };
}
async function main() {
  {
    const f = hostFixture();
    assert.throws(() => f.session.start('bad op', 'profile'), /invalid_start/);
    assert.equal(f.session.start('op', 'profile').state, 'Starting'); // Invalid input consumed nothing.
    await tick();
    assert.equal(f.session.snapshot().state, 'Connected');
    assert.equal(f.session.start('op', 'profile').state, 'Connected');
    assert.throws(() => f.session.start('other', 'profile'), /process_session_used/);
    const stopping = f.session.stop();
    assert.equal((await stopping).state, 'Stopping'); // Past the stop deadline, release still runs.
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(f.ends.length, 0, 'the Extension ended before release settled');
    assert.equal(f.session.extensionExit(), 'running');
    f.release.resolve();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(f.ends.map(s => s.state), ['Idle']);
    assert.equal(f.session.extensionExit(), 'requested');
    assert.throws(() => f.session.start('other', 'profile'), /process_session_used/);
    await f.session.stop();
    assert.equal(f.driver.starts, 1);
  }
  {
    const f = hostFixture();
    f.session.start('op', 'profile');
    await tick();
    f.release.reject(new Error('cleanup failed'));
    assert.equal((await f.session.stop()).state, 'Failed');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(f.ends.map(s => s.state), ['Failed']); // Process exit reclaims what release could not.
    await f.session.stop(); // A retried release is not a second exit request.
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(f.ends.length, 1);
    assert.equal(f.driver.releases, 2);
  }
  for (const failure of ['reject', 'throw']) {
    const f = hostFixture();
    f.exit.end = failure === 'reject' ? async () => { throw new Error('denied'); } : () => { throw new Error('denied'); };
    f.session.start('op', 'profile');
    await tick();
    f.release.resolve();
    await f.session.stop();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(f.session.extensionExit(), 'failed');
  }
  {
    const f = bindingFixture(), c = cancellation();
    const core = new NativeCoreResource(f.binding, '{}', '/session');
    await core.stop();
    await core.drainCallbacks();
    assert.deepEqual(f.calls, []); // Nothing attempted, nothing owned.
    const protector = { calls: [], protect(fd) { this.calls.push(fd); return this.next(fd); } };
    const starting = core.start(9, c.token, protector);
    assert.deepEqual(f.calls, ['start:9:{}:/session']);
    protector.next = async () => {};
    f.protect(1, 31);
    protector.next = async () => { throw new Error('denied'); };
    f.protect(2, 32);
    protector.next = () => { throw new Error('sync'); };
    f.protect(3, 33);
    await tick();
    assert.deepEqual(protector.calls, [31, 32, 33]);
    assert.deepEqual(f.calls.slice(1).sort(), ['settle:1:true', 'settle:2:false', 'settle:3:false']);
    c.fire();
    await tick();
    assert.equal(f.calls.at(-1), 'cancel'); // Cancellation wakes the bridge before start returns.
    let settled = false;
    starting.then(() => { settled = true; });
    await tick();
    assert.equal(settled, false, 'start settled before the native start returned');
    f.start.resolve();
    await starting;
    await assert.rejects(core.start(9, cancellation().token, protector), /core_already_started/);
    await core.stop();
    await core.drainCallbacks();
    assert.deepEqual(f.calls.slice(-2), ['stop', 'drain']);
  }
  { // Review B1: a refused start must not stop, drain or cancel the running owner's session.
    const f = bindingFixture(), owner = cancellation(), refused = cancellation();
    const running = new NativeCoreResource(f.binding, '{}', '/a');
    const starting = running.start(9, owner.token, { protect: async () => {} });
    f.start.resolve();
    await starting;
    const second = new NativeCoreResource(f.binding, '{}', '/b');
    const start = f.binding.sessionStart;
    f.binding.sessionStart = () => { throw new Error('process_session_used'); };
    await assert.rejects(second.start(9, refused.token, { protect: async () => {} }), /process_session_used/);
    f.binding.sessionStart = start;
    refused.fire();
    await tick();
    await second.stop();
    await second.drainCallbacks();
    await assert.rejects(second.start(9, cancellation().token, { protect: async () => {} }), /core_already_started/);
    assert.deepEqual(f.calls, ['start:9:{}:/a']); // Nothing reached the owner's session.
    await running.stop();
    assert.deepEqual(f.calls.slice(-1), ['stop']);
  }
  { // A settle or cancel the bridge rejects is dropped, not an unhandled rejection.
    const f = bindingFixture();
    f.binding.sessionSettle = () => { throw new Error('environment gone'); };
    const core = new NativeCoreResource(f.binding, '{}', '/s');
    const unhandled = [];
    const listener = reason => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    core.start(9, cancellation().token, { protect: async () => {} });
    f.protect(1, 31);
    await new Promise(resolve => setTimeout(resolve, 20));
    process.off('unhandledRejection', listener);
    assert.deepEqual(unhandled, []);
  }
  { // A synchronous throw in sessionCancel does not reject or block start/stop settlement.
    const f = bindingFixture(), c = cancellation();
    f.binding.sessionCancel = () => { throw new Error('cancel denied'); };
    const core = new NativeCoreResource(f.binding, '{}', '/s');
    const unhandled = [];
    const listener = reason => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      const starting = core.start(9, c.token, { protect: async () => {} });
      c.fire();
      await tick();
      f.start.resolve();
      await starting;
      await core.stop();
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.deepEqual(unhandled, []);
    } finally {
      process.off('unhandledRejection', listener);
    }
  }
  {
    const f = bindingFixture(), c = cancellation();
    c.fire();
    const core = new NativeCoreResource(f.binding, '{}', '/session');
    await assert.rejects(core.start(9, c.token, { protect: async () => {} }), /cancelled/);
    await core.stop();
    assert.deepEqual(f.calls, []); // A cancelled start never claims the process.
  }
  {
    // NativeCoreResource.applyPolicy runs sessionSelectNode then sessionSetMode sequentially.
    const f = bindingFixture();
    f.binding.sessionSetMode = async mode => { f.calls.push(`mode:${mode}`); };
    f.binding.sessionSelectNode = async (tag, node) => { f.calls.push(`select:${tag}:${node}`); };
    const core = new NativeCoreResource(f.binding, '{}', '/session');
    const c = cancellation();
    await assert.rejects(core.applyPolicy({ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'n1' }, '__pp_global__', c.token), /not_running/);
    const starting = core.start(9, c.token, { protect: async () => {} });
    f.start.resolve();
    await starting;
    await core.applyPolicy({ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'n1' }, '__pp_global__', c.token);
    await core.applyPolicy({ routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: 'stale' }, '__pp_global__', c.token);
    assert.deepEqual(f.calls, ['start:9:{}:/session', 'select:__pp_global__:n1', 'mode:global', 'mode:rule']);
    f.binding.sessionSelectNode = async () => { throw new Error('unavailable'); };
    await assert.rejects(core.applyPolicy({ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'n1' },
      '__pp_global__', c.token), /unavailable/);
    assert.equal(f.calls.at(-1), 'mode:rule');
    c.fire();
    await assert.rejects(core.applyPolicy({ routingMode: 'direct', dnsStrategy: 'profile', globalOutbound: 'n1' }, '__pp_global__', c.token), /cancelled/);
  }
  {
    // startOperationId stays pinned to the initial start op across reloads.
    const release = deferred();
    const driver = {
      starts: 0, reloads: 0,
      async start() { this.starts++; },
      async reload() { this.reloads++; return 'applied'; },
      release() { return release.promise; }
    };
    const session = new ExtensionSession(driver, { end: async () => {} });
    session.start('op-start', 'profile');
    await tick();
    assert.equal(await session.applyChange('op-r1', 'profile-2'), 'applied');
    assert.equal(session.snapshot().operationId, 'op-r1');
    assert.equal(session.start('op-start', 'profile').operationId, 'op-r1');
    assert.equal(driver.starts, 1);
    assert.throws(() => session.start('op-r1', 'profile'), /process_session_used/);
    assert.throws(() => session.start('op-other', 'profile'), /process_session_used/);
    const stopped = session.stop();
    release.resolve();
    await stopped;
  }
  {
    const driver = { async start() {}, async release() {} };
    const session = new ExtensionSession(driver, { end: async () => {} });
    session.start('op-start', 'profile');
    await tick();
    assert.equal(await session.applyChange('op-r1', 'profile-2'), 'rebuild');
    assert.equal(session.snapshot().operationId, 'op-start');
    assert.equal(session.profileRef(), 'profile');
    await session.stop();
  }
  {
    const wants = [], events = [], failures = [];
    let current = true;
    const stopVpnExtensionAbility = want => {
      wants.push(want);
      if (failures.length) {
        const failure = failures.shift();
        if (failure.sync) throw failure;
        return Promise.reject(failure);
      }
      return Promise.resolve();
    };
    const load = Module._load;
    Module._load = function (request, ...rest) {
      if (request === '@kit.NetworkKit') {
        return { vpnExtension: { stopVpnExtensionAbility } };
      }
      return load.call(this, request, ...rest);
    };
    const { HarmonyExtensionExit } = require(path.join(directory, 'HarmonyExtensionExit.js'));
    Module._load = load;
    function stop(...errors) {
      wants.length = events.length = 0;
      failures.push(...errors);
      return new HarmonyExtensionExit('com.example.app', 'VpnAbility',
        kind => events.push(kind), () => current).end();
    }
    const want = { bundleName: 'com.example.app', abilityName: 'VpnAbility' };
    await stop();
    assert.deepEqual(wants, [want]);
    assert.deepEqual(events, []);
    for (const code of [401, 16000001, 16000002, 16000006, 16000011, 16200001, 999, '16000050', undefined]) {
      const error = { code, message: 'private' };
      await assert.rejects(stop(error), e => e === error);
      assert.deepEqual(wants, [want]);
      assert.deepEqual(events, [Number.isInteger(code) && code !== 999 ? 'exit_failed_' + code : 'exit_failed']);
    }
    const transient = { code: 16000050 };
    const originalTimer = global.setTimeout;
    const timers = [];
    global.setTimeout = (callback, delay) => timers.push({ callback, delay });
    try {
      for (const scenario of ['success', 'double', 'different', 'destroyed']) {
        const last = { code: scenario === 'different' ? 401 : 16000050 };
        const failAgain = scenario === 'double' || scenario === 'different';
        const result = failAgain ? stop({ ...transient, sync: true }, last) : stop(transient);
        await tick();
        assert.deepEqual(wants, [want]);
        assert.deepEqual(events, ['exit_failed_16000050']);
        assert.equal(timers.length, 1);
        const timer = timers.shift();
        assert.equal(timer.delay, 500);
        current = scenario !== 'destroyed';
        timer.callback();
        if (failAgain) await assert.rejects(result, e => e === last);
        else await result;
        assert.deepEqual(wants, current ? [want, want] : [want]);
        const expected = ['exit_failed_16000050'];
        if (current) expected.push('exit_retry');
        if (failAgain) expected.push('exit_failed_' + last.code);
        assert.deepEqual(events, expected);
        assert.equal(timers.length, 0);
      }
      await stop();
      assert.deepEqual(wants, []);
    } finally {
      global.setTimeout = originalTimer;
    }
  }
  console.log('PASS: Extension session host and native core resource with fakes; native runtime in its own suite');
}
const watchdog = setTimeout(() => { console.error('FAIL: extension test did not settle'); process.exit(1); }, 5000);
main().then(() => clearTimeout(watchdog), error => {
  clearTimeout(watchdog); console.error(error); process.exitCode = 1;
});
