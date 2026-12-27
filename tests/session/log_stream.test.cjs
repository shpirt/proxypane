const assert = require('node:assert/strict');
const { load } = require('./resolve.cjs');
const { visibleLogRows } = require('@proxypane/contract');
global.DataOperationType = { ADD: 'add', DELETE: 'delete', RELOAD: 'reload' };
const { LogListSource } = load('LogListSource.js');

function entry(seq) {
  return { seq, tsMs: seq, level: seq % 2 ? 'info' : 'debug', text: seq % 3 ? 'router' : 'dns' };
}

// Only publish a list update when the filtered window actually changes.
{
  const source = new LogListSource();
  const events = [];
  const listener = { onDatasetChange: ops => events.push(ops) };
  source.registerDataChangeListener(listener);
  const show = (seqs, level = 'all', query = '') =>
    source.update(visibleLogRows(seqs.map(entry), level, query));
  show([1, 2, 3], 'info', 'Router');
  assert.equal(source.totalCount(), 1);
  events.length = 0;
  assert.equal(show([1, 2, 3, 4], 'info', 'Router'), false);
  assert.deepEqual(events, []);
  show([1, 2, 3, 4, 5], 'info', 'Router');
  assert.deepEqual(events.pop(), [{ type: 'add', index: 1, count: 1 }]);
  show([3, 4, 5, 6, 7], 'info', 'Router');
  assert.deepEqual(events.pop(), [{ type: 'delete', index: 0, count: 1 }, { type: 'add', index: 2, count: 1 }]);
  assert.equal(source.getData(0).entry.seq, 5);
  assert.equal(source.getData(1).entry.seq, 7);
  show([3, 4, 5, 6, 7]);
  assert.deepEqual(events.pop(), [{ type: 'reload' }]);
  show([3, 4, 5, 6, 7, 50]);
  assert.equal(source.getData(5).missedBefore, 42);
  show([50, 51]);
  assert.equal(source.getData(0).missedBefore, 0);
  assert.deepEqual(events.pop(), [{ type: 'reload' }]);
  source.unregisterDataChangeListener(listener);
  events.length = 0;
  show([]);
  assert.equal(source.totalCount(), 0);
  assert.deepEqual(events, []);
}

// Two sessions can reuse sequence numbers. A retained row must match the rendered data as well.
{
  const source = new LogListSource();
  const events = [];
  source.registerDataChangeListener({ onDatasetChange: changes => events.push(changes) });
  const one = entry(1);
  const following = entry(2);
  const show = entries => source.update(visibleLogRows(entries, 'all', ''));
  show([one, following]);
  assert.equal(show([{ ...one }, { ...following }]), false);
  assert.equal(show([{ ...one, text: 'changed' }, following]), true);
  assert.equal(source.getData(0).entry.text, 'changed');
  assert.deepEqual(events.pop(), [{ type: 'reload' }]);
  const key = source.key(source.getData(0));
  assert.ok(!key.includes('changed'));
  assert.equal(show([{ ...one, text: 'changed', level: 'error' }, following]), true);
  assert.notEqual(source.key(source.getData(0)), key);
  const retained = source.key(source.getData(1));
  assert.equal(show([following, entry(3)]), true);
  assert.equal(source.key(source.getData(0)), retained);
}

const { UiLogReader, MAX_LOG_LIMIT } = require('@proxypane/contract');
const tick = () => new Promise(resolve => setImmediate(resolve));

function page(after, count, dropped = 0) {
  return {
    entries: Array.from({ length: count }, (_, i) => entry(after + dropped + i + 1)),
    nextSeq: after + dropped + count,
    dropped
  };
}

