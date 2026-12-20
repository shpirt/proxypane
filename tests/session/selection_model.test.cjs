// Bounded model of one Home selection. Only an already-running session can own the write.
// Each event is an external input; the model never reads a controller or its guards.
const assert = require('node:assert/strict');
const fail = require('../mutation_failure.cjs');
const { makeRouting, makeSnapshot, setupHarness } = require('./ui_harness.cjs');

const initial = { phase: 'idle', change: '', sent: false, committed: false, error: false };
const invalidating = ['epoch', 'revision', 'operation', 'stop'];
const changes = [...invalidating, 'selectedOnly', 'nodesTap'];

function enabled(s) {
  if (s.phase === 'idle') return ['tap'];
  if (s.phase === 'done') return [];
  const replies = s.phase === 'validating' ? ['approve', 'refuse'] : ['success', 'failure'];
  return s.change ? replies : [...replies, ...changes];
}

function step(s, event) {
  if (event === 'tap') return { ...s, phase: 'validating' };
  if (changes.includes(event)) return { ...s, change: event };
  // Changing the picker alone does not replace the running owner.
  if (invalidating.includes(s.change)) return { ...s, phase: 'done' };
  if (event === 'approve') return { ...s, phase: 'selecting', sent: true };
  return { ...s, phase: 'done', committed: event === 'success', error: event !== 'success' };
}

// Keep distinct histories, even when their final model states coincide.
function traces(s = initial, prefix = []) {
  const choices = enabled(s);
  return choices.length ? choices.flatMap(e => traces(step(s, e), [...prefix, e])) : [prefix];
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

async function driver() {
  const validation = deferred(), reply = deferred();
  let armed = false;
  const events = [];
  const h = setupHarness({
    validate: () => armed ? validation.promise : '',
    onProcessEvent: (_, kind) => events.push(kind)
  });
  const { client, session, nodesCtrl } = h;
  session.setSelectedProfile('prof-a', makeRouting(), 'hk-01');
  await session.applyPolicyChange({ ...session.currentPolicy(), routingMode: 'global' });
  assert.equal(await session.connectVpn(), true);
  await nodesCtrl.loadGroups();
  await flush();
  armed = true;
  events.length = h.toasts.length = h.calls.length = h.persistedPolicies.length = h.persistedNodes.length = 0;
  const op = session.getOperationId();
  let finished = false;
  client.selectNode = async (group, node) => {
    h.calls.push(['selectNode', group, node]);
    // A late success modifies only the service object that accepted the RPC.
    const accepted = client.groupsPages[0].groups[0];
    await reply.promise;
    accepted.selected = node;
    return makeSnapshot('session', 'Connected', op);
  };

  async function dispatch(event) {
    switch (event) {
      case 'tap':
        session.selectGlobalOutbound('jp-01').then(() => { finished = true; }).catch(fail);
        break;
      case 'approve': validation.resolve(''); break;
      case 'refuse': validation.resolve('invalid_config'); break;
      case 'success': reply.resolve(); break;
      case 'failure': reply.reject(new Error('core_error')); break;
      case 'nodesTap': nodesCtrl.runSelectNode('Proxy', 'hk-01'); break;
      case 'stop': assert.equal(await session.disconnectVpn(), true); break;
      case 'selectedOnly':
        h.setSelectedRef('prof-b:r1');
        session.setSelectedProfile('prof-b', makeRouting(), 'hk-01');
        break;
      case 'revision':
      case 'operation':
      case 'epoch': {
        const ref = event === 'revision' ? 'prof-a:r2' : 'prof-a:r1';
        if (event === 'epoch') client.epoch = 'epoch-2';
        h.setSelectedRef(ref);
        client.groupsPages = structuredClone(client.groupsPages);
        session.observeSnapshot({
          ...makeSnapshot('session', 'Connected', event === 'operation' ? 'op-new' : op), profileRef: ref
        });
        break;
      }
      default: assert.fail(event);
    }
    await flush();
  }

  function observe() {
    const ui = session.snapshot();
    return {
      commands: h.calls.filter(([k]) => ['validateProfilePolicy', 'selectNode', 'startVpnExtension', 'start', 'stop', 'reload', 'setMode'].includes(k))
        .map(([k, a, b]) => k === 'validateProfilePolicy' ? [k, b, a.globalOutbound] : k === 'selectNode' ? [k, a, b] : [k]),
      home: ui.globalOutbound,
      node: nodesCtrl.snapshot().nodeGroups[0]?.selected,
      events, toasts: h.toasts.length,
      error: !!ui.userErrorText,
      policies: h.persistedPolicies.map(p => p.globalOutbound),
      saved: h.persistedNodes,
      busy: ui.switchingPolicy,
      reserved: session.isGlobalSelectionBusy('Proxy'),
      finished
    };
  }

  return { dispatch, observe, dispose: () => { nodesCtrl.dispose(); session.dispose(); } };
}

function expected(s) {
  const commands = [['validateProfilePolicy', 'prof-a:r1', 'jp-01']];
  if (s.sent) commands.push(['selectNode', 'Proxy', 'jp-01']);
  if (s.change === 'stop') commands.push(['stop']);
  const member = s.committed ? 'jp-01' : 'hk-01';
  const busy = s.phase !== 'done';
  return {
    commands, home: member, node: s.change === 'stop' ? undefined : member, error: s.error,
    events: s.change === 'stop' ? ['stop', 'stopped'] : [],
    toasts: s.change === 'nodesTap' ? 1 : 0,
    policies: s.committed ? ['jp-01'] : [],
    saved: s.committed ? [{ pId: 'prof-a', gId: 'Proxy', nId: 'jp-01' }] : [],
    busy, reserved: busy, finished: !busy
  };
}

async function main() {
  const paths = traces().sort((a, b) => a.length - b.length);
  assert.equal(new Set(paths.map(path => path.join(','))).size, 29, 'trace coverage');
  const replay = process.argv[4];
  const selected = replay ? paths.filter(path => path.join(',') === replay) : paths;
  if (!selected.length) throw new Error('Unknown selection trace');
  let steps = 0;
  for (const path of selected) {
    const runtime = await driver();
    let s = initial;
    try {
      for (const event of path) {
        s = step(s, event);
        await runtime.dispatch(event);
        steps++;
        const trace = '--trace ' + path.join(',') + ' after ' + event;
        const actual = runtime.observe();
        const want = expected(s);
        if (event === 'approve' && s.change === 'epoch') {
          assert.deepEqual(actual.commands, want.commands, trace); // rejects: selection ignores epoch
        }
        if (event === 'approve' && s.change === 'revision') {
          assert.deepEqual(actual.commands, want.commands, trace); // rejects: selection ignores revision
        }
        if (event === 'approve' && s.change === 'operation') {
          assert.deepEqual(actual.commands, want.commands, trace); // rejects: selection ignores operation
        }
        if (event === 'success' && invalidating.includes(s.change)) {
          assert.deepEqual(actual.saved, want.saved, trace); // rejects: selection accepts stale reply
        }
        if (event === 'refuse' && s.change === 'selectedOnly') {
          assert.equal(actual.error, want.error, trace); // rejects: picker invalidates running selection
        }
        if (event === 'nodesTap') {
          assert.equal(actual.toasts, want.toasts, trace); // rejects: nodes bypass home reservation
        }
        assert.deepEqual(actual, want, trace);
      }
    } finally {
      runtime.dispose();
    }
  }
  console.log('PASS: selection model', selected.length, 'traces,', steps, 'steps');
}

// A dangling Promise alone cannot keep Node alive.
process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch(fail);
