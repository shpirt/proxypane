const assert = require('node:assert/strict');
const { test } = require('node:test');
require('./resolve.cjs');
const { VpnNotificationController, projectVpnNotification } = require('@proxypane/contract');

const active = projectVpnNotification('connecting', undefined, 'sing-box', 'rule');
const inactive = { active: false };

function gate() {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
}

function fixture(overrides = {}) {
  const events = [], states = [];
  const port = {
    isEnabled: async () => true,
    requestEnable: async () => { events.push('request'); return true; },
    openSettings: async () => { events.push('settings'); return true; },
    publish: async () => { events.push('publish'); },
    cancel: async () => { events.push('cancel'); },
    ...overrides
  };
  const ctrl = new VpnNotificationController(port, state => states.push(state));
  return { ctrl, events, states, port };
}

test('a late startup permission read cannot revert a newer stop', async () => {
  const read = gate();
  const { ctrl, events } = fixture({ isEnabled: () => read.promise });
  const startup = ctrl.reconcileStartup(active);
  await ctrl.sync(inactive);
  read.release(true);
  await startup;
  assert.deepEqual(events, ['cancel']);
});

test('a deduplicated notification cannot swallow a stop in the same turn', async () => {
  const { ctrl, events } = fixture();
  await ctrl.sync(active);
  await Promise.all([ctrl.sync(active), ctrl.sync(inactive)]);
  assert.deepEqual(events, ['publish', 'cancel']);
  assert.equal(ctrl.snapshot().published, false);
});

test('a change queued from a publication observer is drained before its promise resolves', async () => {
  const { ctrl, events, port } = fixture();
  const publish = port.publish;
  let stopping;
  port.publish = () => {
    const result = publish();
    result.then(() => queueMicrotask(() => { stopping = ctrl.sync(inactive); }));
    return result;
  };
  await ctrl.sync(active);
  await stopping;
  assert.deepEqual(events, ['publish', 'cancel']);
});

test('disposal during a permission check prevents a new system prompt and page callbacks', async () => {
  const read = gate();
  const { ctrl, events, states } = fixture({ isEnabled: () => read.promise });
  const enable = ctrl.requestEnable();
  ctrl.dispose();
  const before = states.length;
  read.release(false);
  await enable;
  assert.deepEqual(events, []);
  assert.equal(states.length, before);
});

test('concurrent passive reads share one query and cannot supersede a settings result', async () => {
  const read = gate();
  let queries = 0;
  const { ctrl, events } = fixture({ isEnabled: () => { queries++; return read.promise; } });
  const first = ctrl.refreshPermission();
  const second = ctrl.refreshPermission();
  await ctrl.openSettings();
  read.release(false);
  await Promise.all([first, second]);
  assert.equal(ctrl.snapshot().permission, 'enabled');
  assert.equal(queries, 1);
  assert.deepEqual(events, ['settings']);
});

test('a permission change invalidates previously published content', async () => {
  const { ctrl, port, events } = fixture();
  await ctrl.sync(active);
  port.isEnabled = async () => false;
  await ctrl.refreshPermission();
  assert.equal(ctrl.snapshot().published, false);
  await ctrl.openSettings();
  assert.deepEqual(events, ['publish', 'settings', 'publish']);
});

test('only one explicit permission action owns the busy state, including on failure', async () => {
  const read = gate();
  const { ctrl, states, events } = fixture({
    isEnabled: () => read.promise,
    requestEnable: async () => { throw new Error('failed'); }
  });
  const first = ctrl.requestEnable();
  await ctrl.openSettings();
  read.release(false);
  await first;
  assert.deepEqual(events, []);
  assert.equal(states[0].permissionBusy, true);
  assert.equal(states.at(-1).permissionBusy, false);
  assert.equal(ctrl.snapshot().lastErrorCode, 'notification_request_failed');
  await ctrl.openSettings();
  assert.equal(ctrl.snapshot().permission, 'enabled');
  assert.equal(ctrl.snapshot().lastErrorCode, '');
});

