// Run the actual selection, projection and reload boundary with injected store reads.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { fake, load, output } = require('./resolve.cjs');
const profiles = require(path.join(output, 'modules/profile-store/Index.js'));
fake('@proxypane/profile-store', profiles);
fake('@proxypane/profile-store/harmony/HarmonyStore', { openProfileStore: context => context.store });
fake('./HarmonyProfileAccess', {
  createProfileManager(store, _dir, inUse, runningId) {
    store.inUse = inUse;
    store.runningId = runningId;
    return store.manager;
  }
});
const { ProfileBinding } = load('ProfileBinding');

test('a failed body read clears offline nodes and stops only the original session', async () => {
  const meta = { ...new profiles.ProfileMeta(), id: 'b', current: { rev: 2 } };
  const events = [];
  let readable = false;
  const store = {
    manager: { select: async () => meta, selectedId: async () => meta.id, list: async () => [meta] },
    async readBody(ref) {
      assert.equal(ref, 'b:r2');
      if (!readable) throw new profiles.StoreError('integrity', 'fault');
      return '{"outbounds":[{"type":"direct","tag":"direct"}]}';
    }
  };
  const binding = new ProfileBinding({
    context: { store }, selfBundle: 'com.example.self', disposed: () => false, onShow() {}, onProfile() {}, notify() {},
    session: {
      setSelectedProfile() {}, isSessionConnected: () => true, isVpnSessionActive: () => true,
      getOperationId: () => 'op', getEpoch: () => 'epoch',
      getRunningProfileId: () => 'a', getRunningProfileRef: () => 'a:r1',
      disconnectCurrentVpn: async () => { events.push('stop'); return true; },
      applyProfileRevision: async ref => { events.push('apply ' + ref); return 'applied'; }
    },
    nodes: { clearOfflineGroups: () => events.push('clear'), projectOfflineGroups: () => events.push('nodes') },
    preferences: { nodeSelectionsFor: () => [] },
    onOfflineRevision: ref => events.push(ref)
  });
  await binding.controller.select(meta.id);
  assert.deepEqual(events, ['', 'clear', 'stop']);
  assert.ok(binding.controller.snapshot().profileErrorText);
  readable = true;
  await binding.controller.select(meta.id);
  assert.deepEqual(events, ['', 'clear', 'stop', 'b:r2', 'nodes', 'apply b:r2']);
  assert.equal(binding.controller.snapshot().profileErrorText, '');
});

test('history cleanup runs once on idle and stops if a new session starts or the page exits', () => {
  let busy = true, ref = 'a:r1', disposed = false;
  const guards = [];
  const store = { async sweep(coreIds, check) {
    assert.deepEqual(coreIds, ['sing-box']);
    guards.push(check);
  } };
  const binding = new ProfileBinding({
    context: { store },
    selfBundle: 'com.example.self',
    disposed: () => disposed,
    session: { isVpnSessionActive: () => busy, getRunningProfileRef: () => ref }
  });
  binding.onSessionChange({});
  busy = false;
  binding.onSessionChange({});
  assert.equal(guards.length, 0);
  ref = '';
  binding.onSessionChange({});
  binding.onSessionChange({});
  assert.equal(guards.length, 1);
  assert.equal(guards[0](), false);
  busy = true;
  binding.onSessionChange({});
  assert.equal(guards[0](), true);
  busy = false;
  binding.onSessionChange({});
  disposed = true;
  assert.equal(guards[1](), true);
  assert.equal(store.inUse(), true, 'late writes from a disposed entry cannot delete a running revision');
  assert.equal(store.runningId(), '');
});

test('a running revision can be projected independently and discarded if it ends during the read', async () => {
  let running = 'a:r1';
  const store = { async readBody(ref) {
    assert.equal(ref, 'a:r1');
    return '{"outbounds":[{"type":"direct","tag":"direct"}]}';
  } };
  const binding = new ProfileBinding({ context: { store }, selfBundle: 'com.example.self', disposed: () => false,
    session: { getRunningProfileRef: () => running } });
  const stale = binding.loadCapabilities(running);
  running = 'a:r2';
  assert.equal(await stale, undefined);
  assert.equal(binding.capabilities('a:r1'), undefined);
  running = 'a:r1';
  const caps = await binding.loadCapabilities(running);
  assert.ok(caps);
  assert.equal(binding.capabilities(running), caps);
  assert.equal(binding.selectedRef(), '');
});

