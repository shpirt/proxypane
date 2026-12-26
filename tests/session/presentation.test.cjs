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
  assert.equal(view.canSelectProfile('prof-a', target), true);

  h.client.reloadError = null;
  assert.equal(await h.session.reloadSelectedProfile(), true);
  view.update(h.session.snapshot(), h.session);
  assert.equal(view.profileSwitch, undefined);
  assert.equal(view.profileMismatch(target), false);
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