async function testRefresh() {
  {
    let mode = 'failed', visible;
    const reader = new UiLogReader({
      activeEpoch: () => 'active',
      publish: state => { visible = state; },
      pull: async (after, limit) => {
        if (mode === 'failed' || (mode === 'partial' && after)) throw new Error('offline');
        return { ...page(after, limit, !after && mode === 'cache' ? 90 : 0), latestSeq: 2048 };
      }
    });
    assert.equal((await reader.exportSnapshot()).source, 'cache');
    reader.resume(false);
    await tick();
    assert.equal(visible.failed, true);
    mode = 'cache';
    reader.resume(false);
    await tick();
    assert.equal(visible.missed, 90);
    mode = 'partial';
    const mixed = await reader.exportSnapshot();
    assert.equal(mixed.source, 'mixed');
    assert.equal(mixed.missed, 26);
    reader.reset();
  }
  const timers = new Map();
  const originalSet = global.setTimeout;
  const originalClear = global.clearTimeout;
  global.setTimeout = (cb, ms) => { timers.set(cb, ms); return cb; };
  global.clearTimeout = handle => timers.delete(handle);
  try {
    const requests = [], updates = [];
    let epoch = 'one';
    let fetch = (after, limit) => page(after, limit);
    const reader = new UiLogReader({
      activeEpoch: () => epoch,
      pull: async (after, limit) => {
        requests.push(after);
        assert.equal(limit, MAX_LOG_LIMIT);
        return fetch(after, limit);
      },
      publish: state => updates.push(state)
    });
    const latest = () => updates.at(-1);
    const advance = async ms => {
      assert.deepEqual([...timers.values()], [ms]);
      const callback = timers.keys().next().value;
      timers.delete(callback);
      callback();
      await tick();
    };

    reader.resume(true);
    reader.resume(true);
    await tick();
    assert.deepEqual(requests, [0, 64, 128, 192]);
    assert.equal(updates.length, 1);
    assert.equal(latest().entries.length, 256);
    fetch = after => page(after, 2, 7);
    await advance(250);
    assert.equal(latest().missed, 7);
    assert.equal(visibleLogRows(latest().entries, 'all', '')[256].missedBefore, 7);
    const filtered = visibleLogRows(latest().entries, 'info', 'router');
    assert.ok(filtered.every(row => row.entry.text === 'router' && row.entry.level === 'info'));
    assert.equal(filtered.at(-1).missedBefore, 7);
    fetch = after => page(after, 0);
    await advance(1000);
    assert.equal(updates.length, 2);
    fetch = after => page(after, 64);
    await advance(2000);
    await advance(250);
    assert.equal(latest().entries.length, 512);
    assert.equal(latest().entries[0].seq, 266);
    assert.equal(latest().missed, 7);
    assert.ok(visibleLogRows(latest().entries, 'all', '').every(row => !row.missedBefore));

    // Pause cancels scheduling. A new read waits for the obsolete request to settle.
    let resolve;
    fetch = () => new Promise(done => { resolve = done; });
    await advance(250);
    reader.stop();
    reader.resume(true);
    const n = requests.length;
    assert.equal(timers.size, 0);
    fetch = after => page(after, 1, 3);
    resolve(page(777, 64, 90));
    await tick();
    assert.equal(requests.length, n + 1);
    assert.equal(requests.at(-1), 777);
    assert.equal(latest().missed, 10);
    assert.equal(latest().entries.at(-1).seq, 781);

    // Keep the successful page on a later error. Retrying continues from the committed cursor.
    fetch = after => {
      if (after === 781) return page(after, 64);
      throw new Error('transport');
    };
    await advance(1000);
    assert.equal(latest().failed, true);
    assert.equal(latest().automaticFailures, 1);
    assert.equal(latest().entries.at(-1).seq, 845);
    fetch = after => page(after, 1);
    reader.refresh();
    await tick();
    assert.equal(requests.at(-1), 845);
    assert.equal(latest().failed, false);
    assert.equal(latest().automaticFailures, undefined);
    fetch = after => page(after - 1, 2);
    await advance(1000);
    assert.equal(latest().failed, true);
    assert.equal(latest().automaticFailures, 1);
    assert.equal(latest().entries.at(-1).seq, 846);
    const prior = latest().entries;
    await advance(2000);
    assert.equal(latest().automaticFailures, 2, 'a second failure updates the header even without new rows');
    const delayed = latest();
    await advance(2000);
    assert.equal(latest(), delayed, 'further failures do not republish the same window');
    fetch = after => page(after, 0);
    await advance(2000);
    assert.equal(latest().failed, false, 'a successful refresh clears the error even without new rows');
    assert.equal(latest().automaticFailures, undefined);
    assert.deepEqual(latest().entries, prior);

    fetch = () => new Promise(done => { resolve = done; });
    await advance(2000);
    reader.clear();
    resolve(page(846, 64, 5));
    await tick();
    assert.deepEqual(latest(), { entries: [], failed: false, missed: 0, cleared: true });
    fetch = after => page(after, 1);
    await advance(2000);
    assert.equal(requests.at(-1), 846);
    assert.equal(latest().cleared, false);

    fetch = () => new Promise(done => { resolve = done; });
    await advance(1000);
    epoch = 'two';
    reader.resume(true);
    fetch = after => page(after, 3, 1234);
    resolve(page(847, 64));
    await tick();
    assert.equal(requests.at(-1), 0);
    assert.equal(latest().entries.length, 3);
    assert.equal(latest().missed, 1234);
    assert.equal(visibleLogRows(latest().entries, 'all', '')[0].missedBefore, 0);
    reader.stop();
    assert.equal(timers.size, 0);

    // Reset and single-shot reads must not restart polling or publish after the page is hidden.
    reader.reset();
    fetch = () => new Promise(done => { resolve = done; });
    reader.refresh();
    const beforeHide = updates.length;
    epoch = '';
    reader.stop();
    resolve(page(0, 64));
    await tick();
    assert.equal(updates.length, beforeHide);
    assert.equal(timers.size, 0);
    epoch = 'three';
    fetch = after => page(after, 1);
    reader.refresh();
    await tick();
    assert.equal(latest().entries[0].seq, 1);
    assert.equal(timers.size, 0);

    // A service change invalidates even a paused, off-screen window before the next pull.
    epoch = '';
    reader.observeEpoch('');
    assert.equal(latest().entries.length, 1);
    reader.observeEpoch('four');
    assert.deepEqual(latest(), { entries: [], failed: false, missed: 0, cleared: false });
    reader.clear();
    reader.observeEpoch('four');
    assert.equal(latest().cleared, true);
    reader.observeEpoch('five');
    assert.equal(latest().cleared, false);

    // The transport reports syncing synchronously before rejecting a timed-out second page.
    epoch = 'five';
    fetch = after => {
      if (after === 0) return page(after, 64);
      epoch = '';
      reader.stop();
      throw new Error('syncing');
    };
    reader.resume(false);
    await tick();
    assert.deepEqual(requests.slice(-2), [0, 64]);
    epoch = 'five';
    fetch = after => page(after, after === 0 ? 64 : 1);
    reader.resume(false);
    reader.resume(false);
    await tick();
    assert.deepEqual(requests.slice(-2), [0, 64]);
    assert.equal(latest().entries.length, 65);
    const requestCount = requests.length;
    reader.resume(false);
    await tick();
    assert.equal(requests.length, requestCount);
    assert.equal(timers.size, 0);

    // Manual refresh should reach the newest record even if the ring is much larger than the view.
    epoch = 'tail';
    fetch = after => {
      if (after > 0) throw Error('seek failed');
      return { ...page(0, 64, 10), latestSeq: 4106 };
    };
    reader.resume(false);
    await tick();
    assert.equal(latest().failed, true);
    assert.equal(latest().missed, 0);
    fetch = after => ({ ...page(after, 64, after === 0 ? 10 : 0), latestSeq: 4106 });
    reader.refresh();
    await tick();
    assert.deepEqual(requests.slice(-5), [0, 3850, 3914, 3978, 4042]);
    assert.equal(latest().entries[0].seq, 3851);
    assert.equal(latest().entries.at(-1).seq, 4106);
    assert.equal(latest().missed, 10);
    assert.equal(timers.size, 0);

    // A previous, successful empty snapshot must not suppress recovery of a later explicit read.
    epoch = 'six';
    fetch = after => page(after, 0);
    reader.resume(false);
    await tick();
    reader.stop();
    fetch = after => {
      if (after === 0) return page(0, 64);
      reader.stop();
      throw new Error('transport changed');
    };
    reader.refresh();
    await tick();
    fetch = after => page(after, 4);
    reader.resume(false);
    await tick();
    assert.equal(latest().entries.length, 4);
    assert.equal(timers.size, 0);

    // A failed second page is resumable without enabling polling, even if the filter hides all rows.
    epoch = 'partial';
    fetch = after => {
      if (after === 0) return page(0, MAX_LOG_LIMIT);
      throw new Error('next page unavailable');
    };
    reader.resume(false);
    await tick();
    assert.equal(latest().failed, true);
    assert.equal(latest().automaticFailures, undefined);
    assert.equal(latest().entries.length, MAX_LOG_LIMIT);
    assert.equal(visibleLogRows(latest().entries, 'error', '').length, 0);
    assert.equal(timers.size, 0);
    fetch = after => page(after, 1);
    reader.refresh();
    await tick();
    assert.equal(requests.at(-1), MAX_LOG_LIMIT);
    assert.equal(latest().entries.length, MAX_LOG_LIMIT + 1);
    assert.equal(latest().failed, false);
    assert.equal(timers.size, 0);

    // Empty is a valid result. A failed first read has no snapshot to mark as delayed.
    epoch = 'empty';
    const unavailable = () => { throw new Error('unavailable'); };
    fetch = unavailable;
    reader.resume(true);
    await tick();
    await advance(2000);
    assert.equal(latest().failed, true);
    assert.equal(latest().automaticFailures, undefined);
    fetch = after => page(after, 0);
    await advance(2000);
    assert.equal(latest().failed, false);
    fetch = unavailable;
    for (const cleared of [false, true]) {
      if (cleared) reader.clear();
      for (const count of [1, 2]) {
        await advance(2000);
        assert.equal(latest().automaticFailures, count);
        assert.equal(latest().cleared, cleared);
        assert.equal(latest().entries.length, 0);
      }
      reader.pause();
      assert.equal(latest().automaticFailures, 0);
      assert.equal(timers.size, 0);
      reader.resume(true);
      assert.equal(latest().automaticFailures, 0, 'no stale delay before the first new result');
      await tick();
      assert.equal(latest().automaticFailures, 1);
      if (!cleared) {
        reader.stop();
        reader.refresh();
        await tick();
        assert.equal(latest().failed, true);
        assert.equal(latest().automaticFailures, undefined, 'an explicit reread can be retried');
        reader.resume(true);
        await tick();
      }
    }
    const beforeEpoch = updates.length;
    reader.observeEpoch('new-service');
    assert.equal(updates.length, beforeEpoch + 1, 'do not republish the previous window on a service change');
    assert.deepEqual(latest(), { entries: [], failed: false, missed: 0, cleared: false });
    assert.equal(timers.size, 0);
  } finally {
    global.setTimeout = originalSet;
    global.clearTimeout = originalClear;
  }
}

