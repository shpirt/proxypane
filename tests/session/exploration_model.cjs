// Bounded UI model. Each edge is a user action or one external completion.
// The suffix identifies the request owner, even when a retry joins old cleanup.
const assert = require('node:assert/strict');

function successors({ attempt, phase }, limit) {
  const options = new Map();
  function add(action, next, owner = attempt) {
    const event = action + owner;
    assert.ok(!options.has(event), 'duplicate edge ' + event);
    options.set(event, { attempt: action === 'connect' ? owner : attempt, phase: next });
  }
  switch (phase) {
    case 'idle':
    // Cleanup here is after hello (waiting/Idle), before the stop reply.
    // While reconnecting, syncing only offers a repeated stop (out of scope).
    case 'cleanup':
      if (attempt < limit) add('connect', phase === 'idle' ? 'launching' : 'waiting', attempt + 1);
      if (phase === 'cleanup') add('cleaned', 'idle');
      break;
    case 'waiting':
      add('stop', 'joining');
      add('cleaned', 'launching', attempt - 1);
      break;
    case 'joining':
      add('cleaned', 'idle', attempt - 1);
      break;
    case 'launching':
      add('launched', 'online');
      add('rejected', 'idle');
      add('stop', 'cancelling');
      break;
    case 'online':
      add('stop', 'stopping');
      break;
    case 'cancelling':
      add('launched', 'cleanupOwed');
      add('rejected', 'stopping');
      add('stopped', 'awaitingLaunch');
      break;
    case 'awaitingLaunch':
      add('launched', 'cleanup');
      add('rejected', 'idle');
      break;
    case 'cleanupOwed':
      add('stopped', 'cleanup');
      break;
    case 'stopping':
      add('stopped', 'idle');
      break;
    default:
      assert.fail('unknown phase ' + phase);
  }
  return options;
}

const initial = { attempt: 0, phase: 'idle' };
const settled = state => state.phase === 'idle' || state.phase === 'online';

function explore(limit) {
  const paths = [], prefixes = new Set();
  const queue = [{ state: initial, path: [] }];
  for (const { state, path } of queue) {
    if (path.length && settled(state)) paths.push(path);
    const options = successors(state, limit);
    assert.ok(settled(state) || options.size, 'stranded at ' + path);
    for (const [event, next] of options) {
      const child = [...path, event];
      assert.ok(child.length <= 5 * limit, 'bound exceeded at ' + child);
      assert.ok(!prefixes.has(child.join(',')), 'duplicate prefix ' + child);
      prefixes.add(child.join(','));
      queue.push({ state: next, path: child });
    }
  }
  return { paths, prefixes };
}

function follow(path) {
  return path.reduce((state, event) => {
    const next = successors(state, 2).get(event);
    assert.ok(next, 'illegal event ' + event + ' in ' + state.phase);
    return next;
  }, initial);
}

const one = explore(1);
assert.deepEqual(one.paths.map(path => path.join(',')).sort(), [
  'connect1,rejected1',
  'connect1,launched1',
  'connect1,launched1,stop1,stopped1',
  'connect1,stop1,rejected1,stopped1',
  'connect1,stop1,stopped1,rejected1',
  'connect1,stop1,launched1,stopped1,cleaned1',
  'connect1,stop1,stopped1,launched1,cleaned1'
].sort());

const two = explore(2);
const keys = new Set(two.paths.map(path => path.join(',')));
assert.equal(keys.size, 7 + 6 * 7 + 2 * (7 + 1));
assert.equal(Math.max(...two.paths.map(path => path.length)), 10);
assert.deepEqual(explore(2).paths, two.paths);
// Independent cross-check: compose the seven verified single attempts.
// Only late success permits starting attempt 2 before the final cleanup.
const expected = new Set();
for (const first of one.paths) {
  expected.add(first.join(','));
  if (first.at(-1) === 'launched1') continue; // still online
  for (const retry of one.paths) {
    const second = retry.map(event => event.slice(0, -1) + '2');
    expected.add([...first, ...second].join(','));
    if (first.at(-1) === 'cleaned1') {
      expected.add([...first.slice(0, -1), 'connect2', 'cleaned1', ...second.slice(1)].join(','));
    }
  }
  if (first.at(-1) === 'cleaned1') {
    expected.add([...first.slice(0, -1), 'connect2', 'stop2', 'cleaned1'].join(','));
  }
}
assert.deepEqual(keys, expected);

for (const illegal of [
  'unknown', 'launched1', 'connect1,rejected1,rejected1',
  'connect1,stop1,stopped1,connect2',
  'connect1,stop1,launched1,cleaned1',
  'connect1,stop1,launched1,stopped1,connect2,cleaned2',
  'connect1,stop1,launched1,stopped1,connect2,stop2,stopped2'
]) assert.throws(() => follow(illegal.split(',')), /illegal event/);

for (const { paths, prefixes } of [one, two]) {
  const covered = new Set();
  for (const path of paths) {
    assert.ok(settled(follow(path)));
    for (let i = 1; i <= path.length; i++) covered.add(path.slice(0, i).join(','));
  }
  assert.deepEqual(covered, prefixes);
  console.log('PASS:', paths.length, 'paths,', prefixes.size, 'nonempty prefixes, max steps',
    Math.max(...paths.map(path => path.length)));
}

module.exports = { ...two, initial, successors };