const { setupHarness, makeSnapshot } = require('./ui_harness.cjs');
const { setImmediate: drain } = require('node:timers/promises');

function selectionHarness(delay = async () => {}, confirmDelete = () => {}, disposed = () => false) {
  let selected = 'prof-a';
  const notices = [];
  const list = ['prof-a', 'prof-b'].map(id => ({ ...new profiles.ProfileMeta(), id, source: 'subscription', current: { rev: 1 } }));
  const store = {
    manager: {
      select: async id => { selected = id; return list.find(m => m.id === id); },
      selectedId: async () => selected, list: async () => list
    },
    async readBody() { return '{"outbounds":[{"type":"direct","tag":"direct"}]}'; },
    async sweep() {}
  };
  let binding;
  const h = setupHarness({
    authoritativeStart: true, delay,
    isProfileOperationBusy: () => binding?.controller.snapshot().profileBusy ?? false,
    onStateChange: state => binding?.onSessionChange(state)
  });
  binding = new ProfileBinding({
    context: { store }, selfBundle: 'com.example.self', disposed, onShow() {}, onProfile() {}, session: h.session, confirmDelete,
    notify: msg => notices.push(msg),
    nodes: h.nodesCtrl,
    preferences: { nodeSelectionsFor: () => [] }, onOfflineRevision: h.setSelectedRef
  });
  return { h, binding, store, notices, selected: () => selected };
}

test('a busy handoff can be retried by tapping the saved selection without stopping the tunnel', async t => {
  const { tr } = require('@proxypane/contract');
  const { h, binding, selected, notices } = selectionHarness();
  t.after(() => { h.session.dispose(); h.nodesCtrl.dispose(); });
  await binding.controller.refresh();
  assert.equal(await h.session.connectVpn(), true);
  h.client.reloadError = new Error('busy');
  binding.controller.runSelect('prof-b');
  await drain();
  assert.equal(selected(), 'prof-b');
  assert.equal(h.session.getRunningProfileRef(), 'prof-a:r1');
  assert.equal(binding.controller.snapshot().writeBlocked, false);
  h.client.reloadError = null;
  binding.controller.runSelect('prof-b');
  await drain();
  assert.equal(h.session.getRunningProfileRef(), 'prof-b:r1');
  assert.deepEqual(notices, [tr('profile_apply_unconfirmed'), tr('profile_applied')]);
  assert.deepEqual(h.calls.filter(([op]) => ['stop', 'reload'].includes(op)).map(c => c[0]), ['reload', 'reload']);
});

for (const fault of ['selectedId', 'list', 'readBody']) {
  test('a failed catalog read after commit cannot restart the old revision: ' + fault, async () => {
    const { h, binding, store } = selectionHarness();
    try {
      store.readBody = async ref => JSON.stringify({ outbounds: [
        { type: 'selector', tag: ref, outbounds: ['direct'] }, { type: 'direct', tag: 'direct' }
      ] });
      await binding.controller.refresh();
      assert.equal(binding.selectedRef(), 'prof-a:r1');
      assert.ok(h.session.getSelectedRouting());
      assert.deepEqual(h.nodesCtrl.snapshot().offlineNodeGroups.map(g => g.id), ['prof-a:r1']);
      assert.equal(await h.session.connectVpn(), true);
      const reader = fault === 'readBody' ? store : store.manager;
      const read = reader[fault];
      reader[fault] = async () => { throw new Error('unavailable'); };
      await binding.controller.select('prof-b');
      assert.equal(binding.controller.snapshot().hasSelectedProfile, false);
      assert.equal(binding.selectedRef(), '');
      assert.equal(h.session.getSelectedProfileId(), '');
      assert.equal(h.session.getSelectedRouting(), undefined);
      assert.deepEqual(h.nodesCtrl.snapshot().offlineNodeGroups, []);
      assert.deepEqual(h.calls.filter(([op]) => ['stop', 'reload'].includes(op)).map(c => c[0]), ['stop']);
      reader[fault] = read;
      await binding.controller.refresh();
      assert.equal(binding.selectedRef(), 'prof-b:r1');
      assert.ok(h.session.getSelectedRouting());
      assert.deepEqual(h.nodesCtrl.snapshot().offlineNodeGroups.map(g => g.id), ['prof-b:r1']);
    } finally {
      h.nodesCtrl.dispose();
      h.session.dispose();
    }
  });
}

