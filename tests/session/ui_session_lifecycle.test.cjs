// Exercise the public coordinator with controlled completions, without a device or wall-clock sleeps.
const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { setImmediate: drain } = require('node:timers/promises');
const { setupHarness, makeRouting, makeSnapshot } = require('./ui_harness.cjs');
const { CONTROL_PROTOCOL, ControlSessionClient, encodeFrame, tr } = require('@proxypane/contract');

function observe(options = {}) {
  const states = [], events = [], notifications = [];
  const h = setupHarness({
    authoritativeStart: true,
    ...options,
    onProcessEvent: (attempt, kind) => events.push([attempt, kind]),
    onStateChange: state => states.push(state),
    onNotificationSync: () => notifications.push(h.session.snapshot().connectionStatus)
  });
  h.session.setSelectedProfile('prof-a', makeRouting());
  const count = name => h.calls.filter(([method]) => method === name).length;
  return { ...h, count, states, events, notifications };
}

const traffic = { available: true, uptimeMs: 3000, rxRateBps: '1', txRateBps: '2', rxBytes: '3', txBytes: '6' };

// Use the actual presentation adapter. Only the ArkUI decorator is unavailable on Node.
const { SessionPresentation } = require('./presentation.cjs');

// Only a failed hello needs the UI to initiate the subscription after recovery.
async function checkAttachRecovery() {
  const epoch = '11111111-2222-4333-8444-555555555555';
  const snapshot = makeSnapshot('session', 'Connected', 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  for (const interrupted of ['hello', 'subscribe']) {
    const h = observe();
    const requests = [];
    const client = new ControlSessionClient(() => {
      const sent = [];
      requests.push(sent);
      return {
        onData(handler) { this.receive = handler; },
        onClose(handler) { this.eof = handler; },
        async connect() {},
        async close() {},
        async send(data) {
          const req = JSON.parse(data);
          sent.push(req.m);
          if (requests.length === 1 && req.m === interrupted) return this.eof('eof');
          this.receive(Buffer.from(encodeFrame({ v: CONTROL_PROTOCOL, id: req.id, ok: true,
            epoch, rev: req.rev, snapshot, subscribed: req.subscribe })));
        }
      };
    }, {
      onStatus: status => h.session.observeStatus(status),
      onSnapshot: value => h.session.observeSnapshot(value)
    });
    Object.assign(h.client, {
      isConnected: () => client.connected,
      getConnectionStatus: () => client.connectionStatus,
      getCurrentEpoch: () => client.currentEpoch,
      attach: client.attach.bind(client),
      subscribe: client.subscribe.bind(client)
    });
    try {
      h.session.runAttach();
      await drain();
      assert.equal(client.connectionStatus, 'syncing');
      assert.ok(h.logs.includes('message:session.attach_failed'));
      await client.verifyConnection();
      assert.equal(h.session.isSessionConnected(), true);
      const first = interrupted === 'hello' ? ['hello'] : ['hello', 'subscribe'];
      assert.deepEqual(requests, [first, ['hello', 'subscribe']], interrupted);
    } finally {
      h.session.dispose();
      h.nodesCtrl.dispose();
      await client.close();
    }
  }

  // A first subscription that fails after cancellation no longer owns the error.
  for (const action of ['stop', 'dispose']) {
    const h = observe();
    const gate = Promise.withResolvers();
    h.client.attachResult = { phase: 'session' };
    h.client.subscribe = () => gate.promise;
    const pending = h.session.attachExisting();
    await drain();
    if (action === 'stop') await h.session.disconnectVpn();
    else h.session.dispose();
    gate.reject(new Error('eof'));
    await assert.doesNotReject(pending);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }
}

async function checkPowerCommands() {
  for (const [phase, visibleBusy, commandBusy, showStart, canStop, canCancel] of [
    ['idle', false, false, true, false, false],
    ['offlineEdit', false, true, true, false, false],
    ['hot', false, true, false, true, false],
    ['restart', true, true, false, false, false],
    ['reload', true, true, false, true, false],
    ['starting', true, true, false, true, true],
    ['stopping', true, true, false, false, false]
  ]) {
    const gate = Promise.withResolvers();
    const h = observe({ validate: () => gate.promise, startVpnExtension: () =>
      phase === 'starting' ? gate.promise : Promise.resolve() });
    const s = h.session;
    if (!['idle', 'offlineEdit', 'starting'].includes(phase)) await s.connectVpn();
    let pending;
    if (phase === 'hot') h.client.setMode = () => gate.promise;
    if (phase === 'restart') {
      h.client.reloadResult = 'rebuild';
      const stop = h.client.stop;
      h.client.stop = async (...args) => { await gate.promise; return stop(...args); };
    }
    if (phase === 'starting') s.runConnect();
    if (phase === 'offlineEdit' || phase === 'hot') pending = s.changeRoutingMode('direct');
    if (phase === 'restart') pending = s.applyPolicyChange({ ...s.currentPolicy(), appProxyMode: 'all' }, 'apps');
    if (phase === 'reload') {
      const reload = h.client.reload;
      h.client.reload = async (...args) => { await gate.promise; return reload(...args); };
      s.runReloadSelectedProfile();
    }
    if (phase === 'stopping') {
      const stop = h.client.stop;
      h.client.stop = async (...args) => { await gate.promise; return stop(...args); };
      s.runDisconnect();
    }
    await drain();
    const view = new SessionPresentation();
    view.update(s.snapshot(), s);
    view.canStart = s.showStartEnabled(true, true);
    assert.deepEqual([view.showBusy(), view.busy(), view.canStart, view.canStop, view.canCancel],
      [visibleBusy, commandBusy, showStart, canStop, canCancel], phase);
    const action = canStop ? 'stop' : showStart ? 'start' : 'disabled';
    assert.equal(view.powerAction(true), action, phase);
    assert.equal(view.powerAction(false), canStop ? 'stop' : 'disabled', phase);
    const starts = h.count('startVpnExtension'), stops = h.count('stop');
    s.runConnect();
    if (phase !== 'idle') {
      s.runReconnect();
      if (phase !== 'offlineEdit') s.runDisconnect();
    }
    await drain();
    assert.equal(h.count('startVpnExtension') - starts, Number(phase === 'idle'), phase);
    assert.equal(h.count('stop') - stops, Number(canStop), phase);
    gate.resolve('');
    await pending;
    await drain();
    assert.equal(h.count('startVpnExtension') - starts, Number(phase === 'idle' || phase === 'restart'), phase);
    // A cancelled launch that completes late needs a second, serialized cleanup.
    const expectedStops = phase === 'starting' ? 2 : Number(canStop || phase === 'restart' || phase === 'stopping');
    assert.equal(h.count('stop') - stops, expectedStops, phase);
    h.nodesCtrl.dispose();
    s.dispose();
  }
}

// The same stop/settle/start order has two different publication boundaries.
async function checkRestartConfirmation() {
  for (const path of ['manual', 'profile', 'policy', 'apps']) {
    const controlled = path === 'policy' || path === 'apps';
    const h = observe({ delay: async () => { h.calls.push(['settle']); } });
    const s = h.session;
    assert.equal(await s.connectVpn(), true);
    h.calls.length = 0;
    if (path === 'manual') h.client.reload = undefined;
    else h.client.reloadResult = 'rebuild';
    let request;
    h.client.start = async (op, ref, policy) => {
      h.calls.push(['start']);
      request = { op, profileRef: ref, policy };
      const ack = { ...makeSnapshot('session', 'Starting', op), profileRef: ref };
      s.observeStatus('connected');
      s.observeSnapshot(ack);
      return ack;
    };
    let pending;
    if (path === 'manual') s.runReconnect();
    if (path === 'profile') s.runReloadSelectedProfile();
    if (path === 'policy') pending = s.changeDnsStrategy('prefer_ipv4');
    if (path === 'apps') pending = s.applyPolicyChange({ ...s.currentPolicy(), appProxyMode: 'all' }, 'apps');
    await drain();
    const order = h.calls.map(([name]) => name).filter(name => ['reload', 'stop', 'settle', 'start'].includes(name));
    const expected = ['stop', 'settle', 'start'];
    if (path !== 'manual') expected.unshift('reload');
    assert.deepEqual(order, expected, path);
    assert.equal(s.isSessionConnected(), false);
    assert.equal(s.snapshot().connectBusy, path === 'profile', path);
    assert.equal(s.snapshot().policyRestarting, controlled, path);
    assert.equal(s.canCancelUi(), !controlled, path);
    assert.deepEqual(h.persistedPolicies, []);
    s.observeSnapshot({ ...makeSnapshot('session', 'Connected', request.op),
      profileRef: request.profileRef, policy: request.policy });
    await pending;
    await drain();
    assert.equal(s.isSessionConnected(), true);
    assert.equal(s.snapshot().policyRestarting, false);
    assert.deepEqual(h.persistedPolicies, path === 'manual' ? [] : [request.policy], path);
    s.dispose();
    h.nodesCtrl.dispose();
  }
}

async function checkPolicyRestart() {
  for (const failure of ['replaced', 'cleanup']) {
    const h = observe();
    const s = h.session;
    await s.connectVpn();
    h.client.reloadResult = 'rebuild';
    if (failure === 'replaced') {
      h.client.stop = async () => {
        // A single stop can observe the replacement before rejecting its stale target.
        h.calls.push(['stop']);
        s.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'other'), profileRef: 'prof-a:r1' });
        throw new Error('stale_operation');
      };
    } else {
      h.client.stopResult = { ended: true, snapshot: makeSnapshot('ending', 'Failed', s.getOperationId(), 'cleanup_failed') };
    }
    await s.changeDnsStrategy('prefer_ipv4');
    assert.equal(h.count('start'), 1);
    assert.deepEqual(h.persistedPolicies, []);
    if (failure === 'replaced') {
      assert.equal(h.count('stop'), 1);
      assert.equal(s.getOperationId(), 'other');
      assert.equal(h.events.some(([, kind]) => kind === 'unconfirmed'), false);
      assert.equal(s.snapshot().userErrorText, '');
      assert.deepEqual(h.toasts, []);
    } else {
      assert.equal(s.snapshot().userErrorText, tr('error_cleanup_failed'));
      assert.deepEqual(h.toasts, [tr('policy_unconfirmed')]);
    }
    s.dispose();
    h.nodesCtrl.dispose();
  }

  for (const stage of ['stop', 'settle', 'start', 'throw']) {
    const hold = Promise.withResolvers();
    const h = observe({
      delay: async () => {
        h.calls.push(['settle']);
        if (stage === 'settle') await hold.promise;
      },
      startVpnExtension: async () => {
        if (stage === 'throw' && h.count('startVpnExtension') === 2) throw new Error('start_failed');
      }
    });
    const s = h.session;
    await s.connectVpn();
    h.client.reloadResult = 'rebuild';
    const before = s.currentPolicy();
    if (stage === 'stop' || stage === 'start') {
      h.client[stage] = async () => {
        h.calls.push([stage]);
        await hold.promise;
        throw new Error(stage + '_failed');
      };
    }
    const change = s.changeDnsStrategy('prefer_ipv4');
    await drain();
    if (stage !== 'throw') {
      assert.equal(s.snapshot().policyRestarting, true, stage);
      await s.changeRoutingMode('direct');
      assert.deepEqual(s.currentPolicy(), before);
      assert.equal(h.count('setMode') + h.count('validateProfilePolicy'), 0);
      assert.deepEqual(h.persistedPolicies, []);
      hold.resolve();
    }
    await change;
    assert.equal(s.snapshot().switchingPolicy, false);
    assert.equal(s.snapshot().policyRestarting, false);
    assert.equal(h.count('stop'), 1);
    assert.equal(h.count('settle'), stage === 'stop' ? 0 : 1);
    assert.equal(h.count('startVpnExtension'), stage === 'stop' ? 1 : 2);
    if (stage === 'settle') {
      assert.deepEqual(h.persistedPolicies, [{ ...before, dnsStrategy: 'prefer_ipv4' }]);
    } else {
      assert.deepEqual(h.toasts, [tr(stage === 'stop' ? 'policy_stopping' : 'policy_unconfirmed')], stage);
      if (stage === 'stop') assert.equal(s.snapshot().userErrorText, tr('error_stop_timeout'));
      if (stage === 'throw') assert.equal(s.snapshot().userErrorText, tr('error_core_start'));
      assert.deepEqual(s.currentPolicy(), before);
      assert.deepEqual(h.persistedPolicies, []);
      if (stage === 'throw') {
        // Restore the old session before retrying, so offline validation cannot satisfy the test.
        assert.equal(await s.connectVpn(), true);
        await s.changeDnsStrategy('prefer_ipv4');
        assert.equal(h.count('reload'), 2);
        assert.equal(h.count('stop'), 2);
        assert.equal(s.isSessionConnected(), true);
        assert.deepEqual(h.persistedPolicies, [{ ...before, dnsStrategy: 'prefer_ipv4' }]);
      }
    }
    h.nodesCtrl.dispose();
    s.dispose();
  }
}

