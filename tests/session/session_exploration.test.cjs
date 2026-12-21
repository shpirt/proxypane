// Replay every complete model path against the UI entry points.
const assert = require('node:assert/strict');
const { paths, prefixes, initial, successors } = require('./exploration_model.cjs');
const { drive } = require('./trace_driver.cjs');
global.Observed = type => type;
const { SessionPresentation } = require('./resolve.cjs').load('SessionPresentation.js');
delete global.Observed;

function power(s) {
  const view = new SessionPresentation();
  view.update(s.snapshot(), s);
  view.canStart = s.showStartEnabled(true, true);
  return view.powerAction(true);
}

function scenario(covered) {
  return ({ h, s, client, states, events, notifications, attempts, wait, finish, pending }) => {
    const prefix = [];
    let model = initial;
    let online = false;
    let stops = 0;
    // At most one outstanding call per port. Count every invocation, including
    // duplicates that the coordinator might catch as a rejected Promise.
    const stop = client.stop;
    client.stop = async (...args) => {
      stops++;
      await wait('stop');
      return stop(...args);
    };
    return event => {
      prefix.push(event);
      const previous = model.phase;
      model = successors(model, 2).get(event);
      const action = event.slice(0, -1);
      const offset = h.calls.length, before = stops;
      const wasOnline = online;
      states.length = events.length = notifications.length = 0;
      switch (action) {
        case 'connect':
          assert.equal(power(s), 'start');
          s.runConnect();
          assert.ok(s.snapshot().connectBusy);
          break;
        case 'stop':
          assert.equal(power(s), 'stop');
          s.runDisconnect();
          assert.ok(s.snapshot().stopBusy);
          assert.ok(events.includes(online ? 'stop' : 'cancel'));
          break;
        case 'launched':
        case 'rejected':
          finish('launch', action === 'rejected' ? new Error('launch failed') : undefined);
          online = model.phase === 'online';
          break;
        case 'stopped':
        case 'cleaned':
          finish('stop');
          online = false;
          break;
        default: assert.fail('unknown event ' + event);
      }
      return () => {
        const phase = model.phase;
        const issuingStop = action === 'stop' && previous !== 'waiting';
        const issuingCleanup = phase === 'cleanup';
        assert.equal(stops - before, Number(issuingStop || issuingCleanup), 'new stop requests');
        assert.equal(attempts.length, model.attempt);
        assert.equal(new Set(attempts).size, attempts.length, 'reused attempt');
        const calls = h.calls.slice(offset);
        for (const [method, owner] of calls) {
          if (method === 'startVpnExtension') assert.equal(owner, attempts.at(-1), 'launch owner');
        }
        const commands = calls.map(([method]) => method)
          .filter(name => ['attach', 'startVpnExtension', 'connectWithRetry', 'subscribe', 'start'].includes(name));
        const expected = phase === 'launching' ? ['attach', 'startVpnExtension'] :
          phase === 'online' ? ['connectWithRetry', 'subscribe', 'start'] : [];
        assert.deepEqual(commands, expected, 'channel activity');

        const launch = ['launching', 'cancelling', 'awaitingLaunch'].includes(phase);
        const stopping = ['cancelling', 'cleanupOwed', 'stopping', 'joining'].includes(phase);
        const cleaning = ['cleanup', 'waiting', 'joining'].includes(phase);
        const ports = new Set();
        if (launch) ports.add('launch');
        if (stopping || cleaning) ports.add('stop');
        assert.deepEqual(new Set(pending.keys()), ports);
        const view = s.snapshot();
        assert.equal(view.connectBusy, launch || ['waiting', 'joining'].includes(phase), 'connect busy');
        assert.equal(view.stopBusy, stopping, 'stop busy');
        assert.equal(s.isSessionConnected(), online);
        const canStop = launch || phase === 'waiting' || online;
        assert.equal(power(s), stopping ? 'disabled' : (canStop ? 'stop' : 'start'));
        if (phase === 'online') {
          assert.ok(events.includes('connected'));
          assert.ok(states.some(state => state.snapshotView?.session.state === 'Connected'));
          assert.ok(notifications.includes('connected'));
        }
        if (!wasOnline && !online) {
          assert.ok(states.every(state => state.connectionStatus !== 'connected' &&
            state.snapshotView?.session.state !== 'Connected'), 'transient connection');
          assert.ok(!notifications.includes('connected'), 'unexpected notification');
          assert.ok(!events.includes('connected'), 'unexpected connected event');
        }
        covered.add(prefix.join(','));
      };
    };
  };
}

async function main() {
  const trace = process.argv[4];
  const selected = trace ? paths.filter(path => path.join(',') === trace) : paths;
  if (!selected.length) throw Error('Unknown session trace: ' + trace);
  const covered = new Set();
  for (const path of selected) {
    await drive(path, scenario(covered), wait => ({ startVpnExtension: () => wait('launch') }));
  }
  if (!trace) assert.deepEqual(covered, prefixes);
  console.log('PASS: coordinator replay', selected.length, 'paths,', covered.size, 'prefixes,',
    selected.reduce((n, path) => n + path.length, 0), 'steps');
}

process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch(require('../mutation_failure.cjs'));
