const assert = require('node:assert/strict');
const { output } = require('./resolve.cjs');
const { EntryLifecycle } = require(require('node:path').join(output,
  'apps/harmony/entry/src/main/ets/control/EntryLifecycle.js'));
const { UiConnectionsController } = require('@proxypane/contract');

const flush = () => new Promise(resolve => setImmediate(resolve));
const record = id => ({ id, closedAtMs: null });
const timers = new Set();
global.setTimeout = cb => { timers.add(cb); return cb; };
global.clearTimeout = cb => { timers.delete(cb); };
function tick() {
  assert.equal(timers.size, 1);
  const [cb] = timers;
  timers.delete(cb);
  cb();
}
function harness() {
  const reads = [], changes = [], states = [], errors = [];
  const wait = (queue, detail) => new Promise((resolve, reject) => queue.push({ detail, resolve, reject }));
  const controller = new UiConnectionsController({
    counts: () => wait(reads, 'counts'),
    list: current => wait(reads, current),
    change: args => wait(changes, args),
    onChangeError: key => errors.push(key),
    publish: state => states.push(state)
  });
  return { controller, reads, changes, states, errors, last: () => states.at(-1) };
}

async function testNavigation() {
  const { controller, reads, last } = harness();
  let paused = false;
  const noop = () => {};
  const sync = () => controller.sync('A', entry.connectionView(3, paused));
  const entry = new EntryLifecycle({
    syncConnections: sync, resumeSession: noop, pauseSession: noop, refreshPermission: noop,
    refreshProcessHistory: noop, resumeLogs: noop, stopLogs: noop, disposeLogs: noop
  });
  entry.show();
  assert.equal(reads[0].detail, 'counts');
  entry.setRootVisible(false);
  entry.setConnectionsVisible(true);
  reads.shift().resolve({ active: 12, closed: 1, all: 13 });
  await flush();
  assert.equal(last().counts, undefined);
  reads.shift().resolve([record('visible')]);
  await flush();
  paused = true;
  sync();
  entry.hide();
  entry.onAbilityForeground();
  assert.equal(reads.length, 0);
  assert.equal(timers.size, 0);
  entry.setConnectionsVisible(false);
  entry.setRootVisible(true);
  assert.equal(reads[0].detail, 'counts');
  reads.shift().resolve({ active: 2, closed: 1, all: 3 });
  await flush();
  assert.equal(last().counts.active, 2);
  entry.setRootVisible(false);
  entry.setConnectionsVisible(true);
  assert.equal(last().records[0].id, 'visible');
  assert.equal(reads.length, 0);
  paused = false;
  sync();
  assert.equal(reads.length, 1);
  entry.dispose();
  controller.dispose();
  reads.shift().resolve([]);
  await flush();
  assert.equal(last().records[0].id, 'visible');
  assert.equal(timers.size, 0);
}

async function testReadFeedback() {
  const { controller, reads, errors, last } = harness();
  controller.sync('A', 'list');
  reads.shift().reject(new Error('private detail'));
  await flush();
  assert.equal(last().hasSnapshot, false);
  assert.equal(last().loading, false);
  assert.equal(last().failures, 1);
  controller.sync('A', 'paused');
  assert.equal(timers.size, 0);
  controller.sync('A', 'list');
  assert.equal(last().loading, false, 'automatic retries must not flash the initial loading state');
  assert.equal(last().failures, 1, 'resuming polling does not confirm a list');
  reads.shift().resolve([]);
  await flush();
  assert.equal(last().hasSnapshot, true);
  assert.equal(last().failures, 0);
  assert.deepEqual(last().counts, { active: 0, closed: 0, all: 0 });

  tick();
  reads.shift().reject(new Error('timeout'));
  await flush();
  assert.equal(last().failures, 1);
  assert.equal(last().hasSnapshot, true, 'a successful empty snapshot remains valid');
  assert.deepEqual(last().records, []);
  tick();
  reads.shift().resolve([record('visible')]);
  await flush();
  const complete = last();
  assert.equal(complete.failures, 0);
  tick();
  reads.shift().reject(new Error('connections_too_large'));
  await flush();
  assert.equal(last().failures, 1, 'the first failure prevents close-all without a delay indicator');
  tick();
  reads.shift().reject(new Error('timeout'));
  await flush();
  assert.equal(last().failures, 2, 'a second consecutive failure warrants a delay indicator');
  assert.equal(last().records, complete.records);
  assert.equal(last().counts, complete.counts);
  assert.equal(last().nowMs, complete.nowMs);
  controller.sync('A', 'summary');
  reads.shift().resolve({ active: 9, closed: 0, all: 9 });
  await flush();
  assert.equal(last().failures, 2, 'summary counts do not confirm a list');
  controller.sync('A', 'list');
  reads.shift().resolve([record('fresh')]);
  await flush();
  assert.equal(last().failures, 0);
  assert.equal(last().records[0].id, 'fresh');
  assert.deepEqual(errors, []);
  controller.dispose();
}