async function testNavigation() {
  const { LogSession, copyLogRows } = require(require('node:path').join(
    require('./resolve.cjs').output, 'apps/harmony/entry/src/main/ets/control/LogSession.js'));
  let foreground = true, reads = 0, fail = false, pending;
  let groups = [{ key: 'attempt-1', outcome: 'connected' }], clearFails = true;
  const logs = new LogSession({
    activeEpoch: () => foreground ? 'A' : '',
    pull: () => new Promise(resolve => { pending = resolve; }),
    foreground: () => foreground,
    readHistory() {
      reads++;
      if (fail) throw new Error('read');
      return groups;
    },
    clearHistory() {
      if (clearFails) throw new Error('clear');
      groups = [];
    }
  });
  const first = [], second = [], history = [];
  const close = logs.watchWindow(snapshot => first.push(snapshot));
  logs.resume();
  close();
  logs.reader.stop();
  const reopen = logs.watchWindow(snapshot => second.push(snapshot));
  logs.resume();
  pending(page(0, 1));
  await tick();
  assert.deepEqual(first.map(s => s.entries.length), [0]);
  assert.deepEqual(second.map(s => s.entries.length), [0]);
  pending(page(0, 5));
  await tick();
  assert.deepEqual(first.map(s => s.entries.length), [0], 'a removed observer must not receive the next window');
  assert.deepEqual(second.map(s => s.entries.length), [0, 5]);
  const rows = visibleLogRows(logs.snapshot.entries, 'info', 'router');
  assert.deepEqual(rows.map(r => r.entry.seq), [1, 5]);
  assert.deepEqual(copyLogRows(rows).split('\n').map(s => s.split(' ').at(-1)), ['router', 'router']);
  logs.refreshHistory('attempt-1');
  assert.equal(reads, 0);
  const hide = logs.watchHistory(v => history.push(v));
  assert.equal(history.at(-1).liveKey, 'attempt-1');
  foreground = false;
  assert.equal(logs.refreshHistory('attempt-2'), undefined);
  assert.equal(reads, 1);
  foreground = true;
  fail = true;
  assert.equal(logs.refreshHistory(), history.at(-1), 'manual feedback uses the result of this read');
  assert.equal(history.at(-1).liveKey, 'attempt-2');
  assert.equal(history.at(-1).failed, true);
  assert.deepEqual(history.at(-1).groups, groups);
  fail = false;
  groups = [{ key: 'attempt-1', outcome: 'stopped' }];
  logs.refreshHistory();
  assert.equal(history.at(-1).failed, false);
  assert.equal(history.at(-1).groups[0].outcome, 'stopped');
  assert.throws(() => logs.clearHistory(), /clear/);
  assert.equal(history.at(-1).failed, false);
  assert.deepEqual(history.at(-1).groups, groups);
  clearFails = false;
  fail = true;
  logs.clearHistory();
  assert.deepEqual(history.at(-1), { liveKey: 'attempt-2', failed: true, groups: [] });
  fail = false;
  logs.refreshHistory();
  assert.deepEqual(history.at(-1), { liveKey: 'attempt-2', failed: false, groups: [] });
  const readsBeforeHide = reads;
  hide();
  logs.refreshHistory();
  assert.equal(reads, readsBeforeHide);
  logs.setAutomatic(true);
  const refresh = pending;
  const exporting = logs.reader.exportSnapshot();
  logs.setAutomatic(false);
  pending({ ...page(0, 6), latestSeq: 6 });
  assert.equal((await exporting).entries.length, 6);
  refresh(page(5, 1));
  await tick();
  assert.equal(logs.snapshot.entries.length, 5);
  logs.setAutomatic(true);
  logs.dispose();
  pending(page(5, 1));
  await tick();
  logs.watchHistory(() => assert.fail('late subscription'));
  logs.watchWindow(() => assert.fail('late subscription'));
  assert.equal(second.length, 2);
  reopen();
}

