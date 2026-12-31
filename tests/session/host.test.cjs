// ExtensionHost: control protocol v2, idle self-stop, one session per process and the exit order,
// first with a fake session factory, then over the real ExtensionSession, ResourceSessionDriver
// and ProfilePreparation with a fake platform tunnel and native binding.
const assert = require('node:assert/strict');
const { load } = require('./resolve.cjs');
const { setupHarness, makeRouting } = require('./ui_harness.cjs');
const { CONTROL_PROTOCOL, ControlSessionClient, parseEvent, parseLogPageJson, parseRequest, parseResponse, parseServerMessage } = require('@proxypane/contract');
const { ExtensionHost } = load('ExtensionHost.js');
const { ExtensionSession } = load('ExtensionSession.js');
const { ResourceSessionDriver } = load('ResourceSessionDriver.js');
const { ProfilePreparation } = load('ProfilePreparation.js');

const EPOCH = '11111111-2222-4333-8444-555555555555';
const REV = 'pp-control-2/1/1';
const OP = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER = 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const REF = '0b5f2a8e-1c3d-4e5f-8a9b-0c1d2e3f4a5b:r1';
const tick = () => new Promise(resolve => setImmediate(resolve));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

class FakeEndpoint {
  constructor() {
    this.events = []; this.sent = []; this.pushed = []; this.onEvent = undefined;
    this.autoClose = true; this.failOpen = false; this.failClients = new Set();
  }
  open(onEvent) { if (this.failOpen) throw new Error('bind'); this.onEvent = onEvent; this.events.push('open'); }
  send(client, frame) {
    if (this.failClients.has(client)) return false;
    const msg = parseServerMessage(frame);
    if (msg.kind === 'response') {
      this.sent.push({ client, response: msg.response });
    } else {
      this.pushed.push({ client, event: msg.event });
    }
    this.events.push(`send:${client}`);
    return true;
  }
  close(client, reason) {
    this.events.push(`close:${client}:${reason}`);
    if (this.autoClose) setTimeout(() => this.onEvent('closed', client, reason), 1);
    return true;
  }
  async consumeStop(client) {
    await tick();
    assert.equal(this.last(client).snapshot.phase, 'ending');
    this.events.push('peer-close:' + client);
    this.onEvent('closed', client, 'peer closed');
  }
  async stop() { this.events.push('stop'); }
  accept(client) { this.onEvent('accepted', client, ''); }
  connect(client) {
    this.accept(client);
    this.frame(client, request(10000, 'hello'));
    assert.equal(this.last(client).ok, true);
  }
  frame(client, request) { this.onEvent('frame', client, typeof request === 'string' ? request : JSON.stringify(request)); }
  last(client) { return this.sent.filter(item => item.client === client).at(-1).response; }
}

function request(id, m, extra = {}) {
  return { v: CONTROL_PROTOCOL, id, m, ...(m === 'hello' ? { rev: REV } : { epoch: EPOCH }), ...extra };
}

function driverFixture() {
  const released = deferred();
  return {
    starts: [], releases: 0, released,
    async start(ref) { this.starts.push(ref); },
    release() { this.releases++; return released.promise; }
  };
}

function hostFixture(options = {}) {
  const endpoint = new FakeEndpoint();
  const exits = [];
  const created = [];
  const driver = driverFixture();
  const factory = {
    reason: '',
    create(exit) { const session = new ExtensionSession(driver, exit, 10000, options.stopTimeoutMs ?? 10000); created.push(session); return session; },
    failureReason() { return this.reason; }
  };
  const platformExit = { end: async () => { endpoint.events.push('platform-exit'); exits.push(Date.now()); } };
  const host = new ExtensionHost(endpoint, factory, platformExit,
    { epoch: EPOCH, revision: REV, idleMs: options.idleMs ?? 10000, flushMs: options.flushMs ?? 200 }, options.log, options.ports);
  return { host, endpoint, exits, created, driver, factory };
}

function bindHostClient(h, endpoint, intercept, unavailable) {
  const ui = h.session;
  h.setSelectedRef(REF);
  ui.setSelectedProfile(REF.split(':')[0], makeRouting());
  let next = 1;
  const receivers = new Map();
  const send = endpoint.send.bind(endpoint);
  endpoint.send = (id, frame) => {
    if (!send(id, frame)) return false;
    receivers.get(id)?.(Buffer.from(frame + '\n'));
    return true;
  };
  const client = new ControlSessionClient(() => {
    const id = ++next;
    return {
      onData: cb => receivers.set(id, cb),
      onClose() {},
      async connect() {
        if (unavailable?.()) throw Error('ECONNREFUSED');
        endpoint.accept(id);
      },
      async send(data) {
        const req = JSON.parse(data);
        if (!intercept?.(id, req)) endpoint.frame(id, req);
      },
      async close() {
        receivers.delete(id);
        endpoint.onEvent('closed', id, '');
      }
    };
  }, {
    onStatus: status => ui.observeStatus(status),
    onSnapshot: snapshot => ui.observeSnapshot(snapshot),
    onServiceEnded: (abnormal, last) => ui.observeServiceEnded(abnormal, last)
  }, { reconnectMinMs: 3000 });
  Object.assign(h.client, {
    isConnected: () => client.connected,
    getConnectionStatus: () => client.connectionStatus,
    getCurrentEpoch: () => client.currentEpoch,
    attach: client.attach.bind(client),
    subscribe: client.subscribe.bind(client),
    selectNode: client.selectNode.bind(client),
    setMode: client.setMode.bind(client),
    stop: client.stop.bind(client)
  });
  return client;
}

// Attach the UI to an existing extension. Keep the real stop RPC, frame parser,
// transport loss handling, UI observer and driver cleanup in the same trace.
async function checkStopBoundary(scenario) {
  const selection = deferred();
  const writes = [];
  const { host, endpoint, driver } = hostFixture({ stopTimeoutMs: 30, ports: {
    nodes: { selectNode: () => selection.promise },
    mode: { setMode: async () => {} }
  } });
  host.open();
  endpoint.connect(1);
  endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF } }));
  await tick();
  const events = [];
  const h = setupHarness({
    revision: REV, onProcessEvent: (_, kind) => events.push(kind)
  });
  const ui = h.session;
  let gone = false;
  let stops = 0;
  const client = bindHostClient(h, endpoint, (id, req) => {
    if (req.m === 'select' || req.m === 'set_mode') writes.push([req.m, req.expectedOp]);
    if (req.m !== 'stop' || ++stops !== 1) return false;
    if (scenario === 'send-failed') throw Error('write failed');
    if (scenario !== 'refused' && scenario !== 'stale') return false;
    // Synthetic peer replies. A stale epoch must invalidate the transport.
    const stale = scenario === 'stale';
    endpoint.send(id, JSON.stringify({ v: CONTROL_PROTOCOL, id: req.id, ok: false,
      epoch: stale ? OTHER : EPOCH, error: stale ? 'stale_epoch' : 'stop_refused' }));
    return true;
  }, () => gone);
  try {
    await ui.attachExisting();
    assert.equal(ui.isSessionConnected(), true);
    // Even when stop is refused and the channel stays online, a late selection
    // cannot authorize the second write to the mode.
    const change = ui.selectGlobalOutbound('jp-01');
    await tick();
    assert.deepEqual(writes, [['select', OP]], scenario);
    assert.equal(ui.canStopUi(), true);
    const stopping = ui.disconnectVpn();
    if (scenario === 'clean') driver.released.resolve();
    if (scenario === 'cleanup-failed') driver.released.reject(Error('release failed'));
    assert.equal(await stopping, scenario === 'clean', scenario);
    selection.resolve();
    await change;
    assert.deepEqual(writes, [['select', OP]], scenario);
    assert.equal(h.calls.some(([name]) => name === 'validateProfilePolicy'), false);
    assert.deepEqual(h.persistedPolicies, []);
    if (scenario === 'clean' || scenario === 'cleanup-failed') {
      assert.equal(client.connectionStatus, 'service_ended');
      assert.equal(events.at(-1), scenario === 'clean' ? 'stopped' : 'cleanup_failed');
      assert.equal(ui.isSessionConnected(), false);
    } else {
      assert.equal(events.at(-1), 'unconfirmed');
      assert.equal(client.connectionStatus, scenario === 'refused' ? 'connected' : 'syncing');
      assert.equal(ui.canStopUi(), true);
      assert.equal(ui.showStartEnabled(true, true), false);
      assert.equal(await ui.reloadSelectedProfile(), false);
      assert.equal(h.calls.some(([name]) => name === 'reload' || name === 'startVpnExtension'), false);
      if (scenario === 'pending') {
        assert.equal(await ui.disconnectVpn(), false);
        assert.equal(client.connectionStatus, 'syncing');
        driver.released.resolve();
        await tick();
        assert.equal(host.snapshot().session.state, 'Idle');
        gone = true;
      } else {
        driver.released.resolve();
      }
      assert.equal(await ui.disconnectVpn(), true);
      assert.equal(client.connectionStatus, 'service_ended');
      assert.equal(stops, 2);
    }
    assert.equal(driver.releases, 1);
  } finally {
    selection.resolve();
    driver.released.resolve();
    ui.dispose();
    h.nodesCtrl.dispose();
    await client.close();
  }
}

