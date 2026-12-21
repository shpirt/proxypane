// One fresh real coordinator per schedule. External completions are explicit;
// one event-loop turn lets its Promise continuations run without sleeping.
const assert = require('node:assert/strict');
const { setImmediate: drain } = require('node:timers/promises');
const { setupHarness, makeRouting } = require('./ui_harness.cjs');

async function drive(path, scenario, overrides = () => ({}), onPublish) {
  const states = [], events = [], notifications = [], attempts = [];
  const h = setupHarness({
    authoritativeStart: true,
    onStateChange: state => {
      states.push(state);
      onPublish?.(state, h.session);
    },
    onProcessEvent: (attempt, kind) => {
      events.push(kind);
      if (kind === 'requested') attempts.push(attempt);
    },
    onNotificationSync: () => notifications.push(h.session.isSessionConnected()),
    ...overrides(wait)
  });
  const s = h.session;
  const pending = new Map();
  function wait(name) {
    assert.ok(!pending.has(name), 'duplicate request: ' + name);
    const gate = Promise.withResolvers();
    pending.set(name, gate);
    return gate.promise;
  }
  function finish(name, value) {
    const gate = pending.get(name);
    assert.ok(gate, 'no request: ' + name);
    pending.delete(name);
    if (value instanceof Error) gate.reject(value);
    else gate.resolve(value);
  }
  let step = 'setup';
  const count = name => h.calls.filter(([method]) => method === name).length;
  try {
    s.setSelectedProfile('prof-a', makeRouting());
    const check = await scenario({ h, s, client: h.client, states, events, notifications, attempts, wait, finish, count, pending });
    for (step of path) {
      const inspect = check(step);
      await drain();
      inspect();
    }
    assert.deepEqual([...pending.keys()], [], 'unresolved ports');
    const view = s.snapshot();
    assert.deepEqual([view.connectBusy, view.stopBusy, view.switchingPolicy, view.policyRestarting],
      [false, false, false, false], 'unfinished operation');
  } catch (error) {
    const script = require('node:path').basename(process.argv[1]);
    console.error('Replay --only ' + script + ' --trace ' + path.join(',') + ' at ' + step);
    throw error;
  } finally {
    s.dispose();
    h.nodesCtrl.dispose();
    for (const gate of pending.values()) gate.resolve();
    await drain();
  }
}

module.exports = { drive };