async function testStaleResponses() {
  for (const staleExport of [true, false]) {
    let visible;
    const queue = [];
    const reader = new UiLogReader({
      activeEpoch: () => 'live',
      publish: state => { visible = state; },
      pull: () => new Promise(resolve => queue.push(resolve))
    });
    const old = { ...page(0, 63, 19), latestSeq: 82 };
    const current = { ...page(50, 32), clearedThrough: 50, latestSeq: 82 };
    if (staleExport) {
      const pending = reader.exportSnapshot();
      reader.refresh();
      // Ordered replies in one event turn. Export has an extra Promise.race hop.
      queue.shift()(old);
      queue.shift()(current);
      await assert.rejects(pending, /log_session_changed/);
    } else {
      reader.refresh();
      const pending = reader.exportSnapshot();
      queue.pop()(current);
      const snapshot = await pending;
      assert.equal(snapshot.missed, 0);
      queue.shift()(old);
    }
    await tick();
    assert.deepEqual(visible.entries, current.entries);
    assert.equal(visible.missed, 0);
  }

  // Clearing part of an overwritten range must retain the gap above the clear.
  let visible;
  const queue = [];
  const reader = new UiLogReader({
    activeEpoch: () => 'live',
    publish: state => { visible = state; },
    pull: () => new Promise(resolve => queue.push(resolve))
  });
  reader.refresh();
  const pending = reader.exportSnapshot();
  queue.pop()({ ...page(10, 63, 9), clearedThrough: 10, latestSeq: 82 });
  assert.equal((await pending).missed, 9);
  queue.shift()({ ...page(0, 63, 19), latestSeq: 82 });
  await tick();
  assert.equal(visible.missed, 9);
}

