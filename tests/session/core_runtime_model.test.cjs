// Executable specification only. A and B are abstract core IDs, never loadable paths.
// A step is one atomic decision. The work it authorizes completes in a later step.
const assert = require('node:assert/strict');

function processState(instance) {
  return { instance, core: null, phase: 'free' };
}

function use(p, core) {
  if (!['A', 'B'].includes(core)) return 'reject';
  if (p.core && p.core !== core) return 'reject';
  if (p.phase === 'free') {
    p.core = core;
    p.phase = 'loading';
    return 'load';
  }
  return { loading: 'join', ready: 'reuse', failed: 'reject' }[p.phase];
}

function loaded(p, instance, ok) {
  if (p.instance !== instance || p.phase !== 'loading') return;
  p.phase = ok ? 'ready' : 'failed';
}

// Linearize two requests either side of the first completion, including failure.
for (const first of ['A', 'B']) {
  for (const second of ['A', 'B']) {
    for (const ok of [false, true]) {
      for (const concurrent of [false, true]) {
        const trace = JSON.stringify({ first, second, ok, concurrent });
        const p = processState(1);
        assert.equal(use(p, 'unknown'), 'reject');
        assert.equal(use(p, first), 'load', trace);
        if (!concurrent) loaded(p, 1, ok);
        const expected = first !== second ? 'reject' : concurrent ? 'join' : ok ? 'reuse' : 'reject';
        assert.equal(use(p, second), expected, trace);
        if (concurrent) loaded(p, 1, ok);
        loaded(p, 1, !ok); // duplicate completion cannot reverse the first result
        assert.equal(use(p, first), ok ? 'reuse' : 'reject', trace);
        assert.equal(use(p, first === 'A' ? 'B' : 'A'), 'reject', trace);
        assert.equal(p.core, first, trace);
      }
    }
  }
}

function initial() {
  return { phase: 'stable', op: 0, active: 'A', target: null,
    ui: { instance: 1, core: 'A', phase: 'ready' }, extension: 'A' };
}

// Evidence is scoped to the old instance. Unknown identity includes PID reuse.
function exited(e) {
  return e.absent || (e.known && e.gone && e.unlocked);
}

function step(s, event, e = {}) {
  if (event === 'switch') {
    if (s.phase !== 'stable' || (e.target === s.active && !e.rehearse)) return 'ignore';
    if (!['A', 'B'].includes(e.target)) return 'reject';
    s.op++;
    s.target = e.target;
    s.phase = 'saving';
    return 'saveIntent';
  }
  if (event === 'attach') {
    if (e.op !== s.op || e.instance !== s.ui.instance) return 'reject';
    if (s.phase !== 'stable' || e.core !== s.active || s.ui.phase !== 'ready') return 'reject';
    s.extension = e.core;
    return 'allow';
  }
  if (e.op !== s.op || e.instance !== s.ui.instance) return 'ignore';
  if (['death', 'unknown'].includes(event) && s.phase !== 'stable') {
    // No automatic rollback or retry until durable state and owners are reconciled.
    s.phase = 'blocked';
    return 'recover';
  }
  if ((s.phase === 'saving' && event === 'writeFailed') ||
      (s.phase === 'stopping' && event === 'cancel') ||
      (s.phase === 'restarting' && event === 'refused')) {
    s.phase = 'aborting';
    return 'clearIntent';
  }
  if (s.phase === 'aborting' && event === 'cleared') {
    s.phase = 'stable';
    s.target = null;
    return 'retain';
  }
  if (s.phase === 'saving' && event === 'saved') {
    s.phase = 'stopping';
    return 'stop';
  }
  if (s.phase === 'stopping' && event === 'released') {
    s.phase = 'checking';
    return 'verifyExit';
  }
  if (s.phase === 'checking' && event === 'extensionExit') {
    if (!exited(e) || (e.absent && s.extension)) return 'wait';
    s.extension = null;
    s.phase = 'restarting';
    return 'restart';
  }
  // No success callback from the old UI is required. The new UI checks both roles.
  if (s.phase === 'restarting' && event === 'takeover') {
    if (!e.next || e.next === s.ui.instance || e.absent || !exited(e) || !e.extensionClear) return 'wait';
    s.ui = processState(e.next);
    s.phase = 'loading';
    return use(s.ui, s.target);
  }
  if (s.phase === 'loading' && event === 'loaded') {
    loaded(s.ui, e.instance, e.ok);
    s.phase = e.ok ? 'committing' : 'blocked';
    return e.ok ? 'commit' : 'recover';
  }
  if (s.phase === 'committing' && event === 'committed') {
    if (!e.ok) {
      s.phase = 'blocked';
      return 'recover';
    }
    s.active = s.target;
    s.target = null;
    s.phase = 'stable';
    return 'publish';
  }
  return 'ignore';
}