test('selecting the same profile after a revision change waits for the exact revision to be applied', async () => {
  const { h, binding, store, notices } = selectionHarness();
  const reply = Promise.withResolvers();
  try {
    await binding.controller.refresh();
    assert.equal(await h.session.connectVpn(), true);
    const list = await store.manager.list();
    list[0] = { ...list[0], current: { rev: 2 } };
    const requests = [];
    h.session.applyProfileRevision = ref => {
      requests.push(ref);
      return reply.promise;
    };
    binding.controller.runSelect('prof-a');
    await drain();
    assert.deepEqual(requests, ['prof-a:r2']);
    assert.equal(binding.controller.snapshot().profileBusy, true);
    assert.deepEqual(notices, []);
    reply.resolve('applied');
    await drain();
    assert.equal(binding.controller.snapshot().writeBlocked, false);
    assert.deepEqual(notices, ['新配置已生效']);
  } finally {
    reply.resolve('unconfirmed');
    h.nodesCtrl.dispose();
    h.session.dispose();
  }
});

for (const superseded of ['catalog', 'disposed']) {
  test('an application reply after ' + superseded + ' cannot publish stale success', async () => {
    let disposed = false;
    const { h, binding, store, notices } = selectionHarness(undefined, undefined, () => disposed);
    const reply = Promise.withResolvers();
    try {
      await binding.controller.refresh();
      assert.equal(await h.session.connectVpn(), true);
      h.session.applyProfileRevision = () => reply.promise;
      binding.controller.runSelect('prof-b');
      await drain();
      assert.equal(binding.controller.snapshot().writeBlocked, true);
      if (superseded === 'disposed') disposed = true;
      else {
        await store.manager.select('prof-a');
        await binding.controller.refresh();
      }
      reply.resolve('applied');
      await drain();
      assert.deepEqual(notices, []);
      assert.equal(binding.controller.snapshot().profileBusy, false);
    } finally {
      reply.resolve('unconfirmed');
      h.nodesCtrl.dispose();
      h.session.dispose();
    }
  });
}

for (const change of ['operation', 'epoch', 'revision', 'syncing', 'disposed']) {
  test('a late catalog failure cannot stop the wrong session after ' + change, async () => {
    let disposed = false;
    const { h, binding, store, notices } = selectionHarness(undefined, undefined, () => disposed);
    try {
      await binding.controller.refresh();
      assert.equal(await h.session.connectVpn(), true);
      store.manager.list = async () => {
        if (change === 'epoch') h.client.epoch = 'new-epoch';
        if (change === 'operation') h.session.getOperationId = () => 'new-op';
        if (change === 'revision') h.session.getRunningProfileRef = () => 'prof-a:r3';
        if (change === 'syncing') h.session.observeStatus('syncing');
        if (change === 'disposed') disposed = true;
        throw new profiles.StoreError('integrity', 'fault');
      };
      binding.controller.runSelect('prof-b');
      await drain();
      assert.equal(h.calls.some(([op]) => op === 'stop' || op === 'reload'), false);
      assert.equal(binding.controller.snapshot().writeBlocked, false);
      assert.deepEqual(notices, disposed ? [] : ['配置已保存，暂时无法确认是否生效']);
    } finally {
      h.nodesCtrl.dispose();
      h.session.dispose();
    }
  });
}

