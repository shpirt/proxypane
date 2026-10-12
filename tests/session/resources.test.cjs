const assert = require('node:assert/strict');
const path = require('node:path');
const { SessionCoordinator } = require(process.argv[2]);
const { ResourceSessionDriver } = require(path.join(path.dirname(process.argv[2]), 'ResourceSessionDriver.js'));
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
function fixture() {
  const events = [];
  let protector;
  const resources = {
    tunnel: {
      async open() { events.push('open'); return 23; },
      async protect(fd) { events.push(`protect:${fd}`); },
      async close() { events.push('close'); }
    },
    core: {
      async start(fd, token, callback) { events.push(`start:${fd}`); protector = callback; },
      async stop() { events.push('stop'); },
      async drainCallbacks() { events.push('drain'); }
    }
  };
  const driver = new ResourceSessionDriver({ async prepare() { events.push('prepare'); return resources; } });
  return { resources, events, driver, coordinator: new SessionCoordinator(driver), protector: () => protector };
}
async function main() {
  {
    const f = fixture(); f.coordinator.start('one', 'profile'); await tick();
    assert.equal(f.coordinator.snapshot().state, 'Connected');
    const old = f.protector(); await old.protect(25);
    for (const fd of [-1, 1.2, NaN, Infinity, 2147483648]) await assert.rejects(old.protect(fd), /invalid_protect_fd/);
    await f.coordinator.stop();
    assert.deepEqual(f.events, ['prepare', 'open', 'start:23', 'protect:25', 'stop', 'drain', 'close']);
    f.coordinator.start('two', 'profile'); await tick();
    await assert.rejects(old.protect(26), /protection_closed/);
    assert(!f.events.includes('protect:26')); await f.coordinator.stop();
  }
  {
    const f = fixture(), open = deferred();
    f.resources.tunnel.open = () => { f.events.push('open'); return open.promise; };
    f.coordinator.start('op', 'profile'); await tick(); const stopped = f.coordinator.stop();
    assert.deepEqual(f.events, ['prepare', 'open']);
    open.resolve(23); await stopped;
    assert.deepEqual(f.events, ['prepare', 'open', 'stop', 'drain', 'close']);
  }
  {
    const f = fixture(), protect = deferred();
    f.resources.tunnel.protect = () => { f.events.push('protect'); return protect.promise; };
    f.coordinator.start('op', 'profile'); await tick();
    const pending = assert.rejects(f.protector().protect(40), /protection_closed/);
    const stopped = f.coordinator.stop();
    await assert.rejects(f.protector().protect(41), /protection_closed/);
    await tick(); assert.deepEqual(f.events, ['prepare', 'open', 'start:23', 'protect', 'stop']);
    assert.equal(f.coordinator.snapshot().state, 'Stopping');
    protect.resolve(); await pending; await stopped;
    assert.deepEqual(f.events.slice(-2), ['drain', 'close']);
  }
  for (const failure of ['open', 'start']) {
    const f = fixture();
    if (failure === 'open') f.resources.tunnel.open = async () => { throw new Error('open failed'); };
    else f.resources.core.start = async () => { throw new Error('partial core failed'); };
    f.coordinator.start('op', 'profile'); await tick();
    assert.equal(f.coordinator.snapshot().state, 'Idle');
    assert.equal(f.coordinator.snapshot().error, 'start_failed');
    assert.deepEqual(f.events.slice(-3), ['stop', 'drain', 'close']);
  }
  for (const fd of [-1, NaN, 1.1, 2147483648]) {
    const f = fixture(); f.resources.tunnel.open = async () => fd;
    f.coordinator.start('op', 'profile'); await tick();
    assert.equal(f.coordinator.snapshot().error, 'start_failed');
    assert(!f.events.some(value => value.startsWith('start:')));
    assert.equal(f.events.at(-1), 'close');
  }
  for (const failure of ['stop', 'drain', 'close']) {
    const f = fixture(); f.coordinator.start('op', 'profile'); await tick();
    const owner = failure === 'close' ? f.resources.tunnel : f.resources.core;
    const method = failure === 'drain' ? 'drainCallbacks' : failure;
    const original = owner[method];
    owner[method] = async () => { f.events.push('failed:' + failure); throw new Error('failure'); };
    assert.equal((await f.coordinator.stop()).state, 'Failed');
    assert.throws(() => f.coordinator.start('next', 'profile'), /busy/);
    const before = f.events.slice();
    assert(!before.includes('close')); // no later phase runs after a failed release
    owner[method] = original;
    assert.equal((await f.coordinator.stop()).state, 'Idle');
    assert.equal(f.events.filter(x => x === 'stop').length, 1);
    assert.equal(f.events.filter(x => x === 'drain').length, 1);
    assert.equal(f.events.filter(x => x === 'close').length, 1);
  }
  {
    const f = fixture(); f.resources.tunnel.protect = async () => { throw new Error('platform rejected'); };
    f.coordinator.start('op', 'profile'); await tick();
    await assert.rejects(f.protector().protect(24), /platform rejected/);
    assert.equal((await f.coordinator.stop()).state, 'Idle');
  }
  {
    const prepared = deferred(), f = fixture();
    const driver = new ResourceSessionDriver({ prepare: () => prepared.promise });
    const c = new SessionCoordinator(driver); c.start('op', 'profile'); await tick();
    await assert.rejects(driver.release(), /acquisition_pending/);
    const stopped = c.stop(); prepared.resolve(f.resources); await stopped;
    assert.deepEqual(f.events, ['stop', 'drain', 'close']);
  }
  {
    const driver = new ResourceSessionDriver({ async prepare() { throw new Error('invalid profile'); } });
    const c = new SessionCoordinator(driver); c.start('op', 'profile'); await tick();
    assert.equal(c.snapshot().state, 'Idle'); assert.equal(c.snapshot().error, 'start_failed');
  }
  console.log('PASS: resource acquisition, protection admission/drain, stale callbacks, ordered cleanup/retry');
}
const watchdog = setTimeout(() => { console.error('FAIL: resource tests did not settle'); process.exit(1); }, 5000);
main().then(() => clearTimeout(watchdog), error => {
  clearTimeout(watchdog); console.error(error); process.exitCode = 1;
});
