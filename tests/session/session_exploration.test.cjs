// Replay every complete model path against the UI entry points.
const assert = require('node:assert/strict');
const { paths, prefixes, initial, successors } = require('./exploration_model.cjs');
const { drive } = require('./trace_driver.cjs');
global.Observed = type => type;
const { SessionPresentation } = require('./resolve.cjs').load('SessionPresentation.js');
delete global.Observed;

const { ControlSessionClient, CONTROL_PROTOCOL, encodeFrame } = require('@proxypane/contract');

// A cancelled launch can bring up a waiting endpoint after the first stop
// already found it absent. Hold the reply to stop, not the call to stop.
function offlineClient(s, wait, available) {
  return new ControlSessionClient(() => ({
    onData(handler) { this.receive = handler; },
    onClose() {},
    async close() {},
    async connect() {
      if (!available()) {
        await wait('stop');
        throw new Error('connect ECONNREFUSED');
      }
    },
    async send(data) {
      const req = JSON.parse(data);
      const hello = req.m === 'hello';
      if (!hello) {
        assert.equal(req.m, 'stop');
        await wait('stop');
      }
      const snapshot = {
        phase: hello ? 'waiting' : 'ending', reason: '',
        session: { state: 'Idle', operationId: '', error: 'none' }
      };
      this.receive(new TextEncoder().encode(encodeFrame({
        v: CONTROL_PROTOCOL, id: req.id, ok: true, snapshot,
        epoch: '11111111-2222-4333-8444-555555555555', rev: req.rev
      })));
    }
  }), {
    onStatus: (...args) => s.observeStatus(...args),
    onSnapshot: snapshot => s.observeSnapshot(snapshot),
    onServiceEnded: (...args) => s.observeServiceEnded(...args)
  });
}

async function replay(path, covered) {
  let control, available = false;
  // Mirror Index.syncSessionState at publication time, never on demand.
  const page = new SessionPresentation();
  const syncingActions = [];
  function publish(state, s) {
    page.update(state, s);
    page.canStart = s.showStartEnabled(true, true);
    if (state.connectionStatus === 'syncing') syncingActions.push(page.powerAction(true));
  }

  function scenario({ h, s, client, states, events, notifications, attempts, wait, finish, pending }) {
    control = offlineClient(s, wait, () => available);
    client.isConnected = () => client.connected || control.connected;
    client.getConnectionStatus = () => client.connected ? client.connectionStatus : control.connectionStatus;
    client.getCurrentEpoch = () => control.connected ? control.currentEpoch : client.epoch;
    const prefix = [];
    let model = initial;
    let online = false;
    let stops = 0;
    // At most one outstanding call per port. Count every invocation, including
    // duplicates that the coordinator might catch as a rejected Promise.
    const stop = client.stop;
    client.stop = async (...args) => {
      stops++;
      if (!client.connected) return control.stop(...args);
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
      states.length = events.length = notifications.length = syncingActions.length = 0;
      switch (action) {
        case 'connect':
          assert.equal(page.powerAction(true), 'start');
          s.runConnect();
          assert.ok(s.snapshot().connectBusy);
          break;
        case 'stop':
          assert.equal(page.powerAction(true), 'stop');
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
        assert.equal(page.connectBusy, view.connectBusy, 'published connect busy');
        assert.equal(page.stopBusy, view.stopBusy, 'published stop busy');
        assert.equal(page.online(), online, 'published VPN state');
        if (issuingCleanup) {
          assert.ok(syncingActions.includes('stop'), 'no stop action during cleanup reconnect');
          assert.ok(!syncingActions.includes('start'), 'start during cleanup reconnect');
        }
        assert.equal(control.connected, cleaning, 'cleanup transport');
        if (cleaning) {
          assert.equal(page.connectionStatus, 'connected');
          assert.equal(page.snapshotView?.phase, 'waiting');
          assert.equal(page.snapshotView.session.state, 'Idle');
        }
        const canStop = launch || phase === 'waiting' || online;
        assert.equal(page.powerAction(true), stopping ? 'disabled' : (canStop ? 'stop' : 'start'));
        if (phase === 'online') {
          assert.ok(events.includes('connected'));
          assert.ok(states.some(state => state.snapshotView?.session.state === 'Connected'));
          assert.ok(notifications.includes(true));
        }
        if (!wasOnline && !online) {
          assert.ok(states.every(state => state.snapshotView?.session.state !== 'Connected'), 'transient connection');
          assert.ok(!notifications.includes(true), 'unexpected notification');
          assert.ok(!events.includes('connected'), 'unexpected connected event');
        }
        covered.add(prefix.join(','));
      };
    };
  }

  try {
    await drive(path, scenario, wait => ({
      revision: 'pp-control-2/1/1',
      async startVpnExtension() {
        available = false;
        await wait('launch');
        available = true;
      }
    }), publish);
  } finally {
    await control?.close();
  }
}

async function main() {
  const trace = process.argv[4];
  const selected = trace ? paths.filter(path => path.join(',') === trace) : paths;
  if (!selected.length) throw Error('Unknown session trace: ' + trace);
  const covered = new Set();
  for (const path of selected) {
    await replay(path, covered);
  }
  if (!trace) assert.deepEqual(covered, prefixes);
  console.log('PASS: coordinator replay', selected.length, 'paths,', covered.size, 'prefixes,',
    selected.reduce((n, path) => n + path.length, 0), 'steps');
}

process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch(require('../mutation_failure.cjs'));
