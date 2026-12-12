const assert = require('node:assert/strict');
require('./resolve.cjs');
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
    onChangeError: ended => errors.push(ended),
    publish: state => states.push(state)
  });
  return { controller, reads, changes, states, errors, last: () => states.at(-1) };
}

async function main() {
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
  assert.deepEqual(errors, [true]);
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
  assert.deepEqual(errors, [true]);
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