for (const path of ['reload', 'starting', 'failed', 'cancel']) {
  test('rapid A-B-A during ' + path + ' does not leave a pending selection', async () => {
    const { h, binding, selected } = selectionHarness();
    try {
      await binding.controller.refresh();
      assert.equal(await h.session.connectVpn(), true);
      const gate = Promise.withResolvers();
      let operation;
      h.client.reload = async (op, ref) => {
        if (ref === 'prof-b:r1') {
          if (path !== 'reload') return 'rebuild';
          await gate.promise;
        }
        const snap = { ...makeSnapshot('session', 'Connected', op), profileRef: ref };
        h.session.observeSnapshot(snap);
        return snap;
      };
      h.client.start = async (op, ref) => {
        operation = op;
        h.session.observeStatus('connected');
        const snap = { ...makeSnapshot('session', 'Starting', op), profileRef: ref };
        h.session.observeSnapshot(snap);
        return snap;
      };
      binding.controller.runSelect('prof-b');
      await drain();
      assert.equal(h.session.snapshot().profileSwitch?.phase, path === 'reload' ? 'switching' : 'reconnecting');
      assert.equal(binding.controller.snapshot().writeBlocked, true);
      binding.controller.runSelect('prof-a');
      await drain();
      assert.equal(selected(), 'prof-b');
      gate.resolve();
      if (path === 'cancel') {
        h.session.runDisconnect();
      } else if (path === 'failed') {
        h.session.observeSnapshot(makeSnapshot('session', 'Failed', operation, 'core_error'));
      } else if (operation) {
        h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', operation), profileRef: 'prof-b:r1' });
      }
      await drain();
      assert.equal(binding.controller.snapshot().writeBlocked, false);
      if (path === 'cancel' || path === 'failed') {
        assert.equal(h.session.snapshot().profileSwitch?.phase, path === 'failed' ? 'failed' : undefined);
        binding.controller.runSelect('prof-a');
        await drain();
        assert.equal(selected(), 'prof-a');
        assert.equal(h.session.isSessionConnected(), false);
        return;
      }
      assert.equal(h.session.getRunningProfileId(), selected());
      binding.controller.runSelect('prof-a');
      await drain();
      assert.equal(selected(), 'prof-a');
      assert.equal(h.session.getRunningProfileId(), 'prof-a');
      assert.equal(h.session.snapshot().profileSwitch, undefined);
    } finally {
      h.nodesCtrl.dispose();
      h.session.dispose();
    }
  });
}

test('refresh of A cannot interrupt the stop and settle steps of a switch to B', async () => {
  const stop = Promise.withResolvers();
  const settle = Promise.withResolvers();
  const download = Promise.withResolvers();
  let settling = false;
  const { h, binding, store } = selectionHarness(async () => {
    settling = true;
    await settle.promise;
  });
  const ctrl = binding.controller;
  const downloads = [];
  store.manager.refreshSubscription = async (id, meta) => {
    downloads.push(id);
    await download.promise;
    return { meta, changed: false };
  };
  try {
    await ctrl.refresh();
    assert.equal(await h.session.connectVpn(), true);
    h.client.reload = async () => 'rebuild';
    const completeStop = h.client.stop;
    h.client.stop = async (...args) => {
      await stop.promise;
      h.session.observeServiceEnded(false, makeSnapshot('ending', 'Idle', 'op-1'));
      return completeStop(...args);
    };
    ctrl.runSelect('prof-b');
    await drain();
    assert.equal(h.session.snapshot().profileSwitch?.phase, 'reconnecting');
    assert.equal(settling, false);
    ctrl.refreshAll();
    stop.resolve();
    await drain();
    assert.equal(settling, true);
    assert.equal(h.session.snapshot().profileSwitch?.phase, 'reconnecting');
    ctrl.refreshSingle('prof-a');
    settle.resolve();
    await drain();
    assert.equal(h.session.isSessionConnected(), true);
    assert.equal(h.session.getRunningProfileId(), 'prof-b');
    assert.deepEqual(downloads, []);
    ctrl.refreshSingle('prof-a');
    assert.deepEqual(downloads, ['prof-a']);
    download.resolve();
    await drain();
    assert.equal(ctrl.snapshot().profileBusy, false);
  } finally {
    stop.resolve();
    settle.resolve();
    download.resolve();
    h.nodesCtrl.dispose();
    h.session.dispose();
  }
});

