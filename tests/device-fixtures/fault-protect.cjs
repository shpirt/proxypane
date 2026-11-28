// Host rehearsal only: the fake core owns every synthetic dial and can correlate it.
// Real HarmonyTunnel.protect(fd) cannot infer this marker from the descriptor number.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const compiled = path.resolve(process.argv[2]);
const { SessionCoordinator } = require(path.join(compiled, 'apps/harmony/vpn/SessionCoordinator.js'));
const { ResourceSessionDriver } = require(path.join(compiled, 'apps/harmony/vpn/ResourceSessionDriver.js'));
function latch() {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  return { wait, release };
}
async function rehearse() {
  const entered = latch(), stopping = latch(), resume = latch();
  const events = [], observedSends = [], pending = new Map();
  let armed = false, protector, nextFd = 100;
  const marked = Symbol('one synthetic request');
  const driver = new ResourceSessionDriver({ async prepare() {
    return {
      tunnel: {
        async open() { return 7; },
        async protect(fd) {
          const dial = pending.get(fd);
          assert.ok(dial, 'fake tunnel must be able to correlate this request');
          if (armed && dial === marked) {
            armed = false;
            events.push('pending'); entered.release(); await resume.wait;
            events.push('platform_result');
          }
        },
        async close() { events.push('tunnel_closed'); }
      },
      core: {
        async start(_fd, _token, cb) { protector = cb; },
        async stop() { events.push('core_stop'); stopping.release(); },
        async drainCallbacks() { events.push('drained'); }
      }
    };
  }});
  const coordinator = new SessionCoordinator(driver);
  async function dial(callback, tag) {
    const fd = nextFd++;
    pending.set(fd, tag);
    try { await callback.protect(fd); observedSends.push(tag); }
    finally { pending.delete(fd); }
  }
  async function connect(op) {
    coordinator.start(op, 'fixture'); await new Promise(resolve => setImmediate(resolve));
    assert.equal(coordinator.snapshot().state, 'Connected');
  }
  await connect('initial');
  const old = protector;
  armed = true;
  await dial(old, 'positive-before'); // unrelated traffic must not consume the barrier
  assert.equal(armed, true);
  const late = assert.rejects(dial(old, marked), /protection_closed/);
  await entered.wait;
  const stopped = coordinator.stop();
  await stopping.wait; // actual driver called core.stop after closing its admission gate
  assert.equal(coordinator.snapshot().state, 'Stopping');
  await assert.rejects(dial(old, 'after-stop'), /protection_closed/);
  assert.deepEqual(events, ['pending', 'core_stop']);
  resume.release(); await late;
  assert.equal((await stopped).state, 'Idle');
  assert.deepEqual(events, ['pending', 'core_stop', 'platform_result', 'drained', 'tunnel_closed']);
  await connect('fresh');
  await assert.rejects(dial(old, 'stale'), /protection_closed/);
  await dial(protector, 'positive-after');
  assert.deepEqual(observedSends, ['positive-before', 'positive-after']);
  assert.equal((await coordinator.stop()).state, 'Idle');
  assert.equal(pending.size, 0);
}
const watchdog = setTimeout(() => { console.error('FAIL: overlap not observed'); process.exit(124); }, 5000);
rehearse().then(() => { clearTimeout(watchdog); console.log('PASS: correlated host overlap; device NOT RUN'); },
  error => { clearTimeout(watchdog); console.error(error); process.exitCode = 1; });