async function testPublishedGaps() {
  let visible, floor = 0, epoch = 'vpn', fail = false;
  const reader = new UiLogReader({
    activeEpoch: () => epoch,
    publish: state => { visible = state; },
    pull: async (after, limit) => {
      if (fail) throw new Error('offline');
      const start = Math.max(after, floor);
      const dropped = Math.max(0, 19 - start);
      return { ...page(start, Math.min(limit, 1043 - start - dropped), dropped),
        clearedThrough: floor || undefined, latestSeq: 1043 };
    }
  });
  reader.refresh();
  await tick();
  assert.equal(visible.missed, 19);
  assert.equal(visible.entries.length, 256);
  for (const boundary of [10, 19, 25]) {
    floor = boundary;
    reader.refresh();
    await tick();
    const remaining = Math.max(19 - boundary, 0);
    assert.equal(visible.missed, remaining);
    assert.equal((await reader.exportSnapshot()).missed, remaining);
    fail = true;
    assert.equal((await reader.exportSnapshot()).missed, remaining);
    epoch = '';
    assert.equal((await reader.exportSnapshot()).missed, remaining);
    epoch = 'vpn';
    fail = false;
  }
}

async function testGapHistoryLimit() {
  let visible;
  const reader = new UiLogReader({
    activeEpoch: () => 'active',
    publish: state => { visible = state; },
    pull: async after => page(after, 1, after === 0 ? 10 : 1)
  });
  for (let i = 0; i < 513; i++) {
    reader.refresh();
    await tick();
  }
  assert.equal(visible.entries.length, 512);
  assert.equal(visible.missed, 512);
  reader.reset();
  reader.refresh();
  await tick();
  assert.equal(visible.missed, 10);
}