// Change settings or the catalog while a selector read or write is in flight.
async function checkSharedSelectionChange(routingMode, action, rebuild = false) {
  const selection = deferred();
  const discovery = action === 'discovery' ? { page: deferred(), prepare: deferred(), preparing: false } : undefined;
  const target = action === 'switch' ? 'prof-b:r1' :
    ['refresh', 'reconnect', 'removed'].includes(action) ? REF.replace(':r1', ':r2') : REF;
  const expectedMember = action === 'switch' || action === 'removed' ? 'hk-01' : 'jp-01';
  const reconnect = deferred();
  let reconnecting = false;
  const operations = [OTHER, 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee'];
  const h = setupHarness({ revision: REV, authoritativeStart: true, generateOperationId: () => operations.shift(),
    onStateChange: state => {
      if (state.connectBusy) reconnecting = true;
      else if (reconnecting) reconnect.resolve();
    }
  });
  const group = h.client.groupsPages[0].groups[0];
  let reloads = 0;
  let selecting = false;
  const { host, endpoint, factory } = hostFixture({ ports: {
    globalSelectorTag: () => group.id,
    nodes: {
      async listGroups() {
        if (discovery) await discovery.page.promise;
        return { ...h.client.groupsPages[0], total: 1, offset: 0 };
      },
      async selectNode(_group, node) {
        selecting = true;
        await selection.promise;
        group.selected = node;
      }
    }
  } });
  const prepared = {
    plan: { mtu: 1500, ipv4: { address: '10.0.0.1', prefixLength: 30 }, ipv6: { address: 'fd00::1', prefixLength: 126 },
      apps: { mode: 'all', bundles: [] }, routes: [], dnsServers: [] },
    globalSelectorTag: group.id, sharedGlobalSelector: true, profileDnsStrategy: 'prefer_ipv4'
  };
  function apply(policy) {
    if (policy.routingMode === 'global' && policy.globalOutbound) group.selected = policy.globalOutbound;
  }
  const driver = new ResourceSessionDriver({
    async prepare(_ref, _cancel, initial) {
      return { ...prepared, tunnel: { open: async () => 41, async close() {} },
        core: {
          async start() { apply(initial); }, async stop() {}, async drainCallbacks() {},
          async reload(_fd, config) { reloads++; apply(JSON.parse(config)); }
        } };
    },
    async prepareReload(_ref, _cancel, next) {
      if (discovery) {
        discovery.preparing = true;
        await discovery.prepare.promise;
      }
      return rebuild ? { ...prepared, plan: { ...prepared.plan, mtu: 1400 } } : { ...prepared, config: JSON.stringify(next) };
    }
  });
  factory.create = exit => new ExtensionSession(driver, exit);
  const policy = { routingMode, dnsStrategy: 'profile', globalOutbound: discovery ? '' : group.selected,
    appProxyMode: 'profile', appProxyBundles: [] };
  host.open();
  endpoint.connect(1);
  endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF, policy } }));
  await tick();
  const replacement = { ...h.client };
  const client = bindHostClient(h, endpoint);
  h.client.listGroups = client.listGroups.bind(client);
  h.client.reload = client.reload.bind(client);
  if (rebuild) {
    // Keep the original host and stop confirmation real. Simulate the next process.
    h.client.stop = async (...args) => {
      const result = await client.stop(...args);
      if (result.ended) {
        Object.assign(h.client, replacement);
        h.client.start = (...start) => {
          group.selected = start[2].globalOutbound;
          return replacement.start(...start);
        };
      }
      return result;
    };
  }
  try {
    await h.session.attachExisting();
    await tick();
    if (discovery) {
      // The first group read completes during an equivalent change. The next
      // change must recognize the same live member without replacing the core.
      const change = appProxyMode => h.session.applyPolicyChange({ ...h.session.currentPolicy(), appProxyMode }, 'apps');
      const first = change('all');
      await tick();
      assert.equal(discovery.preparing, false, 'do not prepare a new core during group discovery');
      discovery.page.resolve();
      await tick();
      assert.equal(discovery.preparing, true);
      assert.equal(h.session.currentPolicy().globalOutbound, 'hk-01');
      discovery.prepare.resolve();
      await first;
      await tick();
      assert.equal(host.snapshot().policy.appProxyMode, 'all');
      await change('profile');
      await tick();
      assert.deepEqual(h.persistedPolicies.map(p => p.appProxyMode), ['all', 'profile']);
      assert.equal(reloads, 0);
      assert.equal(host.snapshot().session.operationId, OP);
      assert.equal(host.snapshot().policy.appProxyMode, 'profile');
      assert.equal(host.snapshot().policy.globalOutbound, 'hk-01');
      assert.equal(h.session.currentPolicy().globalOutbound, 'hk-01');
      return;
    }
    // Refreshing an unrelated card re-analyzes the same selected revision.
    // Its next node reply must not invalidate the waiting settings change.
    if (action === 'dns' || action === 'apps') h.session.setSelectedProfile(REF.split(':')[0], makeRouting());
    h.nodesCtrl.runSelectNode(group.id, 'jp-01');
    await tick();
    assert.equal(selecting, true);
    let change;
    if (target !== REF) {
      h.setSelectedRef(target);
      const routing = makeRouting();
      if (action === 'removed') routing.globalCandidates = ['hk-01'];
      h.session.setSelectedProfile(target.split(':')[0], routing, 'hk-01');
      if (action === 'reconnect') {
        h.session.runReconnect();
        change = reconnect.promise;
      } else {
        change = h.session.applyProfileRevision(target);
      }
    } else {
      change = action === 'dns' ? h.session.changeDnsStrategy('ipv4_only') :
        h.session.applyPolicyChange({ ...h.session.currentPolicy(), appProxyMode: 'all' }, 'apps');
    }
    await tick();
    selection.resolve();
    const result = await change;
    await tick();
    if (target !== REF && action !== 'reconnect') assert.equal(result, 'applied', action);
    assert.equal(reloads, rebuild || action === 'apps' ? 0 : 1, action);
    assert.deepEqual(h.persistedNodes, [{ pId: REF.split(':')[0], gId: group.id, nId: 'jp-01' }]);
    assert.equal(group.selected, expectedMember, action);
    if (rebuild) {
      assert.equal(host.snapshot().session.state, 'Idle');
      assert.deepEqual(h.calls.filter(c => c[0] === 'start').map(c => [c[2], c[3].globalOutbound]),
        [[target, expectedMember]]);
    } else {
      assert.equal(host.snapshot().policy.globalOutbound, expectedMember);
      assert.equal(host.snapshot().session.operationId, action === 'apps' ? OP : OTHER);
    }
    assert.equal(h.session.getRunningProfileRef(), target);
    assert.equal(h.session.snapshot().globalOutbound, expectedMember);
    assert.equal(h.session.snapshot().userErrorText, '');
    const delta = action === 'dns' ? { dnsStrategy: 'ipv4_only' } : action === 'apps' ? { appProxyMode: 'all' } : {};
    assert.deepEqual(h.persistedPolicies, [{ ...policy, ...delta, globalOutbound: routingMode === 'global' ? expectedMember : '' }]);
  } finally {
    discovery?.page.resolve();
    discovery?.prepare.resolve();
    selection.resolve();
    h.session.dispose();
    h.nodesCtrl.dispose();
    await client.close();
    if (host.snapshot().session.state === 'Connected') endpoint.frame(1, request(3, 'stop'));
    await tick();
  }
}

// Sending a terminal reply only queues it. The transport can notify the UI of
// server close before it delivers the queued frames to the ArkTS thread.
async function checkStopDelivery(peer, waiting = false) {
  const { mock } = require('node:test');
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1 });
  try {
    const { host, endpoint, driver, exits } = hostFixture({ flushMs: 200 });
    host.open();
    endpoint.connect(1);
    if (!waiting) {
      endpoint.frame(1, request(1, 'start', { start: { op: OP, profileRef: REF } }));
      await tick();
    }
    endpoint.connect(2);
    endpoint.frame(1, request(2, 'stop', waiting ? {} : { expectedOp: OP }));
    if (peer === 'early') endpoint.onEvent('closed', 1, 'peer closed');
    if (!waiting) driver.released.resolve();
    await tick();
    if (peer !== 'early') assert.equal(endpoint.last(1).snapshot.phase, 'ending');
    if (waiting) assert.equal(driver.releases, 0);
    mock.timers.tick(1);
    await tick();
    assert.ok(endpoint.events.includes('close:2:service_ending'), 'unrelated peer should drain immediately');
    assert.ok(!endpoint.events.includes('close:1:service_ending'), 'stop caller must get a chance to consume the reply');
    mock.timers.tick(5);
    await tick();
    if (peer === 'early') {
      assert.equal(exits.length, 1);
      return;
    }
    assert.equal(exits.length, 0);
    if (peer === 'afterReply') {
      endpoint.onEvent('closed', 1, 'peer closed');
    } else {
      mock.timers.tick(195);
    }
    await tick();
    assert.equal(exits.length, 1);
    assert.equal(endpoint.events.includes('close:1:service_ending'), peer === 'silent');
  } finally {
    mock.timers.reset();
  }
}

