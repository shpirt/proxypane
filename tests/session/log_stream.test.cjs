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