async function testClearedGaps() {
  let visible, fault = '', clock = 0;
  const reader = new UiLogReader({
    activeEpoch: () => 'active',
    now: () => clock,
    publish: value => { visible = value; },
    pull: async (after, limit) => {
      if (fault === 'unavailable') throw new Error('unavailable');
      if (fault === 'late' || fault === 'late-clear') {
        clock += 5100;
        const clearedThrough = fault === 'late-clear' ? 1000 : undefined;
        return { ...page(clearedThrough ?? 0, limit), latestSeq: 1074, mode: 'info', clearedThrough };
      }
      if (fault === 'cleared' && after === 882) {
        return { ...page(1074, 0), latestSeq: 1074, clearedThrough: 1074 };
      }
      return { ...page(after, limit, after === 0 ? 50 : 0), latestSeq: 1074 };
    }
  });
  reader.refresh();
  await tick();
  assert.equal(visible.missed, 50);
  fault = 'unavailable';
  const cached = await reader.exportSnapshot();
  assert.equal(cached.failed, true);
  assert.equal(cached.missed, 50);
  fault = 'late';
  const late = await reader.exportSnapshot();
  assert.equal(late.failed, true);
  assert.equal(late.missed, 50);
  assert.equal(late.mode, undefined);
  assert.deepEqual(late.entries, cached.entries);
  fault = 'late-clear';
  const afterClear = await reader.exportSnapshot();
  assert.equal(afterClear.missed, 0);
  assert.equal(afterClear.entries[0].seq, 1001);
  reader.reset();
  fault = 'cleared';
  reader.refresh();
  await tick();
  assert.deepEqual(visible, { entries: [], cleared: true, failed: false, missed: 0 });
}