test('a permission retry clears the previous request failure without requesting access again', async () => {
  let attempts = 0;
  const { ctrl } = fixture({
    isEnabled: async () => false,
    requestEnable: async () => { attempts++; throw Error('unavailable'); }
  });
  await ctrl.requestEnable();
  assert.equal(ctrl.snapshot().lastErrorCode, 'notification_request_failed');
  await ctrl.refreshPermission();
  assert.equal(attempts, 1);
  assert.equal(ctrl.snapshot().permission, 'denied');
  assert.equal(ctrl.snapshot().lastErrorCode, '');
});

test('a late publish cannot clear a failed permission query', async () => {
  const started = gate(), published = gate();
  const { ctrl, port, states } = fixture({
    publish: () => { started.release(); return published.promise; }
  });
  const sync = ctrl.sync(active);
  await started.promise;
  port.isEnabled = async () => { throw Error('unavailable'); };
  await ctrl.refreshPermission();
  published.release();
  await sync;
  assert.equal(states.at(-1).lastErrorCode, 'notification_query_failed');
  assert.equal(ctrl.snapshot().published, false);
  port.isEnabled = async () => true;
  await ctrl.refreshPermission();
  assert.equal(ctrl.snapshot().lastErrorCode, '');
  assert.equal(ctrl.snapshot().published, true);
});

test('a settings error takes priority over a cancellation failure until permission is refreshed', async () => {
  const { ctrl, port } = fixture({
    openSettings: async () => { throw Error('unavailable'); },
    cancel: async () => { throw Error('unavailable'); }
  });
  await ctrl.sync(active);
  await ctrl.openSettings();
  await ctrl.sync(inactive);
  assert.equal(ctrl.snapshot().lastErrorCode, 'notification_settings_failed');
  await ctrl.refreshPermission();
  assert.equal(ctrl.snapshot().lastErrorCode, 'notification_cancel_failed');
  port.cancel = async () => {};
  await ctrl.sync(inactive);
  assert.equal(ctrl.snapshot().lastErrorCode, '');
});

test('a synchronous query failure permits a fresh read, and revocation still allows cancellation', async () => {
  const { ctrl, port, events } = fixture({ isEnabled: () => { throw new Error('unavailable'); } });
  await ctrl.sync(active);
  assert.equal(ctrl.snapshot().lastErrorCode, 'notification_query_failed');
  port.isEnabled = async () => true;
  await ctrl.refreshPermission();
  port.isEnabled = async () => false;
  await ctrl.refreshPermission();
  await ctrl.sync(inactive);
  assert.deepEqual(events, ['publish', 'cancel']);
});

test('a slow passive read does not block an explicit grant or a stop', async () => {
  const read = gate();
  const { ctrl, events } = fixture({ isEnabled: () => read.promise });
  const initial = ctrl.sync(active);
  await ctrl.openSettings();
  await ctrl.sync(inactive);
  read.release(false);
  await initial;
  assert.deepEqual(events, ['settings', 'publish', 'cancel']);
  assert.equal(ctrl.snapshot().permission, 'enabled');
});

test('language changes update the same notification once without cancelling it', async () => {
  const { setStringLookup } = require('@proxypane/contract');
  const published = [];
  const { ctrl, events } = fixture({
    publish: async (id, label, content) => published.push([id, label, content.text])
  });
  try {
    for (const locale of ['zh_Hans', 'base', 'base', 'zh_Hant']) {
      setStringLookup(require('../strings.cjs')(locale));
      await ctrl.sync(projectVpnNotification('connecting', undefined, 'sing-box', 'rule'));
    }
    assert.deepEqual(published, [
      [1001, 'proxypane_vpn', '正在连接 VPN'],
      [1001, 'proxypane_vpn', 'Connecting to VPN'],
      [1001, 'proxypane_vpn', '正在連線 VPN']
    ]);
    assert.deepEqual(events, []);
  } finally {
    setStringLookup(require('../strings.cjs')());
    ctrl.dispose();
  }
});