async function testPauseAfterChange() {
  for (const queued of [false, true]) {
    const { controller, reads, changes, last } = harness();
    controller.sync('A', 'list');
    reads.shift().resolve([record('first')]);
    await flush();
    if (queued) tick();
    const close = controller.change({ action: 'close', id: 'first' });
    changes.shift().resolve();
    await close;
    controller.sync('A', 'paused');
    if (queued) {
      const outdated = reads.shift();
      assert.equal(outdated.detail(), false);
      outdated.resolve([record('stale')]);
      await flush();
    }
    assert.equal(reads.length, 1, 'a close requires one follow-up even when already reading');
    const followUp = reads.shift();
    assert.equal(followUp.detail(), true, 'pausing must preserve the post-close read');
    followUp.resolve([]);
    await flush();
    assert.equal(last().counts.active, 0);
    assert.equal(reads.length, 0);
    assert.equal(timers.size, 0);
    controller.dispose();
  }
}

async function testChangeFeedback() {
  const { controller, reads, changes, errors, last } = harness();
  const rows = [record('first'), { id: 'closed', closedAtMs: 1 }];
  controller.sync('A', 'paused');
  controller.refresh();
  assert.equal(last().loading, true);
  reads.shift().resolve(rows);
  await flush();
  const args = { action: 'close', id: 'first' };
  const close = controller.change(args);
  controller.sync('A', 'list');
  controller.sync('A', 'paused');
  assert.equal(reads.length, 0, 'changing polling during a write must wait for its result');
  await controller.change(args);
  assert.equal(changes.length, 1);
  changes.shift().reject(new Error('private detail'));
  await close;
  assert.deepEqual(errors, ['close_connection_failed']);
  assert.equal(last().busy, false);
  assert.equal(last().records, rows);
  reads.shift().resolve(rows);
  await flush();
  const retry = controller.change(args);
  assert.deepEqual(changes[0].detail, args);
  changes.shift().resolve();
  await retry;
  reads.shift().resolve([rows[1]]);
  await flush();
  assert.deepEqual(errors, ['close_connection_failed']);
  assert.equal(last().counts.active, 0);

  const clear = controller.change({ action: 'clear_closed' });
  changes.shift().reject(new Error('connection_not_found'));
  await clear;
  reads.shift().resolve([rows[1]]);
  await flush();
  assert.deepEqual(errors, ['close_connection_failed', 'clear_closed_connections_failed']);
  const late = controller.change({ action: 'clear_closed' });
  controller.sync('A', 'hidden');
  controller.sync('A', 'paused');
  changes.shift().reject(new Error('offline'));
  await late;
  assert.equal(last().busy, false);
  assert.equal(errors.length, 2, 'a previous page cannot report a late error');
  controller.dispose();
}

async function testNotificationFailure() {
  const reports = [];
  let notifications = 0;
  let last;
  const controller = new UiConnectionsController({
    counts: async () => ({}),
    list: async () => [record('active')],
    change: async () => { throw new Error('private detail'); },
    onChangeError: () => {
      notifications++;
      throw new Error('notification failed');
    },
    onPublishError: error => reports.push(error.message),
    publish: state => { last = state; }
  });
  controller.sync('A', 'list');
  await flush();
  await controller.change({ action: 'close', id: 'active' });
  await flush();
  assert.equal(notifications, 1);
  assert.deepEqual(reports, ['notification failed']);
  assert.equal(last.busy, false);
  assert.equal(timers.size, 1);
  controller.dispose();
}

