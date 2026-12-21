const assert = require('node:assert/strict');
const { makeSnapshot } = require('./ui_harness.cjs');
const { drive } = require('./trace_driver.cjs');

function lifecyclePaths() {
  const paths = [];
  for (const reply of ['grant', 'deny']) {
    paths.push(['authorization', reply, 'launch']);
    paths.push(['retry', 'cancel', 'launch', 'retryLaunch', reply, 'complete']);
    for (const order of [['cancel', reply], [reply, 'cancel']]) {
      paths.push(['authorization', ...order, 'launch']);
    }
  }
  for (const entry of ['attach', 'foreground', 'admission']) {
    for (const reply of ['success', 'reject']) {
      paths.push([entry, reply]);
      for (const interruption of ['stop', 'dispose']) paths.push([entry, interruption, reply]);
    }
  }
  for (const join of [[], ['join']]) {
    for (const result of ['ended', 'failed']) {
      paths.push(['disconnect', ...join, result, 'terminalAck']);
      paths.push(['disconnect', ...join, 'pendingAck', result]);
    }
  }
  paths.push(['restartBlocked', 'pendingAck', 'ended'], ['restartBlocked', 'failed', 'terminalAck']);
  assert.equal(paths.length, 36);
  return paths;
}

// Permission and extension launch completion are different signals. Only
// grant without cancellation can progress to the control channel.
function authorization({ s, count, states, events, finish, pending }) {
  let cancelled = false, denied = false, launched = false;
  return step => {
    if (step === 'authorization') s.runConnect();
    else if (step === 'cancel') {
      cancelled = true;
      s.runDisconnect();
    } else if (step === 'launch') {
      launched = true;
      finish('launch');
    } else {
      denied = step === 'deny';
      s.handleAuthResult(1, !denied);
    }
    return () => {
      assert.equal(pending.has('launch'), !launched);
      const accepted = launched && !cancelled && !denied;
      assert.equal(count('startVpnExtension'), 1);
      assert.equal(count('connectWithRetry'), Number(accepted));
      assert.equal(count('start'), Number(accepted));
      assert.equal(s.isSessionConnected(), accepted);
      assert.equal(events.includes('connected'), accepted);
      assert.equal(states.some(v => v.runningProfileRef !== ''), accepted, 'published running profile');
      if (launched) assert.equal(s.snapshot().connectBusy, false);
      if (denied && !cancelled) assert.equal(s.snapshot().homeErrorKind, 'auth_denied');
    };
  };
}

// Old authorization is delivered while a different launch owns the UI.
function retry({ s, finish, count, pending, events }) {
  let stops;
  return step => {
    if (step === 'retry' || step === 'retryLaunch') s.runConnect();
    else if (step === 'cancel') s.runDisconnect();
    else if (step === 'launch' || step === 'complete') finish('launch');
    else s.handleAuthResult(1, step === 'grant');
    return () => {
      if (step === 'launch') {
        stops = count('stop');
        assert.equal(stops, 2, 'cancel and late cleanup');
      }
      if (step === 'retryLaunch') assert.ok(pending.has('launch'));
      if (stops !== undefined) assert.equal(count('stop'), stops, 'old auth stopped retry');
      assert.equal(events.includes('denied') || events.includes('granted'), false);
      assert.equal(s.isSessionConnected(), step === 'complete');
    };
  };
}