async function main() {
  await checkAttachRecovery();
  await checkPowerCommands(); // rejects: duplicate stop RPC
  // A delayed tap must not enter beginConnect again after the session went online.
  {
    const h = observe();
    await h.session.connectVpn();
    h.session.runConnect();
    await drain();
    assert.equal(h.events.filter(([, kind]) => kind === 'requested').length, 1);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }
  for (const action of ['complete', 'stop', 'dispose']) {
    const h = observe();
    const gate = Promise.withResolvers();
    h.client.attach = () => gate.promise;
    const pending = h.session.attachExisting();
    if (action === 'stop') await h.session.disconnectVpn();
    if (action === 'dispose') h.session.dispose();
    gate.resolve({ phase: 'session' });
    await pending;
    assert.equal(h.count('subscribe'), action === 'complete' ? 1 : 0, action);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  for (const outcome of ['delayed', 'timeout', 'blocked', 'stop_failed']) {
    let polls = 0;
    const h = observe({ launchReadiness: () => {
      polls++;
      if (outcome === 'blocked') return 'blocked';
      return outcome === 'delayed' && polls > 12 ? 'ok' : 'waiting';
    } });
    h.client.reload = undefined;
    assert.equal(await h.session.connectVpn(), true);
    if (outcome === 'stop_failed') h.client.stopErrors.push(new Error('stop_failed'));
    h.session.runReconnect();
    h.session.runReconnect();
    await drain();
    assert.equal(h.count('stop'), 1);
    assert.equal(polls, { delayed: 13, timeout: 50, blocked: 1, stop_failed: 0 }[outcome]);
    assert.equal(h.count('startVpnExtension'), outcome === 'delayed' ? 2 : 1); // rejects: reconnect skips connect when connectBusy is true
    assert.equal(h.session.snapshot().connectBusy, false);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  for (const change of ['none', 'stop', 'revision', 'dispose']) {
    const pause = Promise.withResolvers();
    let waiting = false;
    const h = observe({ delay: () => { waiting = true; return pause.promise; } });
    h.client.reload = undefined; // Exercise stop/settle/start, not a hot reload.
    assert.equal(await h.session.connectVpn(), true);
    h.session.runReconnect();
    await drain();
    assert.equal(waiting, true);
    assert.equal(h.count('stop'), 1);
    assert.equal(h.notifications.at(-1), 'service_ended');
    assert.equal(h.states.at(-1).connectBusy, true);
    assert.equal(h.session.canCancelUi(), true);
    if (change === 'stop') {
      h.session.runDisconnect();
      assert.equal(h.count('stop'), 1);
      assert.equal(h.session.canCancelUi(), false);
    }
    if (change === 'revision') h.setSelectedRef('prof-a:r2');
    if (change === 'dispose') h.session.dispose();
    await drain();
    const published = [h.states.length, h.notifications.length, h.events.length];
    pause.resolve();
    await drain();
    const expected = change === 'none' ? 2 : 1;
    assert.equal(h.count('startVpnExtension'), expected, change); // rejects: reconnect ignores second stop
    assert.equal(h.count('start'), expected, change);
    assert.equal(h.count('subscribe'), expected, change);
    assert.equal(h.session.snapshot().connectBusy, false);
    assert.equal(h.session.snapshot().stopBusy, false);
    assert.equal(h.session.isSessionConnected(), change === 'none');
    if (change === 'dispose') {
      assert.deepEqual([h.states.length, h.notifications.length, h.events.length], published);
    }
    assert.deepEqual(h.persistedPolicies, []);
    assert.deepEqual(h.persistedNodes, []);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  await checkRestartConfirmation();
  await checkPolicyRestart();

  for (const ended of [true, false]) {
    const gate = Promise.withResolvers();
    const h = observe();
    assert.equal(await h.session.connectVpn(), true);
    const stop = h.client.stop;
    h.client.stop = async (...args) => {
      const result = await stop(...args);
      await gate.promise;
      return ended ? result : { ended: false };
    };
    const first = h.session.disconnectVpn();
    assert.equal(h.session.snapshot().stopBusy, true);
    assert.equal(h.session.canSelectNode(), false);
    h.session.runReconnect();
    assert.equal(h.session.snapshot().connectBusy, false);
    const second = h.session.disconnectVpn();
    assert.equal(h.count('stop'), 1);
    gate.resolve();
    assert.deepEqual(await Promise.all([first, second]), [ended, ended]);
    assert.equal(h.session.snapshot().stopBusy, false);
    assert.deepEqual(h.events.slice(-2), [[1, 'stop'], [1, ended ? 'stopped' : 'unconfirmed']]);
    if (!ended) {
      h.client.stop = stop;
      assert.equal(await h.session.disconnectVpn(), true);
      assert.equal(h.count('stop'), 2);
    }
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // A second client.stop invalidates the first request's token. Delay the
  // initial stop until both late launch signals have had a chance to arrive.
  for (const action of ['cleanup', 'dispose', 'retry']) {
    const launch = Promise.withResolvers();
    const stop = Promise.withResolvers();
    const h = observe({ startVpnExtension: () => launch.promise });
    const connecting = h.session.connectVpn();
    await drain();
    let token = 0;
    h.client.stop = async () => {
      const current = ++token;
      if (current === 1) await stop.promise;
      if (current !== token) throw new Error('stop aborted');
      return { ended: true };
    };
    const stopping = h.session.disconnectVpn();
    h.session.handleAuthResult(1, true);
    launch.resolve();
    await drain();
    assert.equal(token, 1); // rejects: late cleanup overlaps user stop
    if (action === 'dispose') h.session.dispose();
    if (action === 'retry') h.session.disconnectVpn();
    stop.resolve();
    assert.equal(await stopping, action !== 'dispose');
    assert.equal(await connecting, false);
    await drain();
    assert.equal(token, action === 'dispose' ? 1 : 2);
    assert.equal(h.count('start'), 0);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // Once a post-stop cleanup has begun, a new attempt waits for its transport.
  for (const fail of [false, true]) {
    const launch = Promise.withResolvers();
    const cleanup = Promise.withResolvers();
    const h = observe({ startVpnExtension: () => launch.promise });
    const first = h.session.connectVpn();
    await drain();
    assert.equal(await h.session.disconnectVpn(), true);
    h.client.stop = () => cleanup.promise;
    launch.resolve();
    assert.equal(await first, false);
    const next = h.session.connectVpn();
    await drain();
    assert.equal(h.count('startVpnExtension'), 1);
    if (fail) cleanup.reject(new Error('endpoint gone'));
    else cleanup.resolve({ ended: true });
    assert.equal(await next, true);
    assert.equal(h.count('startVpnExtension'), 2);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // An explicit stop joining failed cleanup must still publish its outcome.
  {
    const launch = Promise.withResolvers();
    const cleanup = Promise.withResolvers();
    const h = observe({ startVpnExtension: () => launch.promise });
    const first = h.session.connectVpn();
    await drain();
    assert.equal(await h.session.disconnectVpn(), true);
    h.client.stop = () => cleanup.promise;
    launch.resolve();
    assert.equal(await first, false);
    const joined = h.session.disconnectVpn();
    cleanup.reject(new Error('stop unavailable'));
    assert.equal(await joined, false);
    assert.equal(h.events.at(-1)[1], 'unconfirmed');
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  for (const late of [false, true]) {
    const gate = Promise.withResolvers();
    const h = observe({ startVpnExtension: () => gate.promise });
    const connecting = h.session.connectVpn();
    await drain();
    assert.equal(h.count('startVpnExtension'), 1);
    if (late) assert.equal(await h.session.disconnectVpn(), true);
    h.session.handleAuthResult(1, true);
    assert.equal(h.count('stop'), late ? 2 : 0);
    gate.resolve();
    assert.equal(await connecting, !late);
    assert.equal(h.count('start'), late ? 0 : 1);
    assert.equal(h.events.at(-1)[1], late ? 'cancelled' : 'connected');
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // Cold start reads preferences concurrently with discovery of an existing VPN.
  for (const order of ['early', 'late', 'tap', 'connected', 'retry-ended', 'retry-connected']) {
    const h = observe();
    const gate = Promise.withResolvers();
    h.client.attach = () => gate.promise;
    h.session.runAttach();
    if (order === 'early') {
      gate.resolve();
      await drain();
    }
    h.session.applyLoadedPolicy({ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'hk-01' });
    if (order.startsWith('retry')) {
      h.client.connectionStatus = 'syncing';
      h.session.observeStatus('syncing');
      gate.reject(Error('transient'));
      await drain();
    }
    h.session.setSelectedProfile('prof-a', makeRouting(), 'jp-01');
    if (order === 'retry-ended') {
      h.client.connectionStatus = 'service_ended';
      h.session.observeStatus('service_ended');
      h.session.observeServiceEnded(true);
    }
    if (order === 'tap') h.session.onGlobalOutboundSelected('hk-01', false);
    if (order === 'connected' || order === 'retry-connected') {
      h.client.connected = true;
      h.client.connectionStatus = 'connected';
      h.session.observeStatus('connected');
      const snap = makeSnapshot('session', 'Connected', 'other');
      snap.policy = { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'hk-01' };
      snap.profileRef = 'prof-a:r1';
      h.session.observeSnapshot(snap);
      gate.resolve(snap);
      await drain();
      assert.equal(h.session.snapshot().globalOutbound, 'hk-01');
    } else {
      gate.resolve();
      await drain();
      h.client.attach = async () => undefined;
      const expected = order === 'tap' ? 'hk-01' : 'jp-01';
      assert.equal(h.session.snapshot().globalOutbound, expected, order);
      h.session.runConnect();
      await drain();
      assert.equal(h.calls.find(c => c[0] === 'start')[3].globalOutbound, expected);
    }
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // The service can acknowledge admission before the awaiting UI continuation runs.
  for (const stop of [false, true]) {
    const h = observe();
    const ack = Promise.withResolvers();
    let operation;
    h.client.start = async op => {
      operation = op;
      await ack.promise;
      return makeSnapshot('session', 'Connected', op);
    };
    const connecting = h.session.connectVpn();
    await drain();
    assert.ok(operation);
    if (stop) assert.equal(await h.session.disconnectVpn(), true);
    ack.resolve();
    assert.equal(await connecting, !stop);
    assert.equal(h.session.snapshot().runningProfileRef, stop ? '' : 'prof-a:r1');
    assert.equal(h.events.at(-1)[1], stop ? 'cancelled' : 'connected');
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // A stop in progress has not yet cleared historyOperation when the start reply arrives.
  {
    const h = observe();
    const start = Promise.withResolvers();
    const stop = Promise.withResolvers();
    let operation;
    h.client.start = op => { operation = op; return start.promise; };
    h.client.stop = () => stop.promise;
    const connecting = h.session.connectVpn();
    await drain();
    assert.ok(operation);
    const stopping = h.session.disconnectVpn();
    await drain();
    start.resolve(makeSnapshot('session', 'Connected', operation));
    await drain();
    assert.equal(h.session.snapshot().runningProfileRef, ''); // rejects: cancelled start publishes profile
    stop.resolve(h.client.stopResult);
    assert.equal(await stopping, true);
    assert.equal(await connecting, false);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // Count publications, including transitions that keep the previous diagnostic text.
  {
    const h = observe();
    assert.equal(await h.session.connectVpn(), true);
    await drain();
    h.states.length = 0;
    h.notifications.length = 0;
    h.session.observeTraffic(traffic);
    h.session.observeStatus('syncing');
    h.session.observeStatus('connected');
    h.session.observeTraffic({ ...traffic, available: false, uptimeMs: 4000 });
    h.session.observeTraffic({ ...traffic, uptimeMs: 5000 });
    h.session.observeServiceEnded(false, h.session.getLastSnapshot());
    const visible = h.states.map(s => [s.uptimeText, s.trafficAvailable, s.rxRateText, s.txRateText,
      s.rxTotalText, s.txTotalText]);
    const empty = time => [time, false, '—', '—', '—', '—'];
    const live = time => [time, true, '1 B/s', '2 B/s', '3 B', '6 B'];
    assert.deepEqual(visible, [live('00:00:03'), empty('00:00:03'), empty('00:00:03'),
      empty('00:00:04'), live('00:00:05'), empty('00:00:00')]);
    assert.equal(h.states[0].trafficText, 'Traffic: rx=3B (1 B/s) tx=6B (2 B/s) uptime=3s');
    assert.equal(h.states[1].trafficText, h.states[0].trafficText);
    assert.equal(h.states[3].trafficText, 'Traffic: unavailable (uptime 4s)');
    assert.equal(h.states.at(-1).trafficText, 'Traffic: idle');
    assert.deepEqual(h.notifications, ['syncing', 'connected', 'service_ended']);
    assert.deepEqual(h.events.slice(-3).map(([, kind]) => kind), ['lost', 'restored', 'ended']);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // Service callbacks may also arrive inside a user stop. Only the stop owns its final event.
  for (const path of ['external', 'stop', 'callbackDuringStop']) {
    for (const failed of [false, true]) {
      const h = observe();
      const s = h.session;
      assert.equal(await s.connectVpn(), true);
      assert.equal(s.snapshot().runningProfileRef, 'prof-a:r1');
      const last = makeSnapshot('ending', failed ? 'Failed' : 'Idle', s.getOperationId(),
        failed ? 'cleanup_failed' : 'none');
      const before = h.events.length;
      if (path === 'external') {
        h.client.connected = false;
        h.client.connectionStatus = 'service_ended';
        s.observeServiceEnded(true, last);
      } else {
        h.client.stopResult = { ended: true, snapshot: last };
        if (path === 'callbackDuringStop') {
          const stop = h.client.stop;
          h.client.stop = async (...args) => {
            const result = await stop(...args);
            s.observeServiceEnded(false, last);
            return result;
          };
        }
        assert.equal(await s.disconnectVpn(), !failed);
      }
      const view = s.snapshot();
      assert.equal(view.connectionStatus, 'service_ended');
      assert.equal(view.runningProfileRef, '');
      assert.equal(s.getLastSnapshot(), undefined);
      assert.deepEqual(view.snapshotView, failed ? last : undefined);
      assert.equal(view.serviceEndedAbnormal, path === 'external');
      const terminal = failed ? 'cleanup_failed' : (path === 'external' ? 'interrupted' : 'stopped');
      assert.deepEqual(h.events.slice(before).map(([, kind]) => kind),
        path === 'external' ? [terminal] : ['stop', terminal]);
      s.dispose();
      h.nodesCtrl.dispose();
    }
  }

  for (const ended of [false, true]) {
    const h = observe();
    const conflict = makeSnapshot('ending', 'Failed', 'op-1', 'start_failed', 'vpn_conflict');
    if (ended) h.session.observeServiceEnded(true, conflict);
    else h.session.observeSnapshot(conflict);
    assert.equal(h.session.snapshot().homeErrorKind, 'vpn_conflict');
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // A confirmed user stop resets the clock but preserves the last diagnostic sample.
  {
    const h = observe();
    assert.equal(await h.session.connectVpn(), true);
    h.session.observeTraffic({ ...traffic, rxBytes: '9007199254740993', txRateBps: '1024' });
    const sample = h.states.at(-1);
    assert.equal(sample.txRateText, '1.00 KiB/s');
    assert.match(sample.trafficText, /rx=9007199254740993B/);
    assert.equal(await h.session.disconnectVpn(), true);
    const stopped = h.states.at(-1);
    assert.equal(stopped.uptimeText, '00:00:00');
    assert.equal(stopped.trafficAvailable, false);
    assert.equal(stopped.txRateText, '—');
    assert.equal(stopped.trafficText, sample.trafficText);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  const h = observe();
  let probes = 0;
  h.client.verifyConnection = async () => { probes++; };
  assert.equal(await h.session.connectVpn(), true);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    h.session.syncOnForeground();
    assert.equal(probes, 1);
    mock.timers.tick(3000);
    h.session.observeTraffic(traffic);
    mock.timers.tick(1000);
    assert.equal(probes, 1);
    mock.timers.tick(3000);
    assert.equal(probes, 2);
    h.session.syncOnForeground();
    h.session.pauseForegroundSync();
    mock.timers.tick(8000);
    assert.equal(probes, 3);
    h.session.syncOnForeground();
    h.session.dispose();
    mock.timers.tick(8000);
    assert.equal(probes, 4);
  } finally {
    h.session.dispose();
    h.nodesCtrl.dispose();
    mock.timers.reset();
  }
  console.log('PASS: UI session reconnect, stop, authorization and foreground lifecycle');
}

// A pending Promise alone cannot keep Node alive. Never report a stalled case as PASS.
process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch(require('../mutation_failure.cjs'));