async function testSharedClear() {
  let visible, floor = 0, epoch = 'live', failure = false;
  const reader = new UiLogReader({
    activeEpoch: () => epoch,
    publish: state => { visible = state; },
    pull: async (after, limit) => {
      if (failure && after >= floor + limit) throw new Error('no more pages');
      const first = Math.max(after, floor);
      return { ...page(first, Math.min(limit, 199 - first)), latestSeq: 199, clearedThrough: floor || undefined };
    }
  });
  reader.refresh();
  await tick();
  assert.equal(visible.entries.length, 199);
  // Another client clears a prefix. Even a partial export must prune that prefix
  // from both its confirmation cache and the surviving offline display.
  floor = 49;
  failure = true;
  const snapshot = await reader.exportSnapshot();
  assert.equal(snapshot.source, 'mixed');
  assert.equal(snapshot.failed, true);
  assert.deepEqual(snapshot.entries.map(e => e.seq), Array.from({ length: 150 }, (_, i) => 50 + i));
  assert.deepEqual(visible.entries, snapshot.entries);
  // A clear can be the entire response, with no newer entry to trigger publication.
  floor = 199;
  reader.refresh();
  await tick();
  assert.equal(visible.cleared, true);
  epoch = '';
  assert.deepEqual((await reader.exportSnapshot()).entries, []);
}

async function testExport() {
  let epoch = 'vpn';
  let latest;
  let end = 1024;
  let clock = 0;
  let floor = 0;
  let calls = [];
  let fault = '';
  const reader = new UiLogReader({
    activeEpoch: () => epoch,
    publish: value => { latest = value; },
    now: () => clock,
    clearThrough: async cursor => {
      if (fault === 'clear') throw new Error('no ack');
      floor = cursor;
      return { ...page(cursor, 0), clearedThrough: cursor, latestSeq: cursor };
    },
    pull: async (after, limit) => {
      calls.push(after);
      assert.equal(limit, 64);
      if (fault === 'change') epoch = 'new';
      if (fault === 'stop' && after > 0) reader.stop();
      if (fault === 'clear_mid_read' && after > 0) reader.clear();
      if (fault === 'expired' && after === 64) clock += 5001;
      if (fault === 'remote' && after === 64) floor = 64;
      if (fault === 'first' || (fault === 'late' && after >= 832)) throw new Error('failed');
      if (fault === 'transport' && after > 0) throw new Error('broken');
      if (fault === 'timeout') return new Promise(() => {});
      if (fault === 'gap' && after === 64) return { ...page(after, 64, 1000), latestSeq: 1200 };
      const start = Math.max(after, floor);
      const high = end + (fault === 'grow' && after > 0 ? 200 : 0);
      return { ...page(start, Math.min(limit, high - start)), latestSeq: high, mode: 'warn', clearedThrough: floor || undefined };
    }
  });
  // Export first, before the log page has ever been opened.
  fault = 'grow';
  const file = await reader.exportSnapshot();
  assert.equal(file.entries.length, 1024);
  assert.equal(file.entries.at(-1).seq, 1024);
  assert.equal(file.source, 'service');
  assert.equal(latest, undefined);
  assert.equal(calls.length, 16);
  for (fault of ['stop', 'clear_mid_read']) {
    calls = [];
    await assert.rejects(reader.exportSnapshot(), /log_session_changed/);
    assert.equal(calls.length, 2);
  }
  fault = 'expired';
  const expired = await reader.exportSnapshot();
  assert.equal(expired.failed, true);
  assert.equal(expired.entries.length, 64);
  fault = 'gap';
  const gap = await reader.exportSnapshot();
  assert.equal(gap.entries.length, 64);
  assert.equal(gap.missed, 960);
  fault = 'transport';
  const partial = await reader.exportSnapshot();
  assert.equal(partial.failed, true);
  assert.equal(partial.entries.length, 64);
  const timer = global.setTimeout;
  try {
    global.setTimeout = cb => timer(cb, 1);
    fault = 'timeout';
    assert.equal((await reader.exportSnapshot()).failed, true);
  } finally {
    global.setTimeout = timer;
  }
  fault = '';
  calls = [];
  reader.refresh();
  await tick();
  assert.equal(calls[0], 0);
  assert.equal(latest.entries.length, 256);
  fault = 'late';
  const merged = await reader.exportSnapshot();
  assert.equal(merged.failed, true);
  assert.equal(merged.source, 'mixed');
  assert.equal(merged.mode, 'warn');
  assert.deepEqual(merged.entries.map(e => e.seq), Array.from({ length: 1024 }, (_, i) => i + 1));
  fault = 'first';
  assert.deepEqual((await reader.exportSnapshot()).entries, latest.entries);
  fault = 'remote';
  await assert.rejects(reader.exportSnapshot(), /log_session_changed/);
  fault = 'clear';
  await assert.rejects(reader.clearDisplay(), /no ack/);
  assert.equal(latest.entries.length, 256);
  fault = '';
  await reader.clearDisplay();
  assert.equal(latest.cleared, true);
  end++;
  assert.deepEqual((await reader.exportSnapshot()).entries.map(row => row.seq), [1025]);
  assert.equal(latest.cleared, true);
  reader.reset();
  const restarted = await reader.exportSnapshot();
  assert.deepEqual(restarted.entries.map(row => row.seq), [1025]);
  assert.equal(restarted.missed, 0);
  reader.refresh();
  await tick();
  epoch = '';
  assert.equal((await reader.exportSnapshot()).source, 'cache');
  epoch = 'vpn';
  fault = 'change';
  await assert.rejects(reader.exportSnapshot(), /log_session_changed/);
}