async function main() {
  // A pending probe blocks replacement until the deadline or earlier confirmed tunnel loss.
  for (const lost of [false, true]) {
    const { mock } = require('node:test');
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1 });
    const probe = deferred();
    const { host, endpoint, driver } = hostFixture({ ports: {
      tunnelState: () => lost ? 'down' : 'up',
      nodes: { probe: () => probe.promise }
    } });
    let reloads = 0;
    driver.reload = async () => { reloads++; return 'applied'; };
    const reload = { op: OTHER, profileRef: REF };
    try {
      host.open();
      endpoint.connect(1);
      endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF } }));
      await tick();
      mock.timers.tick(750);
      endpoint.frame(1, request(3, 'probe', { probe: { nodeIds: ['direct-a'], timeoutMs: 5000 } }));
      endpoint.frame(1, request(4, 'reload', { reload }));
      await tick();
      const reply = () => endpoint.sent.find(item => item.response.id === 4)?.response;
      assert.equal(reloads, 0, 'reload raced a pending probe'); // rejects: reload skips pending RPCs
      mock.timers.tick(lost ? 249 : 999);
      await tick();
      assert.equal(reply(), undefined);
      mock.timers.tick(1);
      await tick();
      assert.equal(reply()?.error, lost ? 'ending' : 'busy'); // rejects: tunnel loss leaves reload waiting
      assert.equal(reply().snapshot.session.state, lost ? 'Stopping' : 'Connected');
      assert.equal(driver.releases, lost ? 1 : 0);
      probe.resolve({ results: [] });
      await tick();
      assert.equal(reloads, 0, 'late completion must not replay a rejected request');
      if (!lost) {
        endpoint.frame(1, request(5, 'reload', { reload }));
        await tick();
        assert.equal(endpoint.last(1).ok, true);
        assert.equal(reloads, 1);
        endpoint.frame(1, request(6, 'stop'));
      }
    } finally {
      probe.resolve({ results: [] });
      driver.released.resolve();
      await tick();
      mock.timers.reset();
    }
  }
  await checkSharedSelectionChange('global', 'discovery');
  await checkSharedSelectionChange('global', 'apps');
  await checkSharedSelectionChange('rule', 'apps');
  await checkSharedSelectionChange('global', 'dns');
  for (const action of ['refresh', 'reconnect', 'removed', 'switch']) {
    await checkSharedSelectionChange('global', action, true);
    await checkSharedSelectionChange('global', action);
  }
  {
    // An effective no-op may still change the saved app scope. All subscribers
    // need the new policy even though the running op and revision are stable.
    const writes = [];
    const { host, endpoint, driver } = hostFixture({ ports: {
      nodes: { selectNode: async () => writes.push('select') },
      mode: { setMode: async () => writes.push('set_mode') }
    } });
    const initial = { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' };
    const except = { ...initial, appProxyMode: 'except', appProxyBundles: ['com.example.one'] };
    const another = { ...except, appProxyBundles: ['com.example.two'] };
    const only = { ...another, appProxyMode: 'only' };
    const outcomes = ['unchanged', 'unchanged', 'unchanged', 'rebuild', 'applied'];
    driver.reload = async (ref, cancellation, next, current) => {
      writes.push([ref, next, current]);
      return outcomes.shift();
    };
    host.open();
    endpoint.connect(1);
    endpoint.frame(1, request(1, 'start', { start: { op: OP, profileRef: REF, policy: initial } }));
    await tick();
    endpoint.connect(2);
    endpoint.frame(2, request(2, 'subscribe', { subscribe: { state: true, traffic: false } }));
    const change = async (id, policy, profileRef = REF) => {
      const op = '22222222-2222-4222-8222-' + String(id).padStart(12, '0');
      endpoint.frame(1, request(id, 'reload', { expectedOp: OP, reload: { op, profileRef, policy } }));
      await tick();
      return endpoint.last(1);
    };
    let previous = initial;
    for (const [i, policy] of [except, another, only].entries()) {
      const before = endpoint.pushed.length;
      const reply = await change(i + 3, policy);
      assert.equal(reply.change, 'unchanged');
      assert.deepEqual(writes.at(-1), [REF, policy, previous]);
      assert.equal(reply.snapshot.session.operationId, OP);
      assert.equal(reply.snapshot.profileRef, REF);
      assert.deepEqual(reply.snapshot.policy, policy);
      assert.equal(endpoint.pushed.length, before + 1);
      assert.equal(endpoint.pushed.at(-1).client, 2);
      assert.deepEqual(endpoint.pushed.at(-1).event.snapshot, reply.snapshot);
      previous = policy;
    }
    const before = host.snapshot();
    const rebuild = await change(6, initial, 'prof-b:r1');
    assert.equal(rebuild.change, 'rebuild');
    assert.equal(rebuild.ok, true);
    assert.deepEqual(rebuild.snapshot, before);
    assert.deepEqual(writes.at(-1), ['prof-b:r1', initial, undefined]);
    const applied = await change(7, initial, 'prof-b:r1');
    assert.equal(applied.change, 'applied');
    assert.notEqual(applied.snapshot.session.operationId, OP);
    for (const [method, args] of [
      ['reload', { reload: { op: OTHER, profileRef: REF } }],
      ['select', { select: { groupId: 'Proxy', nodeId: 'Backup' } }],
      ['set_mode', { mode: { mode: 'direct' } }]
    ]) {
      assert.throws(() => parseRequest(JSON.stringify(request(8, method, { ...args, expectedOp: '' }))), /invalid_request/);
      endpoint.frame(1, request(8, method, { ...args, expectedOp: OP }));
      await tick();
      assert.equal(endpoint.last(1).error, 'stale_operation', method);
    }
    assert.equal(writes.length, 5);
    assert.deepEqual(host.snapshot(), applied.snapshot);
    assert.throws(() => parseRequest(JSON.stringify(request(9, 'snapshot', { expectedOp: OP }))), /invalid_request/);
    assert.throws(() => parseRequest(JSON.stringify(request(9, 'stop', { expectedOp: '' }))), /invalid_request/);
    endpoint.frame(1, request(9, 'stop', { expectedOp: OP }));
    await tick();
    assert.equal(driver.releases, 0);
    assert.equal(endpoint.last(1).error, 'stale_operation');
    assert.deepEqual(endpoint.last(1).snapshot, applied.snapshot);
    const expectedOp = applied.snapshot.session.operationId;
    endpoint.frame(1, request(10, 'stop', { expectedOp }));
    endpoint.frame(1, request(11, 'stop', { expectedOp }));
    assert.equal(endpoint.last(1).error, 'already_stopping');
    driver.released.resolve();
    await tick();
    assert.equal(driver.releases, 1);
    assert.equal(host.snapshot().session.state, 'Idle');
  }

  for (const reason of ['invalid_config', 'stop']) {
    const gate = deferred();
    const { host, endpoint, driver } = hostFixture();
    driver.reload = () => gate.promise;
    host.open();
    endpoint.connect(1);
    endpoint.frame(1, request(1, 'start', { start: { op: OP, profileRef: REF } }));
    await tick();
    endpoint.frame(1, request(2, 'reload', { expectedOp: OP, reload: { op: OTHER, profileRef: 'prof-b:r1' } }));
    if (reason === 'stop') {
      endpoint.frame(1, request(3, 'stop'));
      assert.equal(driver.releases, 0);
      gate.resolve('rebuild');
    } else {
      gate.reject(new Error(reason));
    }
    await tick();
    const reply = endpoint.sent.find(item => item.response.id === 2).response;
    assert.equal(reply.ok, false);
    assert.equal(reply.change, undefined);
    assert.equal(reply.snapshot.session.state, 'Stopping');
    assert.equal(reply.snapshot.session.operationId, OP);
    assert.equal(driver.releases, 1);
    driver.released.resolve();
    await tick();
    assert.equal(host.snapshot().session.state, 'Idle');
  }

  // Reading an already selected shared member precedes a mode-only switch.
  // An older read must never replace a user write or cross a revision boundary.
  for (const race of ['none', 'selection', 'revision', 'replacing', 'dedicated']) {
    const page = deferred();
    const replacement = deferred();
    const { host, endpoint, driver } = hostFixture({ ports: {
      nodes: { listGroups: () => page.promise, selectNode: async () => {} },
      mode: { setMode: async () => {} },
      // A generated selector has a first member for core initialization only.
      globalSelectorTag: scope => scope === 'shared' && race === 'dedicated' ? '' : 'Proxy'
    } });
    const policy = { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' };
    let previous;
    driver.reload = async (_ref, _cancel, _policy, current) => {
      previous = current;
      if (race === 'replacing') await replacement.promise;
      return current ? 'unchanged' : 'applied';
    };
    host.open();
    endpoint.connect(1);
    endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF, policy } }));
    await tick();
    endpoint.frame(1, request(3, 'groups', { groups: { offset: 0, limit: 16 } }));
    if (race === 'selection') endpoint.frame(1, request(4, 'select', { select: { groupId: 'Proxy', nodeId: 'B' } }));
    if (race === 'revision' || race === 'replacing') endpoint.frame(1, request(4, 'reload', {
      reload: { op: OTHER, profileRef: 'prof-b:r1', policy }
    }));
    await tick();
    page.resolve({ groups: [{ id: 'Proxy', type: 'selector', selectable: true, selected: 'A',
      members: [{ id: 'A', type: 'vless', delayMs: null }] }], hasMore: false, nextOffset: 0 });
    await tick();
    if (race === 'replacing') {
      replacement.resolve();
      await tick();
      assert.equal(host.snapshot().session.operationId, OTHER);
    }
    if (race === 'none') {
      endpoint.frame(1, request(5, 'set_mode', { mode: { mode: 'global' } }));
      await tick();
      endpoint.frame(1, request(6, 'reload', { reload: { op: OTHER, profileRef: REF,
        policy: { ...policy, routingMode: 'global', globalOutbound: 'A', appProxyMode: 'all' } } }));
      await tick();
      assert.equal(previous.globalOutbound, 'A');
    }
    assert.equal(host.snapshot().policy.globalOutbound, race === 'none' ? 'A' : race === 'selection' ? 'B' : '');
    endpoint.frame(1, request(7, 'stop'));
    driver.released.resolve();
    await tick();
  }

  // A reload must drain earlier writes before changing the profile under their replies.
  for (const outcome of ['success', 'mode-first', 'failure', 'stop', 'timeout']) {
    const select = deferred();
    const mode = deferred();
    const { host, endpoint, driver } = hostFixture({ ports: {
      nodes: { selectNode: () => select.promise },
      mode: { setMode: () => mode.promise },
      globalSelectorTag: () => 'Proxy'
    } });
    let reloads = 0;
    driver.reload = async () => { reloads++; return 'applied'; };
    host.open();
    endpoint.connect(1);
    const policy = { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'A0' };
    endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF, policy } }));
    await tick();
    endpoint.frame(1, request(3, 'select', { select: { groupId: 'Proxy', nodeId: 'A1' } }));
    endpoint.frame(1, request(4, 'set_mode', { mode: { mode: 'direct' } }));
    const next = { ...policy, globalOutbound: 'B0' };
    endpoint.frame(1, request(5, 'reload', { reload: { op: OTHER, profileRef: 'prof-b:r1', policy: next } }));
    await tick();
    assert.equal(reloads, 0);
    if (outcome === 'timeout') {
      await sleep(1100);
      assert.equal(endpoint.last(1).error, 'busy');
      assert.equal(host.snapshot().profileRef, REF);
      assert.equal(reloads, 0);
      endpoint.frame(1, request(7, 'reload', { reload: { op: OTHER, profileRef: 'prof-b:r1', policy: next } }));
    }
    if (outcome === 'stop') {
      endpoint.frame(1, request(6, 'stop'));
      await tick();
      assert.equal(driver.releases, 1);
      assert.equal(endpoint.sent.find(entry => entry.response.id === 5).response.error, 'ending');
    }
    if (outcome === 'mode-first') mode.resolve();
    else if (outcome === 'failure') select.reject(Error('core_error'));
    else select.resolve();
    await tick();
    assert.equal(reloads, 0);
    if (outcome === 'mode-first') select.resolve();
    else mode.resolve();
    await tick();
    const reply = id => endpoint.sent.find(entry => entry.response.id === id).response;
    assert.equal(reply(outcome === 'timeout' ? 7 : 5).ok, outcome !== 'stop');
    if (outcome !== 'stop') {
      assert.equal(reply(3).ok, outcome !== 'failure');
      assert.equal(reply(4).ok, true);
      assert.equal(reloads, 1);
      assert.equal(host.snapshot().profileRef, 'prof-b:r1');
      assert.deepEqual(host.snapshot().policy, next);
      endpoint.frame(1, request(6, 'stop'));
    } else {
      assert.equal(reloads, 0);
      assert.equal(reply(3).ok, false);
      assert.equal(reply(4).ok, false);
    }
    driver.released.resolve();
    await tick();
  }

  {
    // A cached epoch (or one learned from a refused hello) is not a handshake.
    const f = hostFixture();
    f.host.open();
    const start = request(2, 'start', { start: { op: OP, profileRef: REF } });
    f.endpoint.accept(1);
    f.endpoint.frame(1, start);
    assert.equal(f.created.length, 0, 'start bypassed core handshake');
    assert.equal(f.endpoint.last(1).error, 'hello_required');
    f.endpoint.accept(2);
    f.endpoint.frame(2, request(1, 'hello', { rev: REV + '/foreign' }));
    assert.equal(f.endpoint.last(2).error, 'revision_mismatch'); // rejects: no revision check
    f.endpoint.frame(2, request(3, 'hello'));
    f.endpoint.frame(2, start);
    assert.equal(f.created.length, 0, 'queued frames reopened refused client');
    f.endpoint.accept(3);
    f.endpoint.frame(3, request(4, 'hello'));
    f.endpoint.frame(3, request(5, 'stop'));
    await sleep(20);
  }
  {
    // Probe failures and a recovered interface must cancel a pending stop, even with fast requests.
    const cases = ['recover', 'unknown', 'throw', 'persistent', 'traffic', 'manual'];
    await Promise.all(cases.map(async scenario => {
      const events = [];
      let state = 'up';
      const f = hostFixture({ ports: {
        record: kind => events.push(kind),
        trafficIntervalMs: 20,
        tunnelState() {
          if (state === 'throw') throw new Error('probe failed');
          return state;
        }
      } });
      f.host.open();
      f.endpoint.connect(1);
      f.endpoint.frame(1, request(1, 'start', { start: { op: OP, profileRef: REF } }));
      await tick();
      assert.equal(f.host.snapshot().session.state, 'Connected');
      state = 'down';
      if (scenario === 'traffic') {
        f.endpoint.frame(1, request(2, 'subscribe', { subscribe: { state: true, traffic: true } }));
      } else {
        f.endpoint.accept(2);
        f.endpoint.frame(2, request(1, 'hello'));
        state = scenario === 'recover' ? 'up' : scenario === 'persistent' ? 'missing' : scenario;
        if (scenario === 'manual') {
          f.endpoint.frame(1, request(2, 'stop'));
        } else {
          f.endpoint.frame(2, request(2, 'snapshot'));
        }
      }
      await tick();
      assert.equal(f.driver.releases, scenario === 'manual' ? 1 : 0);
      await sleep(1200);
      const shouldStop = ['manual', 'persistent', 'traffic'].includes(scenario);
      assert.equal(f.driver.releases, shouldStop ? 1 : 0, scenario);
      if (!shouldStop) f.endpoint.frame(1, request(3, 'stop'));
      f.driver.released.resolve();
      if (!shouldStop || scenario === 'manual') await f.endpoint.consumeStop(1);
      await sleep(35);
      assert.equal(f.driver.releases, 1);
      assert.equal(f.exits.length, 1);
      assert.deepEqual(events.slice(-3), ['release_started', 'release_done', 'exit_requested']);
      assert.equal(events.filter(k => k === 'tunnel_lost').length, shouldStop && scenario !== 'manual' ? 1 : 0);
      assert.equal(events.filter(k => k === 'tunnel_down').length, 1);
      if (scenario === 'throw') assert.ok(events.includes('tunnel_unknown'));
      if (scenario === 'recover') assert.deepEqual(events.slice(0, 3), ['tunnel_up', 'tunnel_down', 'tunnel_up']);
    }));
  }
  {
    const events = [];
    const f = hostFixture({ ports: { record: kind => events.push(kind) } });
    f.host.open();
    f.endpoint.connect(1);
    f.endpoint.frame(1, request(1, 'start', { start: { op: OP, profileRef: REF } }));
    await tick();
    f.endpoint.frame(1, request(2, 'stop'));
    f.driver.released.reject(new Error('private'));
    await f.endpoint.consumeStop(1);
    await sleep(40);
    assert.deepEqual(events, ['release_started', 'cleanup_failed', 'exit_requested']);
  }
  {
    // hello: revision equality, epoch and snapshot; everything else needs the epoch.
    const f = hostFixture();
    f.host.open(); f.endpoint.accept(1);
    f.endpoint.frame(1, request(1, 'hello'));
    const hello = f.endpoint.last(1);
    assert.equal(hello.ok, true); assert.equal(hello.epoch, EPOCH); assert.equal(hello.rev, REV);
    assert.deepEqual(hello.snapshot, { phase: 'waiting', session: { operationId: '', state: 'Idle', error: 'none' }, reason: '' });
    f.endpoint.frame(1, { ...request(2, 'snapshot'), epoch: OTHER });
    assert.equal(f.endpoint.last(1).error, 'stale_epoch'); // rejects: no epoch check
    assert.ok(!f.endpoint.events.some(event => event.startsWith('close:1')));
    f.endpoint.accept(2);
    f.endpoint.frame(2, { ...request(1, 'hello'), rev: 'other' });
    assert.equal(f.endpoint.last(2).error, 'revision_mismatch');
    assert.ok(f.endpoint.events.includes('close:2:revision_mismatch'));
    f.endpoint.connect(3);
    f.endpoint.frame(3, '{"v":2,"id":1,"m":"start","epoch":"' + EPOCH + '","start":{"op":"x","profileRef":"r"}}');
    assert.equal(f.endpoint.last(3).error, 'invalid_request');
    assert.ok(f.endpoint.events.includes('close:3:invalid_request'));
    f.endpoint.frame(9, request(1, 'snapshot'));
    assert.ok(f.endpoint.events.includes('close:9:unknown_client'));
    assert.equal(f.created.length, 0);
    f.endpoint.frame(1, request(3, 'stop'));
    await sleep(20);
  }
  {
    // Idle bound: no start ends the Extension: clients closed, endpoint stopped, then platform exit.
    const f = hostFixture({ idleMs: 30 });
    f.host.open(); f.endpoint.connect(1);
    await sleep(80);
    assert.equal(f.exits.length, 1);
    const order = f.endpoint.events.filter(e => e.startsWith('close') || e === 'stop' || e === 'platform-exit');
    assert.deepEqual(order, ['close:1:service_ending', 'stop', 'platform-exit']); // rejects: exit before closing clients and the endpoint
    assert.equal(f.host.snapshot().phase, 'ending');
    f.endpoint.accept(2); // a late client is closed, never served
    assert.ok(f.endpoint.events.includes('close:2:service_ending'));
  }
  {
    // A start cancels the idle bound; one session per process; repeats are idempotent.
    const f = hostFixture({ idleMs: 30 });
    f.host.open(); f.endpoint.accept(1); f.endpoint.frame(1, request(1, 'hello'));
    f.endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF } }));
    const started = f.endpoint.last(1);
    assert.equal(started.ok, true); assert.equal(started.snapshot.phase, 'session');
    assert.equal(started.snapshot.session.operationId, OP);
    await sleep(60);
    assert.equal(f.exits.length, 0);
    assert.equal(f.host.snapshot().session.state, 'Connected');
    f.endpoint.frame(1, request(3, 'start', { start: { op: OP, profileRef: REF } }));
    assert.equal(f.endpoint.last(1).ok, true);
    f.endpoint.frame(1, request(4, 'start', { start: { op: OTHER, profileRef: REF } }));
    assert.equal(f.endpoint.last(1).error, 'busy'); // rejects: second session in one process
    assert.equal(f.created.length, 1); assert.deepEqual(f.driver.starts, [REF]);
    // Stop: the reply carries the terminal snapshot and is sent before any client is closed.
    f.endpoint.frame(1, request(5, 'stop'));
    f.endpoint.frame(1, request(6, 'stop'));
    assert.equal(f.endpoint.last(1).error, 'already_stopping');
    f.driver.released.resolve();
    await f.endpoint.consumeStop(1);
    await sleep(40);
    const stopReply = f.endpoint.sent.find(item => item.response.id === 5).response;
    assert.equal(stopReply.ok, true);
    assert.equal(stopReply.snapshot.session.state, 'Idle');
    assert.equal(stopReply.snapshot.phase, 'ending'); // the client learns the Extension is ending
    assert.ok(f.endpoint.events.lastIndexOf('send:1') < f.endpoint.events.indexOf('peer-close:1'));
    assert.equal(f.exits.length, 1);
    assert.deepEqual(f.endpoint.events.slice(-2), ['stop', 'platform-exit']);
    // The released process never hosts another session, even for a new op.
    f.endpoint.accept(2);
    assert.ok(f.endpoint.events.includes('close:2:service_ending'));
    assert.equal(f.created.length, 1);
  }
  {
    // Stop before start ends the waiting Extension; a later start is refused.
    const f = hostFixture();
    f.host.open(); f.endpoint.autoClose = false;
    f.endpoint.accept(1); f.endpoint.frame(1, request(1, 'hello'));
    f.endpoint.frame(1, request(2, 'stop'));
    assert.equal(f.endpoint.last(1).snapshot.phase, 'ending');
    f.endpoint.frame(1, request(3, 'start', { start: { op: OP, profileRef: REF } }));
    assert.equal(f.endpoint.last(1).error, 'ending');
    // closed events never arrive: the flush bound still lets the Extension end.
    await sleep(300);
    assert.equal(f.exits.length, 1);
    assert.equal(f.created.length, 0);
  }
  {
    // A stop past its deadline replies Stopping and keeps the Extension running until release.
    const events = [];
    const f = hostFixture({ stopTimeoutMs: 20, ports: { record: kind => events.push(kind) } });
    f.host.open(); f.endpoint.accept(1); f.endpoint.frame(1, request(1, 'hello'));
    f.endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF } }));
    await tick();
    f.endpoint.frame(1, request(3, 'stop'));
    await sleep(50);
    assert.equal(f.endpoint.last(1).snapshot.session.state, 'Stopping');
    assert.equal(f.endpoint.last(1).snapshot.session.error, 'stop_timeout');
    assert.deepEqual(events, ['release_started', 'release_timeout']);
    assert.equal(f.exits.length, 0);
    // A repeated stop shares the coordinator's result (still Stopping); the snapshot shows progress.
    f.endpoint.frame(1, request(4, 'stop')); await tick();
    assert.equal(f.endpoint.sent.find(item => item.response.id === 4).response.snapshot.session.state, 'Stopping');
    f.driver.released.resolve(); await tick();
    f.endpoint.frame(1, request(5, 'snapshot'));
    assert.equal(f.endpoint.last(1).snapshot.session.state, 'Idle');
    await sleep(40);
    assert.equal(f.exits.length, 1);
  }
  {
    // The endpoint failing to open ends the Extension; the reason code reaches snapshots.
    const events = [];
    const f = hostFixture({ log: event => events.push(event) });
    f.endpoint.failOpen = true;
    f.host.open(); await sleep(20);
    assert.equal(f.exits.length, 1);
    assert.ok(events.includes('control endpoint failed to open'));
    assert.ok(!events.includes('control endpoint open'));
    f.factory.reason = 'profile_missing:dns.servers';
    assert.equal(f.host.snapshot().reason, 'profile_missing:dns.servers');
  }
  {
    // A platform exit failure is logged, not thrown into the event loop.
    const f = hostFixture({ idleMs: 10 });
    const logs = [];
    const host = new ExtensionHost(f.endpoint, f.factory, { end: async () => { throw new Error('denied'); } },
      { epoch: EPOCH, revision: REV, idleMs: 10, flushMs: 50 }, message => logs.push(message));
    host.open(); await sleep(60);
    assert.ok(logs.includes('platform stop of the extension failed'));
  }
  {
    // N5: a session that cannot be created, or never accepts its first operation, ends the Extension.
    for (const create of [() => { throw new Error('create'); },
      () => ({ start() { throw new Error('invalid_start'); }, snapshot: () => ({ operationId: '', state: 'Idle', error: 'none' }),
        extensionExit: () => 'running' })]) {
      const f = hostFixture();
      f.factory.create = create;
      f.host.open(); f.endpoint.accept(1); f.endpoint.frame(1, request(1, 'hello'));
      f.endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF } }));
      assert.equal(f.endpoint.last(1).ok, false);
      await sleep(60);
      assert.equal(f.exits.length, 1);
    }
  }
  assert.throws(() => new ExtensionHost(new FakeEndpoint(), {}, {}, { epoch: EPOCH, revision: REV, idleMs: 0, flushMs: 1 }),
    /invalid_host_options/);
  assert.throws(() => new ExtensionHost(new FakeEndpoint(), {}, {}, { epoch: EPOCH, revision: REV, idleMs: 100, flushMs: 1 },
    () => {}, { trafficIntervalMs: 0 }), /invalid_host_options/);

  // Assembly path: real session, driver and preparation; fake platform tunnel and native binding.
  function assembly(bodyText, nativeFails = false) {
    const endpoint = new FakeEndpoint();
    const calls = [];
    const binding = {
      config: undefined,
      sessionStart(fd, config, workDir) { calls.push(`native-start:${fd}`); this.config = config;
        return nativeFails ? Promise.reject(new Error('box')) : Promise.resolve(); },
      sessionCancel() { calls.push('native-cancel'); },
      async sessionStop() { calls.push('native-stop'); },
      async sessionDrain() { calls.push('native-drain'); },
      sessionSettle() { return true; }
    };
    const tunnelFactory = plan => ({
      plan,
      async open() { calls.push('vpn-create'); return 41; },
      async protect() {},
      async close() { calls.push('vpn-destroy'); }
    });
    const preparation = new ProfilePreparation({ async readBody() { calls.push('read'); return bodyText; } },
      { async workDir() { return '/files/profile-store/cores/sing-box/x'; } }, tunnelFactory, binding, 'com.example.self');
    const factory = { create: exit => new ExtensionSession(new ResourceSessionDriver(preparation), exit),
      failureReason: () => preparation.failureReason() };
    const host = new ExtensionHost(endpoint, factory, { end: async () => { calls.push('platform-exit'); } },
      { epoch: EPOCH, revision: REV, idleMs: 10000, flushMs: 100 });
    host.open(); endpoint.accept(1); endpoint.frame(1, request(1, 'hello'));
    return { host, endpoint, calls, binding };
  }
  const good = JSON.stringify({ dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
    outbounds: [{ type: 'direct', tag: 'direct' }] });
  {
    const a = assembly(good);
    a.endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF } }));
    await sleep(10);
    assert.equal(a.host.snapshot().session.state, 'Connected');
    assert.deepEqual(a.calls, ['read', 'vpn-create', 'native-start:41']);
    assert.equal(JSON.parse(a.binding.config).options.inbounds[0].type, 'tun');
    a.endpoint.frame(1, request(3, 'stop'));
    await a.endpoint.consumeStop(1);
    await sleep(40);
    assert.equal(a.endpoint.sent.find(item => item.response.id === 3).response.snapshot.session.state, 'Idle');
    assert.deepEqual(a.calls, ['read', 'vpn-create', 'native-start:41', 'native-cancel', 'native-stop', 'native-drain',
      'vpn-destroy', 'platform-exit']);
  }
  {
    // A refused profile never creates a VPN: Idle with start_failed and a reason, then the Extension ends.
    const a = assembly(JSON.stringify({ outbounds: [] }));
    a.endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF } }));
    await sleep(40);
    const snapshot = a.host.snapshot();
    assert.equal(snapshot.session.state, 'Idle'); assert.equal(snapshot.session.error, 'start_failed');
    assert.equal(snapshot.reason, 'profile_missing:dns.servers');
    assert.deepEqual(a.calls, ['read', 'platform-exit']);
  }
  {
    // Core start failure: the VPN created for it is destroyed before the Extension ends.
    const a = assembly(good, true);
    a.endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF } }));
    await sleep(40);
    assert.equal(a.host.snapshot().reason, 'core_start_failed');
    assert.deepEqual(a.calls.filter(c => c === 'vpn-create' || c === 'vpn-destroy' || c === 'platform-exit'),
      ['vpn-create', 'vpn-destroy', 'platform-exit']);
  }
  {
    // Subscribe/unsubscribe, coalesced state events, slow subscriber drop, 1 Hz traffic sampling, and logs pull.
    const endpoint = new FakeEndpoint();
    const driver = driverFixture();
    let sampleCount = 0;
    let nowMs = 10000;
    const rxValues = ['1000', '2500', '4000'];
    const txValues = ['500', '1200', '2000'];
    const factory = {
      create: exit => new ExtensionSession(driver, exit),
      failureReason: () => ''
    };
    const host = new ExtensionHost(endpoint, factory, { end: async () => {} },
      { epoch: EPOCH, revision: REV, idleMs: 10000, flushMs: 100 }, () => {}, {
        trafficIntervalMs: 15,
        clock: () => nowMs,
        traffic: {
          async sample() {
            const idx = Math.min(sampleCount, rxValues.length - 1);
            sampleCount++;
            nowMs += 1000;
            return { rxBytes: rxValues[idx], txBytes: txValues[idx] };
          }
        },
        logs: {
          pull(afterSeq, limit) {
            return parseLogPageJson(JSON.stringify({
              version: 1,
              nextSeq: afterSeq + 1,
              dropped: 0,
              entries: [{ seq: afterSeq + 1, tsMs: 1000, level: 'info', text: `limit=${limit}` }]
            }));
          }
        }
      });
    host.open();
    endpoint.connect(1);
    endpoint.connect(2);
    endpoint.frame(1, request(1, 'hello'));
    endpoint.frame(2, request(1, 'hello'));
    endpoint.frame(1, request(2, 'subscribe', { subscribe: { state: true, traffic: true } }));
    endpoint.frame(2, request(2, 'subscribe', { subscribe: { state: true, traffic: false } }));
    assert.equal(endpoint.last(1).ok, true);
    assert.deepEqual(endpoint.last(1).subscribed, { state: true, traffic: true });

    // Invalid subscribe/logs args are rejected as invalid_request.
    endpoint.accept(3);
    endpoint.frame(3, request(1, 'hello'));
    endpoint.frame(3, request(2, 'subscribe', { subscribe: { state: 'yes', traffic: false } }));
    assert.equal(endpoint.last(3).error, 'invalid_request');
    endpoint.accept(4);
    endpoint.frame(4, request(1, 'hello'));
    endpoint.frame(4, request(2, 'logs', { logs: { afterSeq: 0, limit: 65 } }));
    assert.equal(endpoint.last(4).error, 'invalid_request');

    // Logs pull works.
    endpoint.frame(1, request(3, 'logs', { logs: { afterSeq: 5, limit: 10 } }));
    assert.equal(endpoint.last(1).ok, true);
    assert.equal(endpoint.last(1).logs.nextSeq, 6);
    assert.equal(endpoint.last(1).logs.entries[0].text, 'limit=10');
    // A second UI client cannot restore records cleared through the first client's cursor.
    endpoint.frame(1, request(30, 'logs', { logs: { afterSeq: 6, limit: 1, clear: true } }));
    assert.equal(endpoint.last(1).logs.clearedThrough, 6);
    endpoint.frame(2, request(30, 'logs', { logs: { afterSeq: 0, limit: 10 } }));
    assert.equal(endpoint.last(2).logs.entries[0].seq, 7);
    assert.equal(endpoint.last(2).logs.dropped, 0);
    assert.equal(endpoint.last(2).logs.clearedThrough, 6);
    assert.equal(endpoint.last(2).logs.mode, undefined);
    factory.logMode = () => 'disabled';

    // Make client 2 fail on send (slow subscriber); client 1 must keep receiving events, and client 2 is removed.
    endpoint.failClients.add(2);
    endpoint.frame(1, request(4, 'start', { start: { op: OP, profileRef: REF } }));
    await sleep(60);
    endpoint.failClients.delete(2);
    const c1StateEvents = endpoint.pushed.filter(p => p.client === 1 && p.event.ev === 'state');
    const c1TrafficEvents = endpoint.pushed.filter(p => p.client === 1 && p.event.ev === 'traffic');
    assert(c1StateEvents.length >= 1);
    assert.equal(c1StateEvents.at(-1).event.snapshot.session.state, 'Connected');
    assert(c1TrafficEvents.length >= 2);
    assert.equal(c1TrafficEvents[0].event.traffic.rxBytes, '0');
    assert.equal(c1TrafficEvents[1].event.traffic.rxBytes, '1500');
    assert.equal(c1TrafficEvents[1].event.traffic.rxRateBps, '1500');
    assert.equal(c1TrafficEvents[1].event.traffic.available, true);
    endpoint.frame(1, request(31, 'logs', { logs: { afterSeq: 6, limit: 10 } }));
    const result = endpoint.last(1);
    assert.equal(result.logs.mode, 'disabled');
    assert.throws(() => parseResponse(JSON.stringify({ ...result, logs: { ...result.logs, mode: 'private' } })));

    // Unsubscribe stops traffic sampling.
    const samplesBeforeUnsub = sampleCount;
    endpoint.frame(1, request(5, 'unsubscribe'));
    assert.equal(endpoint.last(1).ok, true);
    await sleep(45);
    assert.equal(sampleCount, samplesBeforeUnsub);

    // Re-subscribe state and verify final 'ending' state event arrives before close, and client 2 stays removed.
    endpoint.frame(1, request(6, 'subscribe', { subscribe: { state: true, traffic: false } }));
    endpoint.frame(1, request(7, 'stop'));
    driver.released.resolve();
    await sleep(50);
    const finalStates = endpoint.pushed.filter(p => p.client === 1 && p.event.ev === 'state');
    assert.equal(finalStates.at(-1).event.snapshot.phase, 'ending');
    assert.equal(endpoint.pushed.filter(p => p.client === 2).length, 0);
    // Subscribe while ending (stop before start, before client closed) is refused.
    const f2 = hostFixture();
    f2.host.open();
    f2.endpoint.autoClose = false;
    f2.endpoint.connect(1);
    f2.endpoint.frame(1, request(1, 'hello'));
    f2.endpoint.frame(1, request(2, 'stop'));
    f2.endpoint.frame(1, request(3, 'subscribe', { subscribe: { state: true, traffic: false } }));
    assert.equal(f2.endpoint.last(1).ok, false); // rejects: host accepts subscribe while ending
    assert.equal(f2.endpoint.last(1).error, 'ending');
    await sleep(120);
  }
  {
    // N4: unsubscribe+resubscribe during in-flight traffic sample() does not emit stale sample or fork timer.
    const endpoint = new FakeEndpoint();
    const driver = driverFixture();
    const firstSample = deferred();
    let calls = 0;
    const rxSamples = ['1000', '5000', '5123'];
    const host = new ExtensionHost(endpoint, {
      create: exit => new ExtensionSession(driver, exit),
      failureReason: () => ''
    }, { end: async () => {} }, { epoch: EPOCH, revision: REV, idleMs: 10000, flushMs: 100 }, () => {}, {
      trafficIntervalMs: 10,
      traffic: {
        sample() {
          const idx = calls++;
          if (idx === 0) return firstSample.promise;
          const rx = rxSamples[Math.min(idx, rxSamples.length - 1)];
          return Promise.resolve({ rxBytes: rx, txBytes: '6000' });
        }
      },
      logs: {
        pull() { throw new Error('ring_error'); }
      }
    });
    host.open();
    endpoint.accept(1);
    endpoint.frame(1, request(1, 'hello'));
    endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF } }));
    endpoint.frame(1, request(3, 'subscribe', { subscribe: { state: false, traffic: true } }));
    await sleep(20);
    assert.equal(calls, 1);
    // Unsubscribe and re-subscribe while sample 1 is still pending.
    endpoint.frame(1, request(4, 'unsubscribe'));
    endpoint.frame(1, request(5, 'subscribe', { subscribe: { state: false, traffic: true } }));
    firstSample.resolve({ rxBytes: '1000', txBytes: '1000' });
    await sleep(45);
    const trafficEvents = endpoint.pushed.filter(p => p.event.ev === 'traffic');
    assert(trafficEvents.length >= 2);
    assert.equal(trafficEvents[0].event.traffic.rxBytes, '0');
    assert.equal(trafficEvents[1].event.traffic.rxBytes, '123');

    // logs.pull() throwing returns logs_unavailable.
    endpoint.frame(1, request(6, 'logs', { logs: { afterSeq: 0, limit: 10 } }));
    assert.equal(endpoint.last(1).ok, false);
    assert.equal(endpoint.last(1).error, 'logs_unavailable');

    endpoint.frame(1, request(7, 'stop'));
    driver.released.resolve();
    await sleep(30);
  }
  {
    // pp-box-2 runtime node groups, selection, and probe over ExtensionHost.
    const endpoint = new FakeEndpoint();
    const driver = driverFixture();
    const firstProbe = deferred();
    let selected = 'direct-a';
    let probeCalls = 0;
    const host = new ExtensionHost(endpoint, {
      create: exit => new ExtensionSession(driver, exit),
      failureReason: () => ''
    }, { end: async () => {} }, { epoch: EPOCH, revision: REV, idleMs: 10000, flushMs: 100 }, () => {}, {
      nodes: {
        async connectionCounts() { return { active: 2, closed: 1000, all: 1002 }; },
        async listGroups(offset, limit) {
          assert.equal(offset, 0);
          assert.equal(limit, 16);
          return {
            total: 1,
            offset: 0,
            hasMore: false,
            nextOffset: 1,
            groups: [{
              id: 'proxy',
              type: 'selector',
              selectable: true,
              selected: selected,
              members: [
                { id: 'direct-a', type: 'direct', delayMs: 25 },
                { id: 'direct-b', type: 'direct', delayMs: null }
              ]
            }]
          };
        },
        async selectNode(groupId, nodeId) {
          if (groupId !== 'proxy') { const e = new Error('group_not_found'); e.code = 'group_not_found'; throw e; }
          if (nodeId !== 'direct-a' && nodeId !== 'direct-b') { const e = new Error('node_not_found'); e.code = 'node_not_found'; throw e; }
          selected = nodeId;
        },
        async probe(args) {
          probeCalls++;
          if (probeCalls === 1) {
            await firstProbe.promise;
          }
          return { results: args.nodeIds.map(id => ({ id, ok: true, delayMs: 31 })) };
        }
      }
    });
    host.open();
    endpoint.accept(1);
    endpoint.frame(1, request(1, 'hello'));

    // Before start -> not_running.
    endpoint.frame(1, request(2, 'groups', { groups: { offset: 0, limit: 16 } }));
    await tick();
    assert.equal(endpoint.last(1).error, 'not_running'); // rejects: host allows node control while not Connected

    // Invalid args rejected.
    endpoint.accept(2);
    endpoint.frame(2, request(1, 'hello'));
    endpoint.frame(2, request(2, 'groups', { groups: { offset: 0, limit: 33 } }));
    assert.equal(endpoint.last(2).error, 'invalid_request');
    endpoint.accept(5);
    endpoint.frame(5, request(1, 'hello'));
    endpoint.frame(5, request(2, 'start', { start: { op: OP, profileRef: REF, policy: { routingMode: 'bad', dnsStrategy: 'profile', globalOutbound: '' } } }));
    assert.equal(endpoint.last(5).error, 'invalid_request');
    endpoint.accept(3);
    endpoint.frame(3, request(1, 'hello'));
    endpoint.frame(3, request(2, 'probe', { probe: { nodeIds: ['direct-a'], timeoutMs: 5000, url: 'http://example.com' } }));
    assert.equal(endpoint.last(3).error, 'invalid_request'); // rejects: probe URL accepts http or userinfo
    endpoint.accept(4);
    endpoint.frame(4, request(1, 'hello'));
    endpoint.frame(4, request(2, 'probe', { probe: { nodeIds: ['direct-a'], timeoutMs: 5000, url: 'https://user@example.com' } }));
    assert.equal(endpoint.last(4).error, 'invalid_request');

    // Start session -> groups, select, and probe succeed.
    endpoint.frame(1, request(3, 'start', { start: { op: OP, profileRef: REF } }));
    await tick();
    endpoint.frame(1, request(40, 'connections', { connections: { action: 'counts' } }));
    await tick();
    assert.deepEqual(endpoint.last(1).connectionCounts, { active: 2, closed: 1000, all: 1002 });
    assert.equal(endpoint.last(1).connections, undefined);
    endpoint.frame(1, request(4, 'groups', { groups: { offset: 0, limit: 16 } }));
    await tick();
    assert.equal(endpoint.last(1).ok, true);
    assert.equal(endpoint.last(1).groups.groups[0].selected, 'direct-a');

    endpoint.frame(1, request(5, 'select', { select: { groupId: 'proxy', nodeId: 'direct-b' } }));
    await tick();
    assert.equal(endpoint.last(1).ok, true);
    assert.equal(endpoint.last(1).snapshot.session.state, 'Connected');

    endpoint.frame(1, request(6, 'select', { select: { groupId: 'proxy', nodeId: 'missing' } }));
    await tick();
    assert.equal(endpoint.last(1).ok, false);
    assert.equal(endpoint.last(1).error, 'node_not_found');

    // Overlapping probe returns probe_busy.
    endpoint.frame(1, request(7, 'probe', { probe: { nodeIds: ['direct-a'], timeoutMs: 5000, url: 'https://example.com' } }));
    await tick();
    endpoint.frame(1, request(8, 'probe', { probe: { nodeIds: ['direct-b'], timeoutMs: 5000 } }));
    await tick();
    assert.equal(endpoint.last(1).ok, false); // rejects: host allows overlapping probes
    assert.equal(endpoint.last(1).error, 'probe_busy');
    firstProbe.resolve();
    await tick();
    const probeReply = endpoint.sent.find(item => item.response.id === 7).response;
    assert.equal(probeReply.ok, true);
    assert.equal(probeReply.probe.results[0].delayMs, 31);

    endpoint.autoClose = false;
    endpoint.frame(1, request(9, 'stop'));
    driver.released.resolve();
    await sleep(10);
    // Ending -> refused with ending.
    endpoint.frame(1, request(10, 'groups', { groups: { offset: 0, limit: 16 } }));
    await tick();
    assert.equal(endpoint.sent.find(item => item.response.id === 10).response.error, 'ending');
    await sleep(120);
  }

  // 10. Hot clash_mode IPC (get_mode / set_mode) and startup mode sync.
  {
    const endpoint = new FakeEndpoint();
    const driver = driverFixture();
    const factory = { create: exit => new ExtensionSession(driver, exit), failureReason: () => '' };
    const exit = { calls: 0, async end() { this.calls++; } };
    let currentMode = 'rule';
    const setModeCalls = [];
    const host = new ExtensionHost(endpoint, factory, exit, { epoch: EPOCH, revision: REV, idleMs: 200, flushMs: 50 }, () => {}, {
      trafficIntervalMs: 1000,
      mode: {
        async getMode() { return { current: currentMode, modes: ['rule', 'global', 'direct'] }; },
        async setMode(mode) {
          setModeCalls.push(mode);
          if (['rule', 'global', 'direct'].indexOf(mode) < 0) {
            throw new Error('mode_not_found');
          }
          currentMode = mode;
        }
      }
    });
    host.open();
    endpoint.accept(1);
    endpoint.frame(1, request(1, 'hello'));

    // Mode control refused before Connected.
    endpoint.frame(1, request(2, 'get_mode'));
    await tick();
    assert.equal(endpoint.last(1).error, 'not_running'); // rejects: host allows mode control while not Connected

    // Unsafe mode name rejected by protocol (separate client since invalid_request closes the peer).
    endpoint.accept(2);
    endpoint.frame(2, request(1, 'hello'));
    endpoint.frame(2, request(2, 'set_mode', { mode: { mode: 'bad mode!' } }));
    assert.equal(endpoint.last(2).error, 'invalid_request');

    // Start forwards policy to driver.start instead of fire-and-forget setMode on Connected.
    let startedPolicy;
    const origStart = driver.start.bind(driver);
    driver.start = async (ref, token, policy) => { startedPolicy = policy; return origStart(ref, token, policy); };
    endpoint.frame(1, request(4, 'start', { start: { op: OP, profileRef: REF, policy: { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' } } }));
    await sleep(15);
    assert.deepEqual(setModeCalls, []);
    assert.deepEqual(startedPolicy, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' });

    endpoint.frame(1, request(5, 'get_mode'));
    await sleep(15);
    const getModeReply = endpoint.sent.find(item => item.response.id === 5);
    assert.ok(getModeReply && getModeReply.response.ok);
    assert.equal(getModeReply.response.modeState.current, 'rule');

    endpoint.frame(1, request(6, 'set_mode', { mode: { mode: 'direct' } }));
    await sleep(15);
    const setModeReply = endpoint.sent.find(item => item.response.id === 6);
    assert.ok(setModeReply && setModeReply.response.ok);
    assert.equal(currentMode, 'direct');

    endpoint.autoClose = false;
    endpoint.frame(1, request(8, 'stop'));
    driver.released.resolve();
    await sleep(80);
    assert.equal(exit.calls, 1);
  }
  for (const outcome of ['applied', 'invalid_config', 'stop', 'reset-first']) {
    const reload = deferred();
    const reset = deferred();
    const resets = [];
    let changed, reloads = 0;
    const { host, endpoint, driver } = hostFixture({ ports: {
      networkDebounceMs: 5,
      network: {
        start(cb) { changed = cb; }, stop() {},
        async refresh() {
          resets.push(host.snapshot().session.operationId);
          if (outcome === 'reset-first' && resets.length === 1) await reset.promise;
          return true;
        }
      }
    } });
    driver.reload = () => { reloads++; return reload.promise; };
    host.open();
    endpoint.connect(1);
    endpoint.frame(1, request(1, 'start', { start: { op: OP, profileRef: REF } }));
    await tick();
    if (outcome === 'reset-first') {
      changed();
      await sleep(20);
      assert.deepEqual(resets, [OP]);
    }
    endpoint.frame(1, request(2, 'reload', { reload: { op: OTHER, profileRef: REF } }));
    if (outcome === 'reset-first') {
      await tick();
      assert.equal(reloads, 0, 'reload must drain an earlier native reset');
      changed();
      await sleep(20);
      reset.resolve();
      await tick();
    }
    assert.equal(reloads, 1);
    changed();
    changed();
    await sleep(20);
    assert.deepEqual(resets, outcome === 'reset-first' ? [OP] : [], 'no reset while native reload owns the core');
    if (outcome === 'stop') endpoint.frame(1, request(3, 'stop'));
    if (outcome === 'invalid_config') reload.reject(new Error(outcome));
    else reload.resolve('applied');
    await sleep(20);
    const reply = endpoint.sent.find(item => item.response.id === 2).response;
    assert.equal(reply.ok, outcome !== 'invalid_config' && outcome !== 'stop');
    const expected = outcome === 'invalid_config' ? [OP] : outcome === 'stop' ? [] :
      outcome === 'reset-first' ? [OP, OTHER] : [OTHER];
    assert.deepEqual(resets, expected, outcome);
    if (outcome !== 'stop') endpoint.frame(1, request(3, 'stop'));
    driver.released.resolve();
    await tick();
  }
  {
    // Start forwards globalOutbound policy to driver.start and blocks concurrent set_mode/select while reloading.
    const endpoint = new FakeEndpoint();
    let reloadGate = null;
    const startedPolicies = [];
    const baseDriver = driverFixture();
    const driver = {
      ...baseDriver,
      async start(ref, token, policy) { startedPolicies.push(policy); return baseDriver.start(ref, token, policy); },
      async reload() { if (reloadGate) await reloadGate.promise; return 'applied'; }
    };
    const factory = { create: exit => new ExtensionSession(driver, exit), failureReason: () => '' };
    const exit = { calls: 0, async end() { this.calls++; } };
    const selectCalls = [];
    const modeCalls = [];
    const host = new ExtensionHost(endpoint, factory, exit, { epoch: EPOCH, revision: REV, idleMs: 10000, flushMs: 100 }, () => {}, {
        nodes: {
          listGroups: async () => ({ groups: [], total: 0 }),
          selectNode: async (g, n) => { selectCalls.push([g, n]); },
          probe: async () => ({ results: [] })
        },
        mode: {
          getMode: async () => ({ current: 'rule', modes: ['rule', 'global', 'direct'] }),
          setMode: async mode => { modeCalls.push(mode); }
        },
        globalSelectorTag: () => '__pp_global__'
      });
    host.open(); endpoint.accept(1); endpoint.frame(1, request(1, 'hello'));
    endpoint.frame(1, request(2, 'start', {
      start: { op: OP, profileRef: REF, policy: { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'backup' } }
    }));
    await sleep(20);
    assert.deepEqual(selectCalls, []);
    assert.deepEqual(startedPolicies, [{ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'backup' }]);

    reloadGate = deferred();
    const OP_RELOAD = '33333333-3333-4333-8333-333333333333';
    endpoint.frame(1, request(3, 'reload', { reload: { op: OP_RELOAD, profileRef: 'prof-2:r1' } }));
    await tick();
    endpoint.frame(1, request(4, 'set_mode', { mode: { mode: 'direct' } }));
    endpoint.frame(1, request(5, 'select', { select: { groupId: '__pp_global__', nodeId: 'backup' } }));
    await tick();
    assert.equal(endpoint.sent.find(item => item.response.id === 4).response.error, 'busy');
    assert.equal(endpoint.sent.find(item => item.response.id === 5).response.error, 'busy');
    assert.deepEqual(modeCalls, []);
    assert.deepEqual(selectCalls, []);
    reloadGate.resolve();
    await sleep(15);
    assert.equal(endpoint.sent.find(item => item.response.id === 3).response.ok, true);

    endpoint.autoClose = false;
    endpoint.frame(1, request(6, 'stop'));
    driver.released.resolve();
    await sleep(40);
  }
  {
    // In-session reload happy path, non-destructive failure, and one-shot screen-off cleanup.
    const endpoint = new FakeEndpoint();
    let reloadError = null;
    const reloadCalls = [];
    const driver = {
      ...driverFixture(),
      async reload(profileRef, _cancellation, policy) {
        reloadCalls.push([profileRef, policy]);
        if (reloadError) {
          throw reloadError;
        }
        return 'applied';
      }
    };
    const factory = { create: exit => new ExtensionSession(driver, exit), failureReason: () => '' };
    const exit = { calls: 0, async end() { this.calls++; } };
    let screenOffCb, screenStopped = 0;
    let cleanups = 0;
    const host = new ExtensionHost(endpoint, factory, exit, { epoch: EPOCH, revision: REV, idleMs: 10000, flushMs: 100 }, () => {}, {
      screen: {
        start(onOff) { assert.equal(arguments.length, 1); screenOffCb = onOff; },
        stop() { screenStopped++; }
      },
      closeIdleConnections: async () => {
        if (++cleanups === 1) throw new Error('cleanup_failed');
      }
    });
    host.open(); endpoint.accept(1); endpoint.frame(1, request(1, 'hello'));
    endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: REF } }));
    await sleep(20);

    // Failure is best effort. The next screen-off works without a wake event.
    assert.equal(cleanups, 0);
    screenOffCb();
    await tick();
    assert.equal(cleanups, 1);
    screenOffCb();
    await tick();
    assert.equal(cleanups, 2);

    // Non-destructive reload failure preserves Connected and previous operationId.
    const OP2 = '22222222-2222-4222-8222-222222222222';
    reloadError = new Error('invalid_config');
    endpoint.frame(1, request(3, 'reload', { reload: { op: OP2, profileRef: REF } }));
    await sleep(15);
    const badReloadReply = endpoint.sent.find(item => item.response.id === 3);
    assert.ok(badReloadReply && !badReloadReply.response.ok);
    assert.equal(badReloadReply.response.error, 'invalid_config');
    assert.equal(badReloadReply.response.change, undefined);
    assert.equal(badReloadReply.response.snapshot.session.state, 'Connected');
    assert.equal(badReloadReply.response.snapshot.session.operationId, OP);

    // Valid reload updates operationId without ending Extension.
    reloadError = null;
    endpoint.frame(1, request(4, 'reload', { reload: { op: OP2, profileRef: 'prof-2:r1' } }));
    await sleep(15);
    const okReloadReply = endpoint.sent.find(item => item.response.id === 4);
    assert.ok(okReloadReply && okReloadReply.response.ok);
    assert.equal(okReloadReply.response.snapshot.session.operationId, OP2);
    assert.equal(exit.calls, 0);

    // Repeating current reload op is idempotent; start op or stale reload op is rejected; start cannot use reload op.
    const countBefore = reloadCalls.length;
    endpoint.frame(1, request(5, 'reload', { reload: { op: OP2, profileRef: 'prof-2:r1' } }));
    await sleep(10);
    assert.equal(endpoint.sent.find(item => item.response.id === 5).response.ok, true);
    assert.equal(reloadCalls.length, countBefore);
    endpoint.frame(1, request(6, 'reload', { reload: { op: OP, profileRef: REF } }));
    await sleep(10);
    assert.equal(endpoint.sent.find(item => item.response.id === 6).response.error, 'busy');
    endpoint.frame(1, request(7, 'start', { start: { op: OP2, profileRef: REF } }));
    assert.equal(endpoint.sent.find(item => item.response.id === 7).response.error, 'busy');

    endpoint.autoClose = false;
    endpoint.frame(1, request(8, 'stop'));
    driver.released.resolve();
    await sleep(1);
    // Post-release microtask/timer window refuses start with ending.
    endpoint.frame(1, request(9, 'start', { start: { op: OP, profileRef: REF } }));
    const postReleaseStart = endpoint.sent.find(item => item.response.id === 9);
    assert.ok(postReleaseStart && !postReleaseStart.response.ok);
    assert.equal(postReleaseStart.response.error, 'ending');
    await sleep(40);
    assert.ok(screenStopped >= 1);
    screenOffCb();
    await tick();
    assert.equal(cleanups, 2, 'no replay on reload or late cleanup after stop');
  }
  {
    // ServiceSnapshot carries authoritative profileRef and effective policy (omitted in waiting),
    // updates atomically on reload/set_mode/global select, and triggers coalesced state events.
    assert.throws(() => parseResponse(JSON.stringify({
      v: 2, id: 1, ok: true, epoch: EPOCH,
      snapshot: { phase: 'session', session: { operationId: OP, state: 'Connected', error: 'none' }, reason: '', profileRef: '../bad' }
    })), /invalid_response/);
    assert.throws(() => parseResponse(JSON.stringify({
      v: 2, id: 1, ok: true, epoch: EPOCH,
      snapshot: {
        phase: 'session', session: { operationId: OP, state: 'Connected', error: 'none' }, reason: '',
        policy: { routingMode: 'invalid', dnsStrategy: 'profile', globalOutbound: '' }
      }
    })), /invalid_response/);

    const endpoint = new FakeEndpoint();
    let reloadErr = null;
    const baseDriver = driverFixture();
    const driver = {
      ...baseDriver,
      async reload() { if (reloadErr) throw reloadErr; return 'applied'; }
    };
    const factory = { create: exit => new ExtensionSession(driver, exit), failureReason: () => '' };
    const exit = { calls: 0, async end() { this.calls++; } };
    const host = new ExtensionHost(endpoint, factory, exit, { epoch: EPOCH, revision: REV, idleMs: 10000, flushMs: 100 }, () => {}, {
      nodes: {
        listGroups: async () => ({ groups: [], total: 0 }),
        selectNode: async () => {},
        probe: async () => ({ results: [] })
      },
      mode: {
        getMode: async () => ({ current: 'rule', modes: ['rule', 'global', 'direct'] }),
        setMode: async () => {}
      },
      globalSelectorTag: () => '__pp_global__'
    });
    host.open(); endpoint.accept(1); endpoint.frame(1, request(1, 'hello'));
    const waitingSnap = endpoint.sent.find(item => item.response && item.response.id === 1).response.snapshot;
    assert.equal(waitingSnap.phase, 'waiting');
    assert.equal(waitingSnap.profileRef, undefined);
    assert.equal(waitingSnap.policy, undefined);

    endpoint.frame(1, request(2, 'subscribe', { subscribe: { state: true, traffic: false } }));
    const initPolicy = { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: 'n1' };
    endpoint.frame(1, request(3, 'start', { start: { op: OP, profileRef: 'prof-1:r1', policy: initPolicy } }));
    await sleep(20);
    const startSnap = endpoint.sent.find(item => item.response && item.response.id === 3).response.snapshot;
    assert.equal(startSnap.profileRef, 'prof-1:r1');
    assert.deepEqual(startSnap.policy, initPolicy);

    // A rejected policy on the current revision preserves the live policy.
    const OP2 = '22222222-2222-4222-8222-222222222222';
    reloadErr = new Error('invalid_config');
    endpoint.frame(1, request(4, 'reload', { reload: { op: OP2, profileRef: 'prof-1:r1', policy: { routingMode: 'global', dnsStrategy: 'ipv4_only', globalOutbound: 'n2' } } }));
    await sleep(15);
    const failedSnap = endpoint.sent.find(item => item.response && item.response.id === 4).response.snapshot;
    assert.equal(failedSnap.profileRef, 'prof-1:r1');
    assert.deepEqual(failedSnap.policy, initPolicy);

    // Successful reload updates profileRef and policy and emits a state event.
    reloadErr = null;
    const nextPolicy = { routingMode: 'global', dnsStrategy: 'ipv4_only', globalOutbound: 'n2' };
    endpoint.frame(1, request(5, 'reload', { reload: { op: OP2, profileRef: 'prof-2:r1', policy: nextPolicy } }));
    await sleep(15);
    const okSnap = endpoint.sent.find(item => item.response && item.response.id === 5).response.snapshot;
    assert.equal(okSnap.profileRef, 'prof-2:r1');
    assert.deepEqual(okSnap.policy, nextPolicy);

    // Confirmed set_mode and global select update effective policy and emit state events.
    endpoint.frame(1, request(6, 'set_mode', { mode: { mode: 'direct' } }));
    await sleep(15);
    assert.deepEqual(host.snapshot().policy, { routingMode: 'direct', dnsStrategy: 'ipv4_only', globalOutbound: 'n2' });
    endpoint.frame(1, request(7, 'select', { select: { groupId: '__pp_global__', nodeId: 'n3' } }));
    await sleep(15);
    const selectSnap = endpoint.sent.find(item => item.response && item.response.id === 7).response.snapshot;
    assert.deepEqual(selectSnap.policy, { routingMode: 'direct', dnsStrategy: 'ipv4_only', globalOutbound: 'n3' });

    const stateEvents = endpoint.pushed.filter(item => item.event && item.event.ev === 'state').map(item => parseEvent(JSON.stringify(item.event)));
    assert.ok(stateEvents.some(e => e.snapshot.profileRef === 'prof-2:r1' && e.snapshot.policy.globalOutbound === 'n2'));
    assert.ok(stateEvents.some(e => e.snapshot.policy && e.snapshot.policy.routingMode === 'direct'));
    assert.ok(stateEvents.some(e => e.snapshot.policy && e.snapshot.policy.globalOutbound === 'n3'));

    endpoint.autoClose = false;
    endpoint.frame(1, request(8, 'stop'));
    driver.released.resolve();
    await sleep(40);
  }
  {
    // Per-client async cap returns 'busy' when saturated while 'stop' still succeeds immediately.
    const endpoint = new FakeEndpoint();
    const driver = driverFixture();
    const factory = { create: exit => new ExtensionSession(driver, exit), failureReason: () => '' };
    const exit = { calls: 0, async end() { this.calls++; } };
    const pendingGroups = [];
    const host = new ExtensionHost(endpoint, factory, exit, { epoch: EPOCH, revision: REV, idleMs: 10000, flushMs: 100 }, () => {}, {
      nodes: {
        listGroups: () => new Promise(resolve => { pendingGroups.push(() => resolve({ groups: [], total: 0 })); }),
        selectNode: async () => {},
        probe: async () => ({ results: [] })
      }
    });
    host.open(); endpoint.accept(1); endpoint.frame(1, request(1, 'hello'));
    endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: 'prof-1:r1' } }));
    await sleep(10);

    for (let id = 10; id < 14; id++) {
      endpoint.frame(1, request(id, 'groups', { groups: { offset: 0, limit: 10 } }));
    }
    assert.equal(pendingGroups.length, 4);

    endpoint.frame(1, request(14, 'groups', { groups: { offset: 0, limit: 10 } }));
    assert.equal(pendingGroups.length, 4);
    const busyResp = endpoint.sent.find(item => item.response && item.response.id === 14).response;
    assert.equal(busyResp.ok, false);
    assert.equal(busyResp.error, 'busy');

    endpoint.frame(1, request(15, 'stop'));
    driver.released.resolve();
    await sleep(10);
    const stopResp = endpoint.sent.find(item => item.response && item.response.id === 15).response;
    assert.equal(stopResp.ok, true);
    await endpoint.consumeStop(1);

    while (pendingGroups.length > 0) pendingGroups.shift()();
    await sleep(40);
    assert.equal(exit.calls, 1);
  }
  {
    // Concurrent reload is rejected with busy without clearing the active reload lock (including during an earlier network update).
    const endpoint = new FakeEndpoint();
    let reloadGate = null;
    let screenOff, cleanupCalls = 0;
    const cleanupGate = deferred();
    let changed;
    const networkGate = deferred();
    let reloadCount = 0;
    const selectCalls = [];
    const modeCalls = [];
    const baseDriver = driverFixture();
    const driver = {
      ...baseDriver,
      async reload() {
        reloadCount++;
        if (reloadGate) await reloadGate.promise;
        return 'applied';
      }
    };
    const factory = { create: exit => new ExtensionSession(driver, exit), failureReason: () => '' };
    const exit = { calls: 0, async end() { this.calls++; } };
    const host = new ExtensionHost(endpoint, factory, exit, { epoch: EPOCH, revision: REV, idleMs: 10000, flushMs: 100 }, () => {}, {
      nodes: {
        listGroups: async () => ({ groups: [], total: 0 }),
        selectNode: async (g, n) => { selectCalls.push([g, n]); },
        probe: async () => ({ results: [], cursor: 0, total: 0 }),
        connectionCounts: async () => ({ active: 0, closed: 0, total: 0, uploadBytes: 0, downloadBytes: 0 }),
        connections: async () => ({ rows: [], counts: { active: 0, closed: 0, total: 0, uploadBytes: 0, downloadBytes: 0 }, total: 0 })
      },
      mode: {
        getMode: async () => ({ current: 'rule', modes: ['rule', 'global', 'direct'] }),
        setMode: async (m) => { modeCalls.push(m); }
      },
      networkDebounceMs: 5,
      network: {
        start(cb) { changed = cb; },
        stop() {},
        async refresh() { await networkGate.promise; return true; }
      },
      screen: { start: off => { screenOff = off; }, stop: () => {} },
      closeIdleConnections: async () => { if (++cleanupCalls === 1) await cleanupGate.promise; }
    });
    host.open(); endpoint.accept(1); endpoint.frame(1, request(1, 'hello'));
    endpoint.frame(1, request(2, 'start', { start: { op: OP, profileRef: 'prof-1:r1' } }));
    await sleep(10);

    screenOff();
    screenOff(); // Drop overlapping events without scheduling a follow-up cleanup.
    await tick();
    assert.equal(cleanupCalls, 1);
    // Case A: Concurrent reload while Reload #1 is draining the network update.
    const replyOf = reqId => endpoint.sent.find(item => item.client === 1 && item.response.id === reqId)?.response;
    const OP_R1 = '33333333-3333-4333-8333-333333333331';
    const OP_R2 = '33333333-3333-4333-8333-333333333332';
    const OP_R3 = '33333333-3333-4333-8333-333333333333';
    changed();
    await sleep(15);
    reloadGate = deferred();
    endpoint.frame(1, request(3, 'reload', { reload: { op: OP_R1, profileRef: REF } }));
    await sleep(5);
    endpoint.frame(1, request(4, 'reload', { reload: { op: OP_R2, profileRef: REF } }));
    await sleep(5);
    const r4 = replyOf(4);
    assert.equal(r4.ok, false);
    assert.equal(r4.error, 'busy');

    assert.equal(reloadCount, 0);
    endpoint.frame(1, request(16, 'get_mode'));
    endpoint.frame(1, request(17, 'snapshot'));
    await tick();
    assert.equal(replyOf(16).error, 'busy'); // rejects: mode read enters a reloading core
    assert.equal(replyOf(17).snapshot.session.operationId, OP);
    // The earlier cleanup must finish too. New core work stays out until the replacement is complete.
    networkGate.resolve();
    await tick();
    assert.equal(reloadCount, 0, 'reload raced screen-off cleanup'); // rejects: reload skips idle cleanup
    cleanupGate.resolve();
    await tick();
    assert.equal(reloadCount, 1);
    endpoint.frame(1, request(5, 'reload', { reload: { op: OP_R3, profileRef: REF } }));
    await sleep(5);
    endpoint.frame(1, request(6, 'select', { select: { groupId: 'Proxy', nodeId: 'HK' } }));
    endpoint.frame(1, request(7, 'set_mode', { mode: { mode: 'global' } }));
    endpoint.frame(1, request(8, 'connections', { connections: { action: 'counts' } }));
    endpoint.frame(1, request(13, 'groups', { groups: { offset: 0, limit: 16 } }));
    endpoint.frame(1, request(14, 'get_mode'));
    endpoint.frame(1, request(15, 'probe', { probe: { nodeIds: ['direct-a'], timeoutMs: 5000 } }));
    await tick();
    for (const reqId of [5, 6, 7, 8, 13, 14, 15]) {
      const msg = replyOf(reqId);
      assert.equal(msg.ok, false, `req ${reqId} must fail with busy`);
      assert.equal(msg.error, 'busy', `req ${reqId} must fail with busy`);
    }
    assert.equal(reloadCount, 1);
    assert.deepEqual(selectCalls, []);
    assert.deepEqual(modeCalls, []);

    screenOff(); // No cleanup while reload owns the core.
    await tick();
    assert.equal(cleanupCalls, 1);

    // Release Reload #1 -> succeeds, and subsequent select / set_mode succeed.
    reloadGate.resolve();
    await sleep(15);
    assert.equal(replyOf(3).ok, true);
    assert.equal(cleanupCalls, 1);
    endpoint.frame(1, request(12, 'reload', { reload: { op: OP_R1, profileRef: REF } }));
    await sleep(10);
    assert.equal(replyOf(12).ok, true);
    assert.equal(cleanupCalls, 1);
    screenOff();
    await tick();
    assert.equal(cleanupCalls, 2);
    endpoint.frame(1, request(9, 'select', { select: { groupId: 'Proxy', nodeId: 'HK' } }));
    endpoint.frame(1, request(10, 'set_mode', { mode: { mode: 'global' } }));
    await sleep(10);
    assert.equal(replyOf(9).ok, true);
    assert.equal(replyOf(10).ok, true);
    assert.deepEqual(selectCalls, [['Proxy', 'HK']]);
    assert.deepEqual(modeCalls, ['global']);

    endpoint.frame(1, request(11, 'stop'));
    driver.released.resolve();
    await endpoint.consumeStop(1);
    await sleep(40);
    assert.equal(exit.calls, 1);
  }
  for (const scenario of ['clean', 'cleanup-failed', 'pending', 'send-failed', 'stale', 'refused']) {
    await checkStopBoundary(scenario);
  }
  {
    // A synchronous throw from endpoint.send inside scheduleStateEvent must not leak an
    // unhandled rejection or permanently latch stateScheduled.
    const endpoint = new FakeEndpoint();
    const origSend = endpoint.send.bind(endpoint);
    let failStateEvent = false;
    endpoint.send = (client, line) => {
      if (failStateEvent && line.includes('"ev":"state"')) {
        failStateEvent = false;
        throw new Error('send exploded');
      }
      return origSend(client, line);
    };
    const driver = driverFixture();
    const factory = { create: exit => new ExtensionSession(driver, exit), failureReason: () => '' };
    const exit = { calls: 0, async end() { this.calls++; } };
    const logs = [];
    const host = new ExtensionHost(endpoint, factory, exit, { epoch: EPOCH, revision: REV, idleMs: 10000, flushMs: 100 },
      (message, level) => logs.push([level, message]));
    const unhandled = [];
    const listener = reason => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    try {
      host.open();
      endpoint.accept(1);
      endpoint.frame(1, request(1, 'hello'));
      endpoint.frame(1, request(2, 'subscribe', { subscribe: { state: true, traffic: false } }));
      await tick();
      failStateEvent = true;
      endpoint.frame(1, request(3, 'start', { start: { op: OP, profileRef: REF } }));
      await sleep(20);
      assert.ok(logs.some(([level, message]) => level === 'warn' && message === 'state event flush failed'));
      // Subsequent state transition still broadcasts because stateScheduled reset before flushStateEvent().
      const before = endpoint.pushed.filter(item => item.event.ev === 'state').length;
      endpoint.frame(1, request(4, 'stop'));
      driver.released.resolve();
      await sleep(40);
      const after = endpoint.pushed.filter(item => item.event.ev === 'state').length;
      assert.ok(after > before);
      assert.deepEqual(unhandled, []);
    } finally {
      process.off('unhandledRejection', listener);
    }
  }
  await checkStopDelivery('afterReply'); // rejects: close stop caller immediately
  await checkStopDelivery('silent');
  await checkStopDelivery('early');
  await checkStopDelivery('afterReply', true); // rejects: close caller before session creation
  await checkStopDelivery('silent', true);
  await checkStopDelivery('early', true);
  console.log('PASS: Extension host protocol, UI stop outcomes, idle stop, one session and exit order with fakes; device NOT RUN here');
}
process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch(require('../mutation_failure.cjs'));