test('a delayed delete confirmation and a form submission cannot start writes during reload', async () => {
  const confirmations = [];
  const { h, binding, store } = selectionHarness(undefined, (_, __, confirm) => confirmations.push(confirm));
  const ctrl = binding.controller;
  const reload = Promise.withResolvers();
  const writes = [];
  store.manager.deleteProfile = async id => writes.push(id);
  store.manager.addSubscription = async () => writes.push('add');
  store.manager.editProfile = async () => writes.push('edit');
  const unexpectedFeedback = () => writes.push('feedback');
  try {
    await ctrl.refresh();
    assert.equal(await h.session.connectVpn(), true);
    ctrl.askDelete('prof-b');
    assert.equal(confirmations.length, 1);
    h.client.reload = async () => reload.promise;
    ctrl.runSelect('prof-b');
    await drain();
    assert.equal(h.session.snapshot().profileSwitch?.phase, 'switching');
    ctrl.askDelete('prof-a');
    assert.equal(confirmations.length, 1);
    confirmations[0]();
    ctrl.submitAddSubscription('New', 'https://profile.invalid/new', unexpectedFeedback, unexpectedFeedback);
    ctrl.runSaveEdit('prof-a', 'Changed', '', unexpectedFeedback, unexpectedFeedback);
    ctrl.runImportLocal();
    ctrl.replaceLocal('prof-a');
    assert.equal(ctrl.snapshot().profileBusy, true);
    assert.deepEqual(writes, []);
    reload.reject(new Error('core_error'));
    await drain();
    assert.equal(h.session.snapshot().profileSwitch?.phase, 'failed');
    ctrl.askDelete('prof-b');
    assert.equal(confirmations.length, 2);
  } finally {
    reload.resolve();
    h.nodesCtrl.dispose();
    h.session.dispose();
  }
});

test('refreshing the stale running item cannot activate a different selection', async () => {
  const { h, binding, store } = selectionHarness();
  try {
    await binding.controller.refresh();
    assert.equal(await h.session.connectVpn(), true);
    h.client.reloadError = new Error('busy');
    binding.controller.runSelect('prof-b');
    await drain();
    assert.equal(h.session.getRunningProfileId(), 'prof-a');
    const list = await store.manager.list();
    store.manager.refreshSubscription = async () => {
      list[0] = { ...list[0], current: { rev: 2 } };
      return { meta: list[0], changed: true };
    };
    h.calls.length = 0;
    binding.controller.refreshSingle('prof-a');
    await drain();
    assert.deepEqual(h.calls.filter(([op]) => ['stop', 'start', 'reload'].includes(op)).map(c => c[0]), ['stop']);
    assert.equal(binding.controller.snapshot().selectedProfileId, 'prof-b');
  } finally {
    h.nodesCtrl.dispose();
    h.session.dispose();
  }
});

test('manual reconnect waits for a new request after a subscription refresh finishes', async () => {
  const { h, binding, store } = selectionHarness();
  const ctrl = binding.controller;
  const download = Promise.withResolvers();
  store.manager.refreshSubscription = async (_, meta) => {
    await download.promise;
    return { meta, changed: false };
  };
  try {
    await ctrl.refresh();
    assert.equal(await h.session.connectVpn(), true);
    h.session.observeStatus('syncing');
    ctrl.runSelect('prof-b');
    await drain();
    h.session.observeStatus('connected');
    assert.equal(ctrl.snapshot().selectedProfileId, 'prof-b');
    assert.equal(h.session.getRunningProfileId(), 'prof-a');
    ctrl.refreshSingle('prof-a');
    assert.equal(ctrl.snapshot().profileBusy, true);
    h.client.reload = async () => 'rebuild';
    h.session.runReconnect();
    await drain();
    assert.equal(h.session.isSessionConnected(), true);
    assert.equal(h.session.getRunningProfileId(), 'prof-a');
    assert.equal(h.calls.some(([op]) => op === 'stop' || op === 'reload'), false);
    download.resolve();
    await drain();
    assert.equal(ctrl.snapshot().profileBusy, false);
    assert.equal(h.session.getRunningProfileId(), 'prof-a');
    h.session.runReconnect();
    await drain();
    assert.equal(h.session.getRunningProfileId(), 'prof-b');
    assert.equal(h.session.isSessionConnected(), true);
  } finally {
    download.resolve();
    h.nodesCtrl.dispose();
    h.session.dispose();
  }
});

for (const [state, expected] of [['offline', undefined], ['control only', false], ['connected', true]]) {
  test('subscription request guard: ' + state, async () => {
    const { h, binding, store } = selectionHarness();
    const requests = [];
    store.manager.refreshSubscription = async (_, meta, canRequest) => {
      requests.push(canRequest?.());
      return { meta, changed: false };
    };
    try {
      await binding.controller.refresh();
      if (state === 'connected') assert.equal(await h.session.connectVpn(), true);
      if (state === 'control only') {
        h.client.connected = true;
        h.client.connectionStatus = 'connected';
      }
      binding.controller.refreshSingle('prof-a');
      await drain();
      assert.deepEqual(requests, [expected]);
    } finally {
      h.nodesCtrl.dispose();
      h.session.dispose();
    }
  });
}