async function testPausedFollowUpFailure() {
  const { controller, reads, changes, errors, last } = harness();
  controller.sync('A', 'list');
  reads.shift().resolve([record('first')]);
  await flush();
  controller.sync('A', 'paused');
  const close = controller.change({ action: 'close', id: 'first' });
  changes.shift().resolve();
  await close;
  reads.shift().reject(Error('busy'));
  await flush();
  assert.deepEqual(errors, ['connection_changed_list_stale']);
  assert.equal(last().counts.active, 1);
  assert.equal(timers.size, 0);
  controller.sync('A', 'list');
  reads.shift().resolve([]);
  await flush();
  assert.equal(last().counts.active, 0);
  assert.equal(timers.size, 1);
  controller.dispose();
}

async function testPausedCloseAllFailure() {
  const { controller, reads, changes, errors, last } = harness();
  controller.sync('A', 'paused');
  controller.refresh();
  reads.shift().resolve([record('first'), record('second')]);
  await flush();
  const closing = controller.change({ action: 'close_all' });
  await controller.change({ action: 'close_all' });
  assert.equal(changes.length, 1);
  assert.equal(last().busy, true);
  changes.shift().reject(new Error('offline'));
  await closing;
  assert.deepEqual(errors, ['close_all_connections_failed']);
  assert.equal(last().busy, false);
  assert.equal(reads.length, 1);
  reads.shift().reject(new Error('timeout'));
  await flush();
  assert.deepEqual(last().records, [record('first'), record('second')]);
  assert.deepEqual(last().counts, { active: 2, closed: 0, all: 2 });
  assert.deepEqual(errors, ['close_all_connections_failed'], 'the failed action already reported an error');
  controller.refresh();
  reads.shift().resolve([{ id: 'first', closedAtMs: 1 }, record('second')]);
  await flush();
  assert.deepEqual(last().counts, { active: 1, closed: 1, all: 2 });
  assert.equal(last().failures, 0);
  assert.equal(timers.size, 0);
  controller.dispose();
}