async function testPublishErrors() {
  const unhandled = [];
  const listener = reason => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  const savedSetTimeout = global.setTimeout;
  const savedClearTimeout = global.clearTimeout;
  const scheduled = [];
  global.setTimeout = (cb, delay) => {
    const token = { cb, delay };
    scheduled.push(token);
    return token;
  };
  global.clearTimeout = token => {
    const idx = scheduled.indexOf(token);
    if (idx >= 0) scheduled.splice(idx, 1);
  };
  try {
    let failPublish = false;
    let stopOnPublish = false;
    let publishErrors = [];
    let reader;
    reader = new UiLogReader({
      activeEpoch: () => 'live',
      pull: async (after, limit) => page(after, Math.min(limit, 2)),
      onPublishError: err => publishErrors.push(err),
      publish: () => {
        if (stopOnPublish) {
          reader.stop();
          throw new Error('log publish during stop');
        }
        if (failPublish) {
          failPublish = false;
          throw new Error('log publish failed');
        }
      }
    });
    // 1) A throwing publish during automatic refresh still schedules the next timer.
    failPublish = true;
    reader.resume(true);
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(publishErrors.length, 1);
    assert.equal(publishErrors[0].message, 'log publish failed');
    assert.equal(scheduled.length, 1);
    // 2) Re-entrant stop inside a throwing publish does not schedule a timer.
    stopOnPublish = true;
    const next = scheduled.shift();
    next.cb();
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(publishErrors.length, 2);
    assert.equal(scheduled.length, 0);
    assert.deepEqual(unhandled, []);
  } finally {
    global.setTimeout = savedSetTimeout;
    global.clearTimeout = savedClearTimeout;
    process.off('unhandledRejection', listener);
  }
}

testRefresh().then(testNavigation).then(testExport).then(testSharedClear).then(testClearedGaps)
  .then(testStaleResponses).then(testPublishedGaps).then(testGapHistoryLimit).then(testPublishErrors)
  .then(() => console.log('PASS: bounded log refresh, filtering and lazy rows')).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