for (const timing of ['before entry', 'before exit', 'during reload', 'offline']) {
  test('app routing during a subscription refresh: ' + timing, async () => {
    const { SessionPreferencesStore, UiAppProxyEditor, tr } = require('@proxypane/contract');
    const { h, binding, store } = selectionHarness();
    const download = Promise.withResolvers();
    const reload = Promise.withResolvers();
    const reloading = timing === 'during reload';
    let reloads = 0;
    h.client.reload = async (op, ref, policy) => {
      if (policy.appProxyMode === 'all') return 'rebuild';
      reloads++;
      await reload.promise;
      const snapshot = { ...makeSnapshot('session', 'Connected', op), profileRef: ref, policy };
      h.session.observeSnapshot(snapshot);
      return snapshot;
    };
    store.manager.refreshSubscription = async (_, meta) => {
      await download.promise;
      if (reloading) meta.current = { rev: 2 };
      return { meta, changed: reloading };
    };
    const alerts = [];
    const views = [];
    const prefs = new SessionPreferencesStore({ read: async () => undefined, write: async () => {} }, () => {});
    const editor = new UiAppProxyEditor(h.session, prefs, view => views.push(view), msg => alerts.push(msg),
      'com.example.self');
    try {
      await binding.controller.refresh();
      const online = timing !== 'offline';
      if (online) assert.equal(await h.session.connectVpn(), true);
      const editing = timing === 'before exit' || reloading;
      if (editing) {
        assert.equal(editor.begin(), true);
        editor.selectMode('all');
      }
      binding.controller.refreshSingle('prof-a');
      assert.equal(binding.controller.snapshot().profileBusy, true);
      if (!editing) {
        assert.equal(editor.begin(), !online);
        if (!online) editor.selectMode('all');
      }
      if (reloading) {
        download.resolve();
        await drain();
        assert.equal(binding.controller.snapshot().profileBusy, true);
        assert.equal(h.session.snapshot().connectBusy, true);
      }
      await editor.exit();
      assert.equal(editor.isEditing(), false);
      assert.equal(h.session.currentPolicy().appProxyMode, online ? 'profile' : 'all');
      assert.equal(h.session.isSessionConnected(), online);
      assert.equal(h.calls.some(([op]) => op === 'stop'), false);
      assert.equal(reloads, reloading ? 1 : 0, 'only the subscription may have started a reload');
      const pendingMessage = tr('profile_update_pending');
      assert.deepEqual(alerts, online ? [pendingMessage] : []);
      assert.deepEqual(h.toasts, [], 'no duplicate coordinator toast');
      if (online) assert.equal(views.some(view => view.applying || view.reconnecting), false);
      if (editing) assert.equal(views.at(-1).mode, 'profile');

      download.resolve();
      reload.resolve();
      await drain();
      assert.equal(binding.controller.snapshot().profileBusy, false);
      if (online) {
        assert.equal(editor.begin(), true);
        editor.selectMode('all');
        await editor.exit();
        assert.equal(h.session.currentPolicy().appProxyMode, 'all');
        assert.equal(h.session.isSessionConnected(), true);
        assert.equal(h.calls.filter(([op]) => op === 'stop').length, 1);
        assert.deepEqual(alerts, [pendingMessage]);
      }
    } finally {
      download.resolve();
      reload.resolve();
      await drain();
      editor.dispose();
      h.nodesCtrl.dispose();
      h.session.dispose();
    }
  });
}

