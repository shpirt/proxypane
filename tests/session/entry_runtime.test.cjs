// Exercise the entry's real lifecycle and controllers with delayed platform operations.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const path = require('node:path');
const { fake, load, output } = require('./resolve.cjs');
const control = path.join(output, 'apps/harmony/entry/src/main/ets/control');
const { tr, unavailableCoreDescriptor } = require('@proxypane/contract');
let boot = () => 'ok';
fake('./CoreHandoff', { CoreHandoff: class { boot() { return boot(); } issueLaunch() { return 'ticket'; } cancel() {} } });
fake('./EntryLifecycle', require(path.join(control, 'EntryLifecycle.js')));
fake('./LogSession', require(path.join(control, 'LogSession.js')));
fake('@kit.BasicServicesKit', { systemDateTime: { TimeType: { STARTUP: 0 }, getUptime: Date.now } });
fake('@kit.ArkTS', { util: { generateRandomUUID: () => 'run' } });
fake('@kit.NetworkKit', { vpnExtension: {} });
fake('@kit.PerformanceAnalysisKit', { hilog: { debug() {}, error() {}, warn() {} } });
let revision = 'test';
fake('./ControlRevision', { bindAppCore: () => unavailableCoreDescriptor('test'), selfInfo: () => ({ revision, bundleName: 'com.example.test' }) });
fake('./LifecycleLog', { readLifecycleLog: () => [] });
fake('../notification/HarmonyNotificationPort', { HarmonyNotificationPort: class {} });

const clients = [];
fake('./HarmonyControlAdapters', {
  createControlClient(coordinator) {
    const client = {
      coordinator, attaches: 0, closes: 0, subscriptions: 0,
      isConnected: () => false,
      getConnectionStatus: () => 'disconnected',
      attach() {
        this.attaches++;
        return new Promise(resolve => { this.finish = resolve; });
      },
      async subscribe() { this.subscriptions++; },
      async close() { this.closes++; }
    };
    clients.push(client);
    return client;
  },
  sessionCommands: client => client,
  nodeCommands: () => ({})
});
fake('./HarmonyPreferencesStorage', {
  HarmonyPreferencesStorage: class {
    constructor(context) { this.context = context; }
    read() { return new Promise(resolve => { this.context.finishRead = resolve; }); }
  }
});
fake('./ProfileBinding', {
  ProfileBinding: class {
    onSessionChange() {}
    constructor({ context }) {
      if (context.failStore) throw new Error('store');
      this.controller = { refresh: async () => { context.refreshes++; }, snapshot: () => ({ profileBusy: false }) };
      this.selectedRef = () => 'prof-a:r1';
      this.validate = () => context.validate();
    }
  }
});
const { EntryRuntime } = load('EntryRuntime');

function createEntry(context) {
  const updates = [];
  const runtime = new EntryRuntime({
    currentTab: () => 0, paused: () => false,
    notify: message => updates.push(message),
    onSession: () => updates.push('session'),
    onPreferences: () => updates.push('preferences')
  });
  const client = clients.at(-1);
  runtime.start(context);
  return { runtime, client, updates };
}

test('a failed setup releases listeners and closes the client only once', () => {
  const context = { eventHub: new EventEmitter(), failStore: true };
  const { runtime, client, updates } = createEntry(context);
  assert.equal(updates.length, 1);
  assert.equal(runtime.lifecycle.disposed, true);
  assert.deepEqual(context.eventHub.eventNames(), []);
  runtime.dispose();
  runtime.start(context);
  assert.equal(client.attaches, 0);
  assert.equal(client.closes, 1);
});

test('a late attach and preference read cannot take ownership from the next entry', async () => {
  const eventHub = new EventEmitter();
  const context = { eventHub, refreshes: 0 };
  const first = createEntry(context);
  first.runtime.start(context);
  assert.equal(first.client.attaches, 1);
  const oldRead = context.finishRead;
  const [foreground] = eventHub.listeners('pp:foreground');
  assert.equal(first.client.coordinator(), first.runtime.sessionCtrl);
  first.runtime.dispose();
  first.runtime.dispose();
  const before = first.updates.slice();
  const next = createEntry(context);
  assert.equal(eventHub.listenerCount('pp:foreground'), 1);
  assert.equal(eventHub.listenerCount('pp:background'), 1);
  foreground();
  first.client.finish({ phase: 'session' });
  oldRead();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(first.client.coordinator(), undefined);
  assert.equal(first.client.subscriptions, 0);
  assert.equal(first.client.closes, 1);
  assert.deepEqual(first.updates, before);
  assert.equal(first.runtime.appProxyEditor, undefined);
  assert.equal(context.refreshes, 0);
  context.finishRead();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.refreshes, 1);
  assert.ok(next.runtime.appProxyEditor);
  assert.equal(next.client.closes, 0);
  next.runtime.dispose();
  next.client.finish(undefined);
  assert.deepEqual(eventHub.eventNames(), []);
  assert.equal(next.client.closes, 1);
});

test('a policy refusal is delivered only if the entry is still in the foreground', async () => {
  const eventHub = new EventEmitter();
  const gate = Promise.withResolvers();
  let validations = 0;
  const { runtime, client, updates } = createEntry({ eventHub, validate: () => {
    validations++;
    return gate.promise;
  } });
  try {
    client.finish(undefined);
    await new Promise(resolve => setImmediate(resolve));
    const pending = runtime.sessionCtrl.changeDnsStrategy('prefer_ipv4');
    assert.equal(validations, 1);
    eventHub.emit('pp:background');
    gate.resolve('profile_apply_required');
    await pending;
    eventHub.emit('pp:foreground');
    const notices = () => updates.filter(value => value !== 'session');
    assert.deepEqual(notices(), []);
    await runtime.sessionCtrl.changeDnsStrategy('prefer_ipv4');
    assert.deepEqual(notices(), [tr('error_profile_apply_required')]);
  } finally {
    runtime.dispose();
  }
});

test('a rejected core binding never opens a control connection', () => {
  revision = '';
  try {
    const eventHub = new EventEmitter();
    const { runtime, client } = createEntry({ eventHub });
    assert.equal(client.attaches, 0);
    assert.equal(runtime.lifecycle.disposed, true);
    assert.deepEqual(eventHub.eventNames(), []);
  } finally {
    revision = 'test';
  }
});

test('only temporary journal contention retries, without leaking listeners or reviving disposal', () => {
  const original = global.setTimeout;
  const timers = [];
  global.setTimeout = (cb, delay) => delay === 25 ? timers.push(cb) : original(cb, delay);
  try {
    for (const outcome of ['ok', 'invalid', 'busy', 'disposed']) {
      let attempts = 0;
      boot = () => ++attempts === 1 && outcome !== 'invalid' ? 'busy' : outcome;
      const context = { eventHub: new EventEmitter(), refreshes: 0 };
      const { runtime, client } = createEntry(context);
      if (outcome === 'disposed') runtime.dispose();
      for (let i = 0; i < 6 && timers.length; i++) timers.shift()();
      assert.equal(attempts, { ok: 2, invalid: 1, busy: 5, disposed: 1 }[outcome]);
      assert.equal(client.attaches, outcome === 'ok' ? 1 : 0);
      assert.equal(runtime.lifecycle.disposed, outcome !== 'ok');
      assert.equal(context.eventHub.listenerCount('pp:foreground'), outcome === 'ok' ? 1 : 0);
      runtime.dispose();
      context.finishRead?.();
    }
  } finally {
    global.setTimeout = original;
    boot = () => 'ok';
  }
});