async function testPublishErrors() {
  const unhandled = [];
  const listener = reason => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  try {
    // 1) A throwing publish during polling reports onPublishError and keeps polling alive.
    let failPublish = false;
    let publishErrors = [];
    let throwInErrorHook = false;
    const reads = [];
    let controller;
    let disposeOnPublish = false;
    controller = new UiConnectionsController({
      counts: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
      list: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
      change: async () => {},
      onChangeError: () => {},
      onPublishError: err => {
        publishErrors.push(err);
        if (throwInErrorHook) throw new Error('hook failed');
      },
      publish: () => {
        if (disposeOnPublish) {
          controller.dispose();
          throw new Error('publish during dispose');
        }
        if (failPublish) {
          failPublish = false;
          throw new Error('publish failed');
        }
      }
    });
    controller.sync('A', 'list');
    failPublish = true;
    reads.shift().resolve([record('first')]);
    await flush();
    assert.equal(publishErrors.length, 1);
    assert.equal(publishErrors[0].message, 'publish failed');
    assert.equal(timers.size, 1);
    tick();
    assert.equal(reads.length, 1);
    // 2) Throwing onPublishError itself also keeps polling alive.
    failPublish = true;
    throwInErrorHook = true;
    reads.shift().resolve([record('second')]);
    await flush();
    assert.equal(publishErrors.length, 2);
    assert.equal(timers.size, 1);
    throwInErrorHook = false;
    tick();
    // 3) Re-entrant dispose inside a throwing publish does not schedule a new timer.
    disposeOnPublish = true;
    reads.shift().resolve([record('third')]);
    await flush();
    assert.equal(publishErrors.length, 3);
    assert.equal(timers.size, 0);
    assert.equal(reads.length, 0);
    // 4) Re-entrant dispose during initial request() publish must not invoke list().
    {
      const reads2 = [];
      let c2;
      c2 = new UiConnectionsController({
        counts: () => new Promise((resolve, reject) => reads2.push({ resolve, reject })),
        list: () => new Promise((resolve, reject) => reads2.push({ resolve, reject })),
        change: async () => {},
        onChangeError: () => {},
        publish: () => {
          c2.dispose();
          throw new Error('initial publish dispose');
        }
      });
      c2.sync('A', 'list');
      assert.equal(reads2.length, 0);
      assert.equal(timers.size, 0);
    }
    // 5) Re-entrant dispose during change() publish must not invoke ports.change().
    {
      const reads3 = [], changes3 = [];
      let disposeNext = false;
      let c3;
      c3 = new UiConnectionsController({
        counts: () => new Promise((resolve, reject) => reads3.push({ resolve, reject })),
        list: () => new Promise((resolve, reject) => reads3.push({ resolve, reject })),
        change: async args => { changes3.push(args); },
        onChangeError: () => {},
        publish: () => {
          if (disposeNext) {
            disposeNext = false;
            c3.dispose();
            throw new Error('change publish dispose');
          }
        }
      });
      c3.sync('A', 'list');
      reads3.shift().resolve([record('a1')]);
      await flush();
      disposeNext = true;
      await c3.change({ action: 'close_all' });
      assert.equal(changes3.length, 0);
      assert.equal(reads3.length, 0);
      assert.equal(timers.size, 0);
    }
    // 6) Re-entrant session switch (A -> B) during change() publish must not apply A's close_all to B.
    {
      const reads4 = [], changes4 = [];
      let switchNext = false;
      let lastState;
      let c4;
      c4 = new UiConnectionsController({
        counts: () => new Promise((resolve, reject) => reads4.push({ resolve, reject })),
        list: () => new Promise((resolve, reject) => reads4.push({ resolve, reject })),
        change: async args => { changes4.push(args); },
        onChangeError: () => {},
        publish: state => {
          lastState = state;
          if (switchNext) {
            switchNext = false;
            c4.sync('B', 'list');
            throw new Error('change publish switch');
          }
        }
      });
      c4.sync('A', 'list');
      reads4.shift().resolve([record('a1')]);
      await flush();
      switchNext = true;
      await c4.change({ action: 'close_all' });
      assert.equal(changes4.length, 0);
      assert.equal(reads4.length, 1);
      assert.equal(lastState.busy, false);
      c4.dispose();
    }
    // 7) Re-entrant same-session hide during change() publish skips ports.change() and resets busy.
    {
      const reads5 = [], changes5 = [];
      let hideNext = false;
      let lastState;
      let c5;
      c5 = new UiConnectionsController({
        counts: () => new Promise((resolve, reject) => reads5.push({ resolve, reject })),
        list: () => new Promise((resolve, reject) => reads5.push({ resolve, reject })),
        change: async args => { changes5.push(args); },
        onChangeError: () => {},
        publish: state => {
          lastState = state;
          if (hideNext) {
            hideNext = false;
            c5.sync('A', 'hidden');
            throw new Error('change publish hide');
          }
        }
      });
      c5.sync('A', 'list');
      reads5.shift().resolve([record('a1')]);
      await flush();
      hideNext = true;
      await c5.change({ action: 'close_all' });
      assert.equal(changes5.length, 0);
      assert.equal(lastState.busy, false);
      c5.sync('A', 'list');
      await c5.change({ action: 'close_all' });
      assert.equal(changes5.length, 1);
      c5.dispose();
    }
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', listener);
  }
}