const proof = { known: true, gone: true, unlocked: true };
const path = [
  ['switch', 'saveIntent', { target: 'B' }], ['saved', 'stop'], ['released', 'verifyExit'],
  ['extensionExit', 'restart', proof], ['takeover', 'load', { ...proof, next: 2, extensionClear: true }],
  ['loaded', 'commit', { ok: true }], ['committed', 'publish', { ok: true }]
];

function check(s, event, effect, fields = {}) {
  const before = structuredClone(s);
  const input = { op: s.op, instance: s.ui.instance, ...fields };
  const result = step(s, event, input);
  const trace = JSON.stringify({ before, event, input });
  assert.equal(result, effect, trace);
  if (['ignore', 'reject', 'wait'].includes(effect)) assert.deepEqual(s, before, trace);
  if (result !== 'publish') assert.equal(s.active, before.active, trace);
  if (s.extension) assert.equal(s.extension, s.ui.core, trace);
}

function prefix(n) {
  const s = initial();
  for (const args of path.slice(0, n)) check(s, ...args);
  return s;
}

// Inject one competing event at every boundary, then finish the original trace.
for (let n = 1; n < path.length; n++) {
  const s = prefix(n);
  check(s, 'switch', 'ignore', { target: 'B' });
  for (const core of ['A', 'B']) check(s, 'attach', 'reject', { core });
  const [event, , fields] = path[n];
  if (n < 6) check(s, 'committed', 'ignore', { ok: true });
  if (n < 5) check(s, 'loaded', 'ignore', { ok: true });
  check(s, event, 'ignore', { ...fields, op: 0 });
  check(s, event, 'ignore', { ...fields, instance: 99 });
  for (const args of path.slice(n)) check(s, ...args);
  assert.equal(s.active, 'B');
  check(s, 'attach', 'reject', { core: 'A' });
  check(s, 'attach', 'allow', { core: 'B' });

  for (const interruption of ['death', 'unknown']) {
    const interrupted = prefix(n);
    check(interrupted, interruption, 'recover');
    check(interrupted, event, 'ignore', fields);
    check(interrupted, 'attach', 'reject', { core: 'A' });
  }
}

for (const missing of ['known', 'gone', 'unlocked']) {
  check(prefix(3), 'extensionExit', 'wait', { ...proof, [missing]: false });
  check(prefix(4), 'takeover', 'wait', { ...path[4][2], [missing]: false });
}
check(prefix(3), 'extensionExit', 'wait', { absent: true });
const idle = initial();
idle.extension = null;
for (const args of path.slice(0, 3)) check(idle, ...args);
check(idle, 'extensionExit', 'restart', { absent: true });
check(prefix(4), 'takeover', 'wait', { ...path[4][2], extensionClear: false });
check(prefix(4), 'takeover', 'wait', { ...path[4][2], next: 1 });
check(initial(), 'switch', 'ignore', { target: 'A' });
check(initial(), 'switch', 'reject', { target: 'unknown' });

// Same-core device rehearsal must still cross a process boundary.
const rehearsal = initial();
check(rehearsal, 'switch', 'saveIntent', { target: 'A', rehearse: true });
for (const args of path.slice(1)) check(rehearsal, ...args);
assert.deepEqual(rehearsal.ui, { instance: 2, core: 'A', phase: 'ready' });
assert.equal(rehearsal.active, 'A');
check(rehearsal, 'attach', 'reject', { core: 'A', instance: 1 });
check(rehearsal, 'attach', 'reject', { core: 'A', op: 0 });
check(rehearsal, 'attach', 'allow', { core: 'A' });

for (const [n, refusal] of [[1, 'writeFailed'], [2, 'cancel'], [4, 'refused']]) {
  const s = prefix(n);
  check(s, refusal, 'clearIntent');
  check(s, 'cleared', 'retain');
  check(s, 'switch', 'saveIntent', { target: 'B' });
  check(s, 'saved', 'ignore', { op: 1 });
  check(s, 'saved', 'stop');
}
for (const n of [5, 6]) {
  const s = prefix(n);
  check(s, path[n][0], 'recover', { ok: false });
  assert.equal(use(s.ui, 'A'), 'reject');
  check(s, 'attach', 'reject', { core: 'B' });
  check(s, 'committed', 'ignore', { ok: true });
}
console.log('PASS: bounded core binding and restart handoff model');