for (const source of ['refresh', 'selection']) {
  test('app routing waits for Connected after ' + source + ' falls back to restart', async () => {
    const { SessionPreferencesStore, UiAppProxyEditor, tr, sessionCommandBusy } = require('@proxypane/contract');
    const { h, binding, store, notices } = selectionHarness();
    const alerts = [];
    const prefs = new SessionPreferencesStore({ read: async () => undefined, write: async () => {} }, () => {});
    const editor = new UiAppProxyEditor(h.session, prefs, () => {}, msg => alerts.push(msg),
      'com.example.self');
    try {
      await binding.controller.refresh();
      assert.equal(await h.session.connectVpn(), true);
      h.client.reload = async () => 'rebuild';
      h.client.start = async (op, ref, policy) => {
        const snap = { ...makeSnapshot('session', 'Starting', op), profileRef: ref, policy };
        h.client.connected = true;
        h.client.connectionStatus = 'connected';
        h.session.observeStatus('connected');
        h.session.observeSnapshot(snap);
        return snap;
      };
      if (source === 'selection') {
        binding.controller.runSelect('prof-b');
      } else {
        store.manager.refreshSubscription = async (_, meta) => {
          meta.current = { rev: 2 };
          return { meta, changed: true };
        };
        binding.controller.refreshSingle('prof-a');
      }
      await drain();
      const state = h.session.snapshot();
      assert.equal(state.snapshotView.session.state, 'Starting');
      assert.equal(sessionCommandBusy(state), true);
      assert.equal(binding.controller.snapshot().profileBusy, true);
      assert.deepEqual(notices, []);
      assert.equal(editor.begin(), false);
      assert.deepEqual(alerts, [tr('profile_update_pending')]);
      h.session.observeSnapshot({ ...state.snapshotView,
        session: { ...state.snapshotView.session, state: 'Connected' } });
      await drain();
      assert.equal(binding.controller.snapshot().profileBusy, false);
      assert.deepEqual(notices, [source === 'refresh' ? '订阅已更新，新配置已生效' : '新配置已生效']);
      assert.equal(h.session.isSessionConnected(), true);
      assert.equal(editor.begin(), true);
      await editor.exit();
      assert.equal(h.calls.filter(([op]) => op === 'stop').length, 1);
      assert.equal(alerts.length, 1);
    } finally {
      editor.dispose();
      h.nodesCtrl.dispose();
      h.session.dispose();
    }
  });
}

test('an online policy restart cannot stop the tunnel during a profile write', async () => {
  const { h, binding, store } = selectionHarness();
  const download = Promise.withResolvers();
  store.manager.refreshSubscription = async (_, meta) => {
    await download.promise;
    return { meta, changed: false };
  };
  try {
    await binding.controller.refresh();
    assert.equal(await h.session.connectVpn(), true);
    binding.controller.refreshSingle('prof-a');
    h.client.reload = async () => 'rebuild';
    const policy = { ...h.session.currentPolicy(), appProxyMode: 'all' };
    await h.session.applyPolicyChange(policy, 'apps');
    assert.equal(h.session.isSessionConnected(), true);
    assert.equal(h.calls.some(([op]) => op === 'stop'), false);
    assert.notEqual(h.session.currentPolicy().appProxyMode, 'all');
    download.resolve();
    await drain();
    await h.session.applyPolicyChange(policy, 'apps');
    assert.equal(h.session.currentPolicy().appProxyMode, 'all');
    assert.equal(h.session.isSessionConnected(), true);
  } finally {
    download.resolve();
    h.nodesCtrl.dispose();
    h.session.dispose();
  }
});

for (const timing of ['before', 'after']) {
  test(`profile writes recover when the new service ends ${timing} the Starting reply`, async () => {
    const { h, binding } = selectionHarness();
    try {
      await binding.controller.refresh();
      assert.equal(await h.session.connectVpn(), true);
      h.client.reload = async () => 'rebuild';
      h.client.start = async (op, ref) => {
        const starting = { ...makeSnapshot('session', 'Starting', op), profileRef: ref };
        h.session.observeSnapshot(starting);
        const finish = () => {
          const ended = makeSnapshot('ending', 'Idle', op);
          h.session.observeSnapshot(ended);
          h.session.observeServiceEnded(false, ended);
        };
        // Also cover the gap between startPolicy and the reload's finally block.
        if (timing === 'before') finish();
        else queueMicrotask(() => queueMicrotask(finish));
        return starting;
      };
      binding.controller.runSelect('prof-b');
      await drain();
      assert.equal(h.session.snapshot().profileSwitch?.phase, 'failed');
      assert.equal(h.session.getRunningProfileId(), '');
      assert.equal(binding.controller.snapshot().writeBlocked, false);
      binding.controller.runSelect('prof-a');
      await drain();
      assert.equal(binding.controller.snapshot().selectedProfileId, 'prof-a');
    } finally {
      h.nodesCtrl.dispose();
      h.session.dispose();
    }
  });
}
