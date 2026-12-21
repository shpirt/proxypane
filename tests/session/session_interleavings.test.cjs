// Enumerate external completions, not individual Promise microtasks.
const assert = require('node:assert/strict');
const { setImmediate: drain } = require('node:timers/promises');
const { setupHarness, makeRouting } = require('./ui_harness.cjs');
global.Observed = type => type;
const { SessionPresentation } = require('./resolve.cjs').load('SessionPresentation.js');
delete global.Observed;

// Insert one competing stop before each completion of a normal reconnect.
// Joining the first stop creates no new RPC. Otherwise both pending ports
// must return, in either order. Cancellation cuts off the remaining suffix.
function reconnectTraces() {
  const chain = ['stopAck', 'settle', 'launched'];
  const paths = [['reconnect', ...chain]];
  for (const [index, pending] of chain.entries()) {
    const prefix = ['reconnect', ...chain.slice(0, index), 'stopAgain'];
    if (index === 0) paths.push([...prefix, pending]);
    else paths.push([...prefix, pending, 'secondAck'], [...prefix, 'secondAck', pending]);
  }
  return paths.sort((a, b) => a.length - b.length);
}

async function reconnect(path) {
  const gates = new Map();
  const stops = [];
  const publications = [];
  const notifications = [];
  let recording = false;
  function wait(name) {
    assert.ok(!gates.has(name), 'duplicate wait: ' + name);
    const gate = Promise.withResolvers();
    gates.set(name, gate);
    return gate.promise;
  }
  const h = setupHarness({
    authoritativeStart: true,
    startVpnExtension: () => recording ? wait('launched') : Promise.resolve(),
    delay: () => wait('settle'),
    onStateChange: state => publications.push(state.connectionStatus),
    onNotificationSync: () => notifications.push(h.session.snapshot().connectionStatus)
  });
  const s = h.session;
  h.client.reload = undefined; // Exercise the stop/settle/start branch.
  const stop = h.client.stop;
  h.client.stop = async (...args) => {
    const name = ['stopAck', 'secondAck', 'cleanup'][stops.length];
    stops.push(name);
    // A late successful launch needs a separate serialized cleanup.
    if (name !== 'cleanup') await wait(name);
    return stop(...args);
  };
  let step = 'setup';
  try {
    s.setSelectedProfile('prof-a', makeRouting());
    assert.equal(await s.connectVpn(), true);
    await drain();
    assert.ok(s.isSessionConnected());
    recording = true;
    const offset = h.calls.length;
    const commands = () => h.calls.slice(offset).map(([name]) => name)
      .filter(name => ['startVpnExtension', 'connectWithRetry', 'subscribe', 'start'].includes(name));
    const pending = new Set();
    let ended = false, cancelled = false, launched = false, requested = false;
    let second = false;
    publications.length = notifications.length = 0;
    for (step of path) {
      if (step === 'reconnect') {
        pending.add('stopAck');
        s.runReconnect();
        assert.deepEqual(stops, ['stopAck']);
      } else if (step === 'stopAgain') {
        const view = new SessionPresentation();
        view.update(s.snapshot(), s);
        view.canStart = s.showStartEnabled(true, true);
        // During settle the command is internal only; the button is disabled.
        assert.equal(view.powerAction(true), ended && !requested ? 'disabled' : 'stop');
        cancelled = true;
        second = ended;
        if (second) pending.add('secondAck');
        s.runDisconnect();
        assert.equal(stops.length, second ? 2 : 1, 'join an outstanding stop');
      } else {
        const gate = gates.get(step);
        assert.ok(gate, 'completion without a pending request: ' + step);
        gates.delete(step);
        pending.delete(step);
        if (step === 'stopAck') {
          ended = true;
          if (!cancelled) pending.add('settle');
        }
        if (step === 'settle' && !cancelled) {
          requested = true;
          pending.add('launched');
        }
        if (step === 'launched') launched = true;
        gate.resolve();
      }
      await drain();
      const connected = launched && !cancelled;
      const expected = requested ? ['startVpnExtension'] : [];
      if (connected) expected.push('connectWithRetry', 'subscribe', 'start');
      assert.deepEqual(commands(), expected, 'unexpected restart or channel activity');
      assert.equal(s.isSessionConnected(), !ended || connected);
      assert.deepEqual(new Set(gates.keys()), pending, 'pending requests');
      const cleanup = cancelled && launched && !pending.has('secondAck');
      assert.equal(stops.length, 1 + Number(second) + Number(cleanup), 'serialized stop count');
      if (ended && !connected) {
        assert.ok(!publications.includes('connected'), 'stale connected publication');
        assert.ok(!notifications.includes('connected'), 'stale connected notification');
      }
      publications.length = notifications.length = 0;
    }
    assert.deepEqual([...gates.keys()], [], 'unresolved port');
    assert.equal(s.snapshot().connectBusy, false);
    assert.equal(s.snapshot().stopBusy, false);
    assert.deepEqual(h.persistedPolicies, []);
  } catch (error) {
    console.error('Replay --only session_interleavings.test.cjs --trace ' + path.join(',') + ' at ' + step);
    throw error;
  } finally {
    s.dispose();
    h.nodesCtrl.dispose();
    for (const gate of gates.values()) gate.resolve();
    await drain();
  }
}

async function main() {
  const { lifecyclePaths, lifecycle } = require('./lifecycle_traces.cjs');
  const { policyPaths, policy } = require('./policy_traces.cjs');
  const reconnectCases = reconnectTraces();
  assert.equal(reconnectCases.length, 6);
  const cases = [
    ...reconnectCases.map(path => ({ path, run: reconnect })),
    ...lifecyclePaths().map(path => ({ path, run: lifecycle })),
    ...policyPaths().map(path => ({ path, run: policy }))
  ].sort((a, b) => a.path.length - b.path.length);
  assert.equal(new Set(cases.map(c => c.path.join(','))).size, cases.length);
  const trace = process.argv[4];
  const selected = trace ? cases.filter(c => c.path.join(',') === trace) : cases;
  if (!selected.length) throw Error('Unknown session trace: ' + trace);
  for (const { path, run } of selected) await run(path);
  console.log('PASS: session interleavings', selected.length, 'traces,',
    selected.reduce((n, c) => n + c.path.length, 0), 'steps');
}

process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch(require('../mutation_failure.cjs'));
