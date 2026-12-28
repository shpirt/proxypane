const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { fake, load, output } = require('./resolve.cjs');
const { setupHarness, makeRouting, makeSnapshot } = require('./ui_harness.cjs');
const { SessionPresentation } = require('./presentation.cjs');
fake('@proxypane/profile-store', require(path.join(output, 'modules/profile-store/Index.js')));
const { ProfileSnapshot } = load('ProfileCatalog');

function catalog(rev, writeBlocked = false, id = 'prof-a') {
  const selectedMeta = { id, current: { rev } };
  return new ProfileSnapshot({ profiles: [selectedMeta], selectedProfileId: id, selectedMeta, writeBlocked });
}

test('home keeps the selection through launch and the matching profile through stop', t => {
  const h = setupHarness();
  t.after(() => { h.session.dispose(); h.nodesCtrl.dispose(); });
  const view = new SessionPresentation();
  const a = { id: 'prof-a', current: { rev: 2 }, quota: { total: 654 } };
  const b = { id: 'prof-b', current: { rev: 1 } };
  const list = new ProfileSnapshot({ profiles: [a, b], selectedProfileId: b.id, selectedMeta: b });
  const state = h.session.snapshot();
  view.update({ ...state, connectBusy: true, connectionStatus: 'connecting' }, h.session);
  assert.equal(view.dimHomeControls(), true);
  assert.equal(view.homeProfile(list), b);
  h.client.connected = true;
  h.client.connectionStatus = 'connected';
  h.session.observeStatus('connected');
  view.update({ ...h.session.snapshot(), snapshotView: makeSnapshot('waiting', 'Idle', '') }, h.session);
  view.displayStatus = 'connecting';
  assert.equal(view.homeProfile(list), b, 'the channel can open before the VPN starts');
  h.session.observeSnapshot(makeSnapshot('session', 'Starting', 'op'));
  view.update(h.session.snapshot(), h.session);
  assert.equal(view.homeProfile(list), b, 'Starting can outlast the connect request');
  const running = { ...makeSnapshot('session', 'Connected', 'op'), profileRef: 'prof-a:r1' };
  h.session.observeSnapshot(running);
  view.update(h.session.snapshot(), h.session);
  assert.equal(view.homeProfile(list), a, 'latest catalog data belongs to the running ID');
  h.session.observeSnapshot({ ...running, session: { ...running.session, state: 'Stopping' } });
  const stopping = { ...h.session.snapshot(), stopBusy: true };
  view.update(stopping, h.session);
  assert.equal(view.dimHomeControls(), true);
  assert.equal(view.homeProfile(list), a);
  assert.equal(view.runningProfileId, '', 'the picker must not claim a stopping profile is in use');
  assert.equal(view.profileNotice(b.id, list), '', 'stopping must not advertise a retry');
  assert.equal(view.homeProfile(catalog(1, false, b.id)), undefined, 'missing A must not become B');
  for (const change of [
    { connectionStatus: 'syncing' },
    { runningProfileRef: 'prof-b:r1' },
    { snapshotView: { ...stopping.snapshotView, session: { ...stopping.snapshotView.session, error: 'stop_timeout' } } }
  ]) {
    view.update({ ...stopping, ...change }, h.session);
    assert.equal(view.homeProfile(list), undefined);
  }
  view.update({ ...stopping, snapshotView: makeSnapshot('ending', 'Idle', 'op') }, h.session);
  assert.equal(view.homeProfile(list), b);
  view.update({ ...stopping, connectionStatus: 'service_ended' }, h.session);
  assert.equal(view.homeProfile(list), b);
});

test('home and both pickers distinguish a confirmed running profile from the saved selection', t => {
  const h = setupHarness({ authoritativeStart: true });
  t.after(() => { h.session.dispose(); h.nodesCtrl.dispose(); });
  const view = new SessionPresentation();
  const a = { id: 'prof-a', current: { rev: 1 }, quota: { total: 1024 } };
  const b = { id: 'prof-b', current: { rev: 1 }, quota: { total: 2048 } };
  const list = new ProfileSnapshot({ profiles: [a, b], selectedProfileId: b.id, selectedMeta: b });
  assert.equal(view.homeProfile(list), b);
  h.client.connected = true;
  h.client.connectionStatus = 'connected';
  h.session.observeStatus('connected');
  h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'op'), profileRef: 'prof-a:r1' });
  const state = h.session.snapshot();
  view.update(state, h.session);
  assert.equal(view.homeProfile(list), a);
  assert.equal(view.homeProfile(catalog(1, false, b.id)), undefined, 'a missing A cannot borrow B or its quota');
  assert.equal(view.profileNotice(a.id, list), 'in_use');
  assert.equal(view.profileNotice(b.id, list), 'profile_not_applied');
  assert.equal(view.profileNotice(a.id, catalog(1)), '');
  assert.equal(view.profileNotice('other', list), '');
  for (const phase of ['switching', 'reconnecting']) {
    view.update({ ...state, connectBusy: true, profileSwitch: { id: b.id, phase } }, h.session);
    assert.equal(view.dimHomeControls(), phase === 'reconnecting');
    assert.equal(view.busy(), true);
    assert.equal(view.profileNotice(a.id, list), '');
    assert.equal(view.profileNotice(b.id, list), 'profile_' + phase);
  }
  view.update({ ...state, connectionStatus: 'syncing' }, h.session);
  assert.equal(view.homeProfile(list), undefined);
  assert.equal(view.profileNotice(b.id, list), '');
  h.client.connected = false;
  h.client.connectionStatus = 'service_ended';
  h.session.observeServiceEnded(false);
  view.update({ ...h.session.snapshot(), profileSwitch: { id: b.id, phase: 'failed' } }, h.session);
  assert.equal(view.homeProfile(list), b);
  assert.equal(view.profileNotice(b.id, list), '');
});