async function main() {
  await testNavigation();
  await testReadFeedback();
  await testChangeFeedback();
  await testPauseAfterChange();
  await testNotificationFailure();
  await testPausedCloseAllFailure();
  await testPausedFollowUpFailure();
  await testPublishErrors();
  const { controller: c, reads, changes, errors, last, states } = harness();
  c.sync('', 'list');
  c.sync('A', 'hidden');
  assert.equal(reads.length, 0);
  c.sync('A', 'summary');
  c.sync('A', 'summary');
  assert.equal(reads.length, 1);
  assert.equal(reads[0].detail, 'counts');
  c.sync('A', 'list');
  assert.equal(last().loading, true);
  assert.equal(reads.length, 1);
  reads.shift().resolve({ active: 99 });
  await flush();
  assert.equal(last().counts, undefined);
  reads.shift().resolve([record('first'), { id: 'closed', closedAtMs: 1 }]);
  await flush();
  assert.deepEqual(last().counts, { active: 1, closed: 1, all: 2 });
  const snapshot = last();
  tick();
  assert.equal(snapshot, last()); // polling never publishes an extra loading frame
  const late = reads.shift();
  assert.ok(late.detail());
  c.sync('A', 'paused');
  assert.equal(late.detail(), false);
  late.resolve([record('late')]);
  await flush();
  assert.equal(last().records[0].id, 'first');
  assert.equal(timers.size, 0);
  c.refresh();
  c.refresh();
  c.refresh();
  assert.equal(reads.length, 1);
  reads.shift().reject(new Error('timeout'));
  await flush();
  assert.equal(last().failures, 1);
  assert.equal(snapshot.failures, 0);
  assert.equal(last().hasSnapshot, true);
  assert.equal(reads.length, 1);
  reads.shift().resolve([record('manual')]);
  await flush();
  assert.equal(last().failures, 0);
  assert.equal(timers.size, 0);

  // Mutations invalidate older reads and refresh once, even while paused.
  c.refresh();
  const first = c.change({ action: 'close', id: 'manual' });
  await c.change({ action: 'clear_closed' });
  assert.equal(changes.length, 1);
  assert.equal(last().busy, true);
  changes.shift().reject(new Error('connection_not_found'));
  await first;
  assert.deepEqual(errors, ['this_connection_has_ended']);
  assert.equal(last().busy, false);
  reads.shift().resolve([]);
  await flush();
  assert.equal(last().records[0].id, 'manual');
  reads.shift().resolve([]);
  await flush();
  assert.deepEqual(last().records, []);
  assert.equal(timers.size, 0);

  // A queued manual read cannot restart polling in the background.
  c.sync('A', 'list');
  c.refresh();
  c.sync('A', 'hidden');
  const hidden = last();
  reads.shift().reject(new Error('offline'));
  await flush();
  assert.equal(reads.length, 0);
  assert.equal(last(), hidden);
  assert.equal(timers.size, 0);

  c.sync('A', 'list');
  c.sync('A', 'summary');
  reads.shift().resolve([record('hidden')]);
  await flush();
  assert.deepEqual(last().records, []);
  assert.equal(reads[0].detail, 'counts');
  reads.shift().reject(new Error('offline'));
  await flush();
  assert.equal(last().counts, undefined);
  tick();
  reads.shift().resolve({ active: 5 });
  await flush();
  assert.equal(last().counts.active, 5);

  c.sync('A', 'list');
  const oldChange = c.change({ action: 'close_all' });
  c.sync('B', 'list');
  assert.equal(last().hasSnapshot, false);
  assert.equal(last().counts, undefined);
  assert.equal(last().busy, false);
  changes.shift().reject(new Error('offline'));
  await oldChange;
  assert.deepEqual(errors, ['this_connection_has_ended']);
  reads.shift().resolve([record('A')]);
  await flush();
  assert.equal(last().loading, true);
  reads.shift().resolve([record('B')]);
  await flush();
  assert.equal(last().records[0].id, 'B');
  c.sync('', 'list');
  assert.equal(last().hasSnapshot, false);
  assert.deepEqual(last().records, []);
  assert.equal(timers.size, 0);

  c.sync('C', 'list');
  const lastChange = c.change({ action: 'clear_closed' });
  c.dispose();
  const count = states.length;
  c.sync('D', 'list');
  c.refresh();
  reads.shift().resolve([record('C')]);
  changes.shift().resolve();
  await lastChange;
  await flush();
  assert.equal(states.length, count);
  assert.equal(reads.length, 0);
  assert.equal(timers.size, 0);
  console.log('PASS: connection views, late replies, queued reads, changes and teardown');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
