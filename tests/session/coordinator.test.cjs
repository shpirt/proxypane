const assert = require('node:assert/strict');
const path = require('node:path');
const { SessionCoordinator } = require(process.argv[2]);
const { ReloadError } = require(path.join(path.dirname(process.argv[2]), 'ResourceSessionDriver.js'));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const acquisition = deferred(), cleanup = deferred();
  const driver = {
    starts: 0, releases: 0, token: undefined,
    start(ref, token) { this.starts++; this.token = token; return acquisition.promise; },
    release() { this.releases++; return cleanup.promise; }
  };
  return { acquisition, cleanup, driver, coordinator: new SessionCoordinator(driver) };
}
async function main() {
  // Exercise the production deadline without waiting in real time.
  const { mock } = require('node:test');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    for (const slowSuccess of [true, false]) {
      const { coordinator, driver, acquisition, cleanup } = fixture();
      coordinator.start('coldStart', 'profile1');
      await tick();
      mock.timers.tick(29999);
      assert.equal(coordinator.snapshot().state, 'Starting');
      if (slowSuccess) {
        acquisition.resolve();
        await tick();
        mock.timers.tick(1);
        assert.equal(coordinator.snapshot().state, 'Connected');
      } else {
        mock.timers.tick(1);
        assert.equal(driver.token.cancelled, true);
        assert.equal(coordinator.snapshot().error, 'start_timeout');
        acquisition.resolve();
      }
      cleanup.resolve();
      await coordinator.stop();
    }
  } finally {
    mock.timers.reset();
  }
  {
    // Once an explicit switch fails the old revision must no longer carry traffic,
    // even if the failure happened before native close. Cancellation keeps its own cause.
    for (const failure of [new ReloadError('store_not_found', true), new Error('profile_invalid'),
      new ReloadError('invalid_config', true), new ReloadError('core_start_failed', false)]) {
      const f = fixture();
      f.driver.reload = async () => { throw failure; };
      const c = f.coordinator;
      c.start('initial', 'p1:r1');
      f.acquisition.resolve(); await tick();
      await assert.rejects(c.applyChange('switch', 'p1:r2'), error => error === failure);
      await tick();
      assert.deepEqual(c.snapshot(), { operationId: 'initial', state: 'Stopping', error: 'start_failed' });
      assert.equal(c.profileRef(), 'p1:r1');
      assert.equal(f.driver.token.cancelled, true);
      assert.equal(f.driver.releases, 1);
      assert.throws(() => c.start('next', 'p3'), /busy/);
      f.cleanup.resolve();
      assert.equal((await c.stop()).state, 'Idle');
    }
  }
  {
    const { coordinator: c, driver: d, acquisition: a, cleanup: r } = fixture();
    assert.equal(c.start('op1', 'profile1').state, 'Starting');
    assert.equal(c.start('op1', 'profile2').state, 'Starting');
    assert.throws(() => c.start('op2', 'profile1'), /busy/);
    await tick(); assert.equal(d.starts, 1);
    a.resolve(); await tick(); assert.equal(c.snapshot().state, 'Connected');
    const copy = c.snapshot(); copy.state = 'Idle';
    assert.equal(c.snapshot().state, 'Connected');
    const stop = c.stop(); assert.equal(c.stop(), stop);
    assert.equal(d.token.cancelled, true);
    await tick(); assert.equal(d.releases, 1);
    assert.equal(c.snapshot().state, 'Stopping');
    assert.throws(() => c.start('op2', 'profile1'), /busy/);
    r.resolve(); assert.equal((await stop).state, 'Idle');
    assert.equal(c.start('op1', 'profile1').state, 'Idle');
    assert.equal(d.starts, 1); // late retry must not reconnect a stopped operation
    c.start('op2', 'profile1'); await tick(); assert.equal(d.starts, 2);
    await c.stop();
  }
  {
    const { coordinator: c, driver: d, acquisition: a, cleanup: r } = fixture();
    c.start('op', 'profile'); await tick(); const stop = c.stop();
    assert.equal(d.token.cancelled, true); assert.equal(d.releases, 0);
    a.resolve(); await tick(); // late start completion cannot publish Connected
    assert.equal(c.snapshot().state, 'Stopping'); assert.equal(d.releases, 1);
    r.resolve(); assert.equal((await stop).state, 'Idle');
  }
  {
    const { coordinator: c, driver: d, cleanup: r } = fixture();
    c.start('op', 'profile'); const stop = c.stop(); await tick();
    assert.equal(d.starts, 0); r.resolve(); await stop;
  }
  {
    const { coordinator: c, driver: d, acquisition: a, cleanup: r } = fixture();
    c.start('op', 'profile'); await tick(); a.reject(new Error('private detail'));
    await tick(); assert.equal(d.releases, 1); assert.equal(c.snapshot().state, 'Stopping');
    const stop = c.stop(); r.resolve();
    assert.deepEqual(await stop, { operationId: 'op', state: 'Idle', error: 'start_failed' });
  }
  {
    const { coordinator: c, driver: d, acquisition: a, cleanup: r } = fixture();
    c.start('op', 'profile'); await tick(); a.resolve(); await tick();
    const stop = c.stop(); r.reject(new Error('private cleanup detail'));
    assert.equal((await stop).state, 'Failed');
    assert.equal(c.snapshot().error, 'cleanup_failed');
    assert.throws(() => c.start('other', 'profile'), /busy/);
    d.release = async () => {};
    assert.equal((await c.stop()).state, 'Idle');
    assert.equal(c.start('other', 'profile').state, 'Starting'); await c.stop();
  }
  {
    let released = 0;
    const c = new SessionCoordinator({ start() { throw new Error('sync'); },
      async release() { released++; } });
    c.start('op', 'profile'); await tick();
    assert.equal(c.snapshot().state, 'Idle'); assert.equal(released, 1);
    assert.equal(c.snapshot().error, 'start_failed');
  }
  {
    const { coordinator: c, driver: d } = fixture();
    for (const invalid of ['', '../secret', 'https://host', 'a'.repeat(129)]) {
      assert.throws(() => c.start(invalid, 'profile'), /invalid_start/);
      assert.throws(() => c.start('op', invalid), /invalid_start/);
    }
    assert.equal((await c.stop()).state, 'Idle'); assert.equal(d.starts, 0);
  }
  {
    // The profile store's reference format `<id>:r<rev>` (M2-003) is accepted as an opaque key.
    const { coordinator: c, driver: d, acquisition: a, cleanup: r } = fixture();
    const ref = '0b5f2a8e-1c3d-4e5f-8a9b-0c1d2e3f4a5b:r12';
    let seen;
    d.start = function (value) { this.starts++; seen = value; return a.promise; };
    let started;
    assert.doesNotThrow(() => { started = c.start('op', ref); });
    assert.equal(started.state, 'Starting');
    await tick(); assert.equal(seen, ref);
    a.resolve(); r.resolve(); assert.equal((await c.stop()).state, 'Idle');
  }
  {
    let token, releases = 0;
    const c = new SessionCoordinator({
      async start(ref, cancellation) {
        token = cancellation;
        await cancellation.whenCancelled;
        throw new Error('expected cancellation');
      },
      async release() { releases++; }
    });
    c.start('wake', 'profile'); await tick();
    const stopped = await c.stop();
    assert.equal(token.cancelled, true);
    await token.whenCancelled; // cancellation remains observable to late waiters
    assert.equal(stopped.state, 'Idle'); assert.equal(stopped.error, 'none');
    assert.equal(releases, 1);
  }
  {
    const reachedDriver = deferred(), lateAcquisition = deferred(), release = deferred();
    let token, releases = 0;
    const c = new SessionCoordinator({
      async start(ref, cancellation) {
        token = cancellation; reachedDriver.resolve();
        await lateAcquisition.promise; // models an uncancellable platform acquisition
        throw new Error('late completion after timeout');
      },
      async release() { releases++; await release.promise; }
    }, 10);
    c.start('deadline', 'profile'); await reachedDriver.promise;
    await token.whenCancelled;
    assert.equal(c.snapshot().state, 'Stopping');
    assert.equal(c.snapshot().error, 'start_timeout');
    assert.equal(releases, 0);
    assert.throws(() => c.start('overlap', 'profile'), /busy/);
    const stopped = c.stop(); lateAcquisition.resolve(); await tick();
    assert.equal(releases, 1); assert.equal(c.snapshot().state, 'Stopping');
    release.resolve();
    assert.equal((await stopped).error, 'start_timeout');
    assert.equal(c.snapshot().state, 'Idle');
  }
  {
    const c = new SessionCoordinator({ async start() {}, async release() {} }, 10);
    c.start('ready', 'profile'); await tick();
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(c.snapshot().state, 'Connected');
    assert.equal(c.snapshot().error, 'none'); await c.stop();
    for (const timeout of [0, -1, 1.5, NaN, Infinity, 2147483648]) {
      assert.throws(() => new SessionCoordinator({}, timeout), /invalid_start_timeout/);
    }
  }
  {
    const acquisition = deferred(), cleanup = deferred();
    let releases = 0;
    const c = new SessionCoordinator({ start() { return acquisition.promise; },
      async release() { releases++; await cleanup.promise; } }, 1000, 10);
    c.start('stopDeadline', 'profile'); await tick();
    const stop = c.stop();
    assert.deepEqual(await stop, { operationId: 'stopDeadline', state: 'Stopping', error: 'stop_timeout' });
    assert.equal(c.stop(), stop); assert.equal(releases, 0);
    assert.throws(() => c.start('new', 'profile'), /busy/);
    acquisition.resolve(); await tick();
    assert.equal(releases, 1); assert.equal(c.snapshot().state, 'Stopping');
    assert.equal(c.stop(), stop); // no parallel retry while release is in flight
    cleanup.resolve(); await tick();
    assert.deepEqual(c.snapshot(), { operationId: 'stopDeadline', state: 'Idle', error: 'none' });
    c.start('new', 'profile'); await tick(); await c.stop();
  }
  {
    const cleanup = deferred();
    const driver = { async start() {}, release() { return cleanup.promise; } };
    const c = new SessionCoordinator(driver, 1000, 10);
    c.start('lateFailure', 'profile'); await tick();
    assert.equal((await c.stop()).error, 'stop_timeout');
    cleanup.reject(new Error('private late failure')); await tick();
    assert.equal(c.snapshot().state, 'Failed');
    assert.equal(c.snapshot().error, 'cleanup_failed');
    assert.throws(() => c.start('new', 'profile'), /busy/);
    driver.release = async () => {};
    assert.equal((await c.stop()).state, 'Idle');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(c.snapshot().error, 'none'); // successful retry cleared its timer
  }
  {
    const acquisition = deferred();
    const c = new SessionCoordinator({ start() { return acquisition.promise; }, async release() {} }, 10, 10);
    c.start('bothDeadlines', 'profile');
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal((await c.stop()).error, 'stop_timeout');
    acquisition.resolve(); await tick();
    assert.equal(c.snapshot().state, 'Idle');
    assert.equal(c.snapshot().error, 'start_timeout'); // retain original cause after cleanup
    for (const timeout of [0, -1, 1.5, NaN, Infinity, 2147483648]) {
      assert.throws(() => new SessionCoordinator({}, 1000, timeout), /invalid_stop_timeout/);
    }
  }
  {
    // Refused admission or a cancelled request does not establish a failed switch.
    const f = fixture();
    const c = f.coordinator;
    c.start('original', 'p1');
    f.acquisition.resolve(); await tick();
    assert.equal(await c.applyChange('missing', 'p2'), 'rebuild');
    for (const code of ['busy', 'cancelled', 'stale_operation']) {
      f.driver.reload = async () => { throw new Error(code); };
      await assert.rejects(c.applyChange(code, 'p2'), { message: code });
      assert.equal(c.snapshot().state, 'Connected');
      assert.equal(f.driver.token.cancelled, false);
      assert.equal(f.driver.releases, 0);
    }
    f.cleanup.resolve();
    await c.stop();
  }
  {
    // Non-destructive ReloadError and pre-close error codes preserve Connected; destructive ReloadError stops.
    let releases = 0;
    let nextReloadError;
    const c = new SessionCoordinator({
      async start() {},
      async reload() { throw nextReloadError; },
      async release() { releases++; }
    });
    c.start('op-start', 'profile1');
    await tick();
    assert.equal(c.snapshot().state, 'Connected');

    nextReloadError = new ReloadError('allocation_failed', true);
    await assert.rejects(c.applyChange('op-r1', 'profile1'), err => err instanceof ReloadError && err.nonDestructive === true && err.code === 'allocation_failed');
    assert.equal(c.snapshot().state, 'Connected');
    assert.equal(c.snapshot().operationId, 'op-start');
    assert.equal(releases, 0);

    for (const code of ['invalid_config', 'allocation_failed', 'work_unavailable', 'invalid_argument']) {
      nextReloadError = Object.assign(new Error('native precheck'), { code });
      await assert.rejects(c.applyChange(`op-${code}`, 'profile1'), err => err.code === code);
      assert.equal(c.snapshot().state, 'Connected');
      assert.equal(releases, 0);
    }

    nextReloadError = new ReloadError('core_cleanup_failed', false);
    await assert.rejects(c.applyChange('op-fatal', 'profile1'), err => err instanceof ReloadError && err.nonDestructive === false);
    await tick();
    assert.equal(releases, 1);
    assert.equal(c.snapshot().state, 'Idle');
    assert.equal(c.snapshot().error, 'start_failed');
  }
  {
    // Reload operation idempotency and stale-op rejection (R20).
    let reloads = 0;
    let inFlight = null;
    const c = new SessionCoordinator({
      async start() {},
      async reload() {
        reloads++;
        if (inFlight) await inFlight.promise;
        return 'applied';
      },
      async release() {}
    });
    c.start('op-start', 'p1');
    await tick();
    assert.equal(await c.applyChange('op-r1', 'p2'), 'applied');
    assert.equal(c.snapshot().operationId, 'op-r1');
    assert.equal(reloads, 1);
    // Repeating current reload op is idempotent without invoking driver.reload again.
    assert.equal(await c.applyChange('op-r1', 'p2'), 'applied');
    assert.equal(c.snapshot().operationId, 'op-r1');
    assert.equal(reloads, 1);
    // Start op cannot be reused as a reload op.
    await assert.rejects(c.applyChange('op-start', 'p1'), /busy/);
    assert.equal(await c.applyChange('op-r2', 'p3'), 'applied');
    assert.equal(reloads, 2);
    // Previously applied reload op cannot be replayed (prevents rollback).
    await assert.rejects(c.applyChange('op-r1', 'p2'), /busy/);
    assert.equal(reloads, 2);
    // Overlapping reload is rejected with busy.
    inFlight = deferred();
    const pending = c.applyChange('op-r3', 'p4');
    await assert.rejects(c.applyChange('op-r3', 'p4'), /busy/);
    await assert.rejects(c.applyChange('op-r4', 'p5'), /busy/);
    inFlight.resolve();
    assert.equal(await pending, 'applied');
    assert.equal(c.snapshot().operationId, 'op-r3');
    await c.stop();
  }
  {
    // Synchronous throw vs async rejection during reload must behave identically (no sticky busy).
    for (const mode of ['sync', 'async']) {
      let calls = 0;
      const c = new SessionCoordinator({
        async start() {},
        reload() {
          calls++;
          if (calls === 1) {
            if (mode === 'sync') throw new Error('profile_invalid');
            return Promise.reject(new Error('profile_invalid'));
          }
          return Promise.resolve('applied');
        },
        async release() {}
      });
      c.start('op-start', 'p1');
      await tick();
      await assert.rejects(c.applyChange('op-r1', 'p1'), /profile_invalid/);
      assert.equal(c.snapshot().state, 'Connected');
      assert.equal(c.snapshot().operationId, 'op-start');
      assert.equal(await c.applyChange('op-r2', 'p3'), 'applied');
      assert.equal(calls, 2);
      await c.stop();
    }
    // Destructive synchronous reload throw must trigger stop/release and clear reloading.
    let releases = 0;
    const failing = new SessionCoordinator({
      async start() {},
      reload() { throw new Error('core_reload_failed'); },
      async release() { releases++; }
    });
    failing.start('op-start', 'p1');
    await tick();
    await assert.rejects(failing.applyChange('op-r1', 'p2'), /core_reload_failed/);
    await tick();
    assert.equal(releases, 1);
    assert.equal(failing.snapshot().state, 'Idle');
    assert.equal(failing.snapshot().error, 'start_failed');
  }
  for (const outcome of ['applied', 'rebuild', 'failed']) {
    // Concurrent stop() during an in-flight async reload must wait for reload to settle before release().
    const pendingReload = deferred();
    let released = false;
    const c = new SessionCoordinator({
      async start() {},
      reload() { return pendingReload.promise; },
      async release() { released = true; }
    });
    c.start('op-start', 'p1');
    await tick();
    const reloadPromise = c.applyChange('op-r1', 'p2');
    const stopPromise = c.stop();
    await tick();
    assert.equal(released, false);
    if (outcome === 'failed') {
      pendingReload.reject(new ReloadError('invalid_config', true));
      await assert.rejects(reloadPromise, /invalid_config/);
    } else {
      pendingReload.resolve(outcome);
      await assert.rejects(reloadPromise, /cancelled/);
    }
    const ended = await stopPromise;
    assert.equal(released, true);
    assert.equal(ended.state, 'Idle');
    assert.equal(ended.error, 'none');
    assert.equal(c.profileRef(), 'p1');
    c.start('next', 'p3');
    await tick();
    assert.equal(c.snapshot().state, 'Connected');
    assert.equal(c.profileRef(), 'p3');
    await c.stop();
  }
  console.log('PASS: session admission, cancellation, late completion, cleanup failure/retry, input validation');
}
// Keep Node alive until all assertions settle; a hung lifecycle must fail, not exit with 0.
const watchdog = setTimeout(() => {
  console.error('FAIL: lifecycle test did not settle within 5 seconds');
  process.exit(1);
}, 5000);
main().then(() => clearTimeout(watchdog), error => {
  clearTimeout(watchdog); require('../mutation_failure.cjs')(error);
});