test('a replacement revision on the selected card permits retry until the service confirms it', async t => {
  const h = setupHarness({ authoritativeStart: true });
  t.after(() => { h.session.dispose(); h.nodesCtrl.dispose(); });
  const view = new SessionPresentation();
  h.session.setSelectedProfile('prof-a', makeRouting());
  assert.equal(await h.session.connectVpn(), true);
  view.update(h.session.snapshot(), h.session);
  assert.equal(view.canSelectProfile('prof-a', catalog(1)), false);
  assert.equal(view.canSelectProfile('prof-b', catalog(1)), true);
  assert.equal(view.profileMismatch(catalog(1, false, 'prof-b')), true);

  h.setSelectedRef('prof-a:r2');
  h.session.setSelectedProfile('prof-a', makeRouting());
  const target = catalog(2);
  assert.equal(view.profileMismatch(target), true);
  assert.equal(view.canSelectProfile('prof-a', catalog(2, true)), false);
  h.client.reloadError = new Error('core_error');
  assert.equal(await h.session.reloadSelectedProfile(), false);
  view.update(h.session.snapshot(), h.session);
  assert.equal(view.profileSwitch?.phase, 'failed');
  assert.equal(view.profileNotice('prof-a', target), 'profile_update_not_applied');
  assert.equal(view.canSelectProfile('prof-a', target), true);

  h.client.reloadError = null;
  assert.equal(await h.session.reloadSelectedProfile(), true);
  view.update(h.session.snapshot(), h.session);
  assert.equal(view.profileSwitch, undefined);
  assert.equal(view.profileMismatch(target), false);
  assert.equal(view.profileNotice('prof-a', target), '');
  assert.equal(view.canSelectProfile('prof-a', target), false);
});

test('unconfirmed snapshots never advertise the last running revision or a definite failure', t => {
  const h = setupHarness();
  t.after(() => { h.session.dispose(); h.nodesCtrl.dispose(); });
  const view = new SessionPresentation();
  h.client.connectionStatus = 'connected';
  h.client.connected = true;
  h.session.observeStatus('connected');
  const running = { ...makeSnapshot('session', 'Connected', 'op'), profileRef: 'prof-a:r1' };
  h.session.observeSnapshot(running);
  const state = { ...h.session.snapshot(), profileSwitch: { id: 'prof-a', phase: 'failed' } };
  for (const change of [
    { connectionStatus: 'syncing' },
    { snapshotView: { ...running, session: { ...running.session, state: 'Starting' } } },
    { snapshotView: { ...running, profileRef: undefined } },
    { snapshotView: { ...running, profileRef: 'prof-a:r2' } }
  ]) {
    view.update({ ...state, ...change }, h.session);
    assert.equal(view.runningProfileId, '');
    assert.equal(view.profileSwitch, undefined);
    assert.equal(view.profileMismatch(catalog(2)), false);
    assert.equal(view.canSelectProfile('prof-a', catalog(2)), false);
  }
  view.update(state, h.session);
  assert.equal(view.profileMismatch(catalog(2)), true);
  assert.equal(view.canSelectProfile('prof-a', catalog(2)), true);
});

test('live profile reload keeps home steady across every command snapshot while blocking writes', async t => {
  const states = [];
  const h = setupHarness({ authoritativeStart: true, onStateChange: state => states.push(state) });
  t.after(() => { h.session.dispose(); h.nodesCtrl.dispose(); });
  h.session.setSelectedProfile('prof-a', makeRouting());
  assert.equal(await h.session.connectVpn(), true);
  const view = new SessionPresentation();
  for (const failed of [true, false]) {
    h.client.reloadError = failed ? new Error('core_error') : null;
    h.setSelectedRef('prof-b:r1');
    h.session.setSelectedProfile('prof-b', makeRouting());
    states.length = 0;
    const outcome = await h.session.applyProfileRevision('prof-b:r1');
    assert.equal(outcome, failed ? 'unconfirmed' : 'applied');
    assert.ok(states.some(state => state.profileSwitch?.phase === 'switching'));
    for (const state of states) {
      view.update(state, h.session);
      assert.equal(view.dimHomeControls(), false, JSON.stringify(state.profileSwitch));
      if (state.profileSwitch?.phase === 'switching') {
        assert.equal(view.busy(), true);
        view.update({ ...state, stopBusy: true }, h.session);
        assert.equal(view.dimHomeControls(), true);
      }
    }
    assert.equal(states.at(-1).connectBusy, false);
  }
});
