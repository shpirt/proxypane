const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { output } = require('./resolve.cjs');
const { EntryLifecycle } = require(path.join(output, 'apps/harmony/entry/src/main/ets/control/EntryLifecycle.js'));

function fixture() {
  const calls = [];
  const entry = new EntryLifecycle({
    syncConnections: () => calls.push('sync'),
    resumeSession: () => calls.push('probe'),
    pauseSession: () => calls.push('pause'),
    refreshPermission: () => calls.push('permission'),
    refreshProcessHistory: () => calls.push('history'),
    resumeLogs: () => calls.push('resume'),
    stopLogs: () => calls.push('stop'),
    disposeLogs: () => calls.push('dispose')
  });
  return { calls, entry };
}

for (const pageFirst of [true, false]) {
  test(`foreground work runs once with ${pageFirst ? 'page' : 'ability'} callback first`, () => {
    const { calls, entry } = fixture();
    entry.show();
    entry.setLogsVisible(true);
    calls.length = 0;
    const background = entry.hide;
    background();
    entry.hide();
    assert.deepEqual(calls, ['stop', 'sync', 'pause']);
    assert.equal(entry.logsActive, false);
    calls.length = 0;
    const foreground = entry.onAbilityForeground;
    if (pageFirst) {
      entry.show();
      assert.ok(!calls.includes('history'));
      foreground();
    } else {
      foreground();
      entry.show();
    }
    assert.deepEqual(calls, ['sync', 'permission', 'probe', 'resume', 'history']);
    assert.equal(entry.logsActive, true);
  });
}

test('hidden and paused destinations do not start unrelated readers', () => {
  const { calls, entry } = fixture();
  entry.show();
  assert.deepEqual([0, 1, 2, 3].map(i => entry.connectionView(i, false)), ['summary', 'hidden', 'hidden', 'summary']);
  entry.setRootVisible(false);
  assert.equal(entry.connectionView(0, false), 'hidden');
  entry.setConnectionsVisible(true);
  assert.equal(entry.connectionView(3, true), 'paused');
  assert.equal(entry.connectionView(3, false), 'list');
  entry.hide();
  assert.equal(entry.connectionView(3, true), 'hidden');
  entry.setConnectionsVisible(false);
  entry.setLogsVisible(true);
  assert.equal(entry.logsActive, false);
  assert.ok(!calls.includes('resume'));
  entry.show();
  entry.setLogsVisible(false);
  entry.hide();
  entry.onAbilityForeground();
  assert.deepEqual(calls.filter(c => c === 'resume' || c === 'stop'), ['resume', 'stop']);
  entry.setRootVisible(true);
  assert.equal(entry.connectionView(0, false), 'summary');
});

test('disposal is terminal even for captured callbacks and late destination events', () => {
  const { calls, entry } = fixture();
  const foreground = entry.onAbilityForeground, background = entry.hide;
  entry.show();
  entry.setLogsVisible(true);
  calls.length = 0;
  entry.dispose();
  entry.dispose();
  foreground();
  entry.show();
  background();
  entry.setRootVisible(false);
  entry.setConnectionsVisible(true);
  entry.setLogsVisible(false);
  assert.deepEqual(calls, ['dispose']);
  assert.equal(entry.logsActive, false);
  assert.equal(entry.disposed, true);
  assert.equal(entry.connectionView(0, false), 'hidden');
});