// Delay the caller's continuation only. Do not manufacture an observer
// notification from a retired transport after a new owner takes over.
function resume({ s, client, states, notifications, events, wait, finish, count, pending }) {
  let entry, interrupted, frozen;
  client.attach = () => wait('attach');
  client.start = op => wait('admission').then(() => makeSnapshot('session', 'Connected', op));
  const published = () => [states.length, notifications.length, events.length, count('reconcileStartup')];
  return step => {
    if (!entry) {
      entry = step;
      if (entry === 'admission') {
        // Keep initial endpoint discovery separate from the delayed start reply.
        client.attach = async () => undefined;
        s.runConnect();
      } else if (entry === 'attach') s.runAttach();
      else {
        s.observeSnapshot(makeSnapshot('session', 'Connected', 'existing'));
        s.syncOnForeground();
      }
    } else if (step === 'stop' || step === 'dispose') {
      interrupted = step;
      if (step === 'stop') s.runDisconnect();
      else {
        s.dispose();
        frozen = published();
      }
    } else {
      finish(entry === 'admission' ? entry : 'attach', step === 'reject' ?
        new Error('unavailable') : makeSnapshot('session', 'Connected', 'existing'));
    }
    return () => {
      assert.equal(pending.size, Number(step === entry || step === 'stop' || step === 'dispose'));
      const accepted = !interrupted && step === 'success';
      assert.equal(count('subscribe'), Number(entry === 'admission' || accepted), 'subscription ownership');
      if (frozen) assert.deepEqual(published(), frozen, 'publication after dispose');
      if (entry === 'admission') {
        assert.equal(states.some(v => v.runningProfileRef !== ''), accepted, 'published running profile');
        assert.equal(events.includes('connected'), accepted);
      }
      if (interrupted === 'stop') assert.equal(s.snapshot().connectionStatus, 'service_ended');
      if (step === 'success' || step === 'reject') assert.equal(s.snapshot().connectBusy, false);
    };
  };
}

// Terminal stop replies notify observers before returning. Non-terminal
// replies leave stop verification to a later service-ended callback.
async function disconnect({ s, client, events, wait, finish, count }) {
  assert.equal(await s.connectVpn(), true);
  events.length = 0;
  const replies = [];
  let calls = 0, last, outcome, joined = false, manual = false;
  client.stop = () => { calls++; return wait('stop'); };
  const stop = () => s.disconnectVpn().then(ok => replies.push(ok));
  return step => {
    if (step === 'restartBlocked') {
      client.reload = undefined;
      s.runReconnect();
    } else if (step === 'disconnect') {
      manual = true;
      stop();
    } else if (step === 'join') {
      joined = true;
      stop();
    } else if (step === 'pendingAck') {
      outcome = false;
      client.connected = false;
      client.connectionStatus = 'syncing';
      s.observeStatus('syncing');
      finish('stop', { ended: false, snapshot: makeSnapshot('session', 'Stopping', 'op-1') });
    } else if (step === 'terminalAck') {
      outcome = last.session.error === 'none';
      finish('stop', { ended: true, snapshot: last });
    } else {
      last = makeSnapshot('ending', step === 'ended' ? 'Idle' : 'Failed', 'op-1',
        step === 'ended' ? 'none' : 'cleanup_failed');
      client.connected = false;
      client.connectionStatus = 'service_ended';
      s.observeServiceEnded(false, last);
    }
    return () => {
      assert.equal(calls, 1, 'only one stop RPC');
      assert.equal(count('startVpnExtension'), 1, 'unexpected automatic restart');
      if (outcome !== undefined) assert.equal(s.snapshot().connectBusy, false);
      if (manual) assert.deepEqual(replies, outcome === undefined ? [] : Array(joined ? 2 : 1).fill(outcome));
      const terminal = step === 'terminalAck' ? (outcome ? 'stopped' : 'cleanup_failed') : 'unconfirmed';
      assert.deepEqual(events, outcome === undefined ? ['stop'] : ['stop', terminal]);
      if (last) {
        assert.equal(s.snapshot().runningProfileRef, '');
        assert.equal(s.snapshot().serviceEndedAbnormal, false);
        assert.equal(s.snapshot().snapshotView?.session.error, last.session.error === 'none' ? undefined : 'cleanup_failed');
      }
    };
  };
}

function lifecycle(path) {
  if (path[0] === 'authorization' || path[0] === 'retry') {
    return drive(path, path[0] === 'retry' ? retry : authorization, wait => ({ startVpnExtension: () => wait('launch') }));
  }
  return drive(path, ['disconnect', 'restartBlocked'].includes(path[0]) ? disconnect : resume);
}
module.exports = { lifecyclePaths, lifecycle };
