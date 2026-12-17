const assert = require('node:assert/strict');
const path = require('node:path');
const { output } = require('./resolve.cjs');
const { visibleNodeIndexes, filteredNodeMembers, sortedNodeMembers, nodeGridColumns } =
  require(path.join(output, 'apps/harmony/entry/src/main/ets/control/NodeList.js'));

// Width excludes both page and card padding. The last column needs no trailing gap.
assert.equal(nodeGridColumns(4 * 184 + 3 * 16, 4, 16, 1), 4);
assert.equal(nodeGridColumns(4 * 184 + 3 * 16 - 1, 4, 16, 1), 3);
assert.equal(nodeGridColumns(1440 - 64 - 48, 4, 16, 1), 4);
assert.equal(nodeGridColumns(960 - 64 - 48, 4, 16, 1.2), 3);
assert.equal(nodeGridColumns(600 - 48 - 32, 3, 12, 1), 2);
assert.equal(nodeGridColumns(599 - 32 - 24, 2, 8, 1), 2);
assert.equal(nodeGridColumns(320 - 32 - 24, 2, 8, 1), 2);
assert.equal(nodeGridColumns(320 - 32 - 24, 2, 8, 1.2), 1);
assert.equal(nodeGridColumns(0, 4, 16, 1), 4);

const member = (id, delayMs, type = 'direct') => ({ id, delayMs, type });
const group = { id: 'Work', members: [
  member('North', null), member('East', 30), member('West', 22), member('South', 30, 'vless')
] };
const empty = { id: 'empty', members: [] };
const groups = [empty, group];
const latency = { North: { status: 'timeout' }, West: { status: 'error' } };
const ids = items => items.map(item => item.id);
assert.deepEqual(visibleNodeIndexes(groups, '', 'default', {}), [0, 1]);
assert.deepEqual(visibleNodeIndexes(groups, ' WEST ', 'hide_timeout', latency), []);
assert.deepEqual(visibleNodeIndexes(groups, ' vLEss ', 'default', {}), [1]);
assert.deepEqual(ids(filteredNodeMembers(group, ' worK ', 'hide_timeout', latency)), ['East', 'South']);
assert.deepEqual(ids(sortedNodeMembers(group, '', 'latency_asc', {})), ['West', 'East', 'South', 'North']);
assert.deepEqual(ids(sortedNodeMembers(group, 'th', 'latency_asc', latency)), ['South', 'North']);
latency.North = { status: 'ok', delayMs: 1 };
assert.deepEqual(ids(sortedNodeMembers(group, 'th', 'latency_asc', latency)), ['North', 'South']);
assert.deepEqual(ids(group.members), ['North', 'East', 'West', 'South']);

const special = { id: 'special', members: [member('constructor', 11), member('__proto__', 3), member('toString', 7)] };
assert.deepEqual(ids(sortedNodeMembers(special, '', 'latency_asc', {})), ['__proto__', 'toString', 'constructor']);

let reads = 0;
const map = new Proxy({}, { get: () => { reads++; } });
const many = { id: 'all', members: Array.from({ length: 512 }, (_, i) => member(String(i), i * 197 % 997)) };
assert.deepEqual(visibleNodeIndexes([many], 'missing', 'hide_timeout', map), []);
assert.equal(reads, 0);
const sorted = sortedNodeMembers(many, '', 'latency_asc', map);
assert.deepEqual(sorted, many.members.slice().sort((a, b) => a.delayMs - b.delayMs));
assert.equal(reads, many.members.length);
console.log('PASS node filtering, stable latency order and one lookup per sorted member');
