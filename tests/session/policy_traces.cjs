const assert = require('node:assert/strict');
const { mock } = require('node:test');
const { makeSnapshot, makeRouting } = require('./ui_harness.cjs');
const { drive } = require('./trace_driver.cjs');

function policyPaths() {
  const paths = [];
  for (const source of ['reload', 'dns']) {
    for (const order of [['event', 'ack'], ['ack', 'event']]) {
      paths.push([source, ...order]);
      for (const index of [0, 1]) paths.push([source, ...order.toSpliced(index, 0, 'picker')]);
    }
    for (const change of ['epoch', 'replacement', 'revision']) {
      for (const reply of ['ack', 'fallback']) paths.push([source, change, reply]);
    }
    paths.push([source, 'event', 'replacement', 'ack'], [source, 'picker', 'fallback'],
      [source, 'fallback'], [source, 'wrongRef']);
  }

  // Every cut interrupts an already issued request. It can still succeed or fail.
  const chain = ['reserved', 'member', 'mode'];
  for (const [i, reply] of chain.entries()) {
    const prefix = ['hot', ...chain.slice(0, i)];
    for (const change of ['stop', 'epoch']) {
      for (const completion of [reply, 'refused']) paths.push([...prefix, change, completion]);
    }
    paths.push([...prefix, 'refused']);
  }
  paths.push(['hot', ...chain]);

  for (const order of [['starting', 'online'], ['online', 'starting']]) {
    paths.push(['switch', ...order], ['switch', 'foreign', ...order]);
  }
  paths.push(['switch', 'connectedAck'], ['switch', 'wrongAck'], ['switch', 'online', 'wrongAck'],
    ['switch', 'starting', 'timeout'], ['switch', 'starting', 'foreign', 'timeout'],
    ['switch', 'starting', 'ended'], ['switch', 'ended', 'starting'], ['switch', 'online', 'ended', 'starting']);
  assert.equal(paths.length, 60);
  return paths;
}

const snapshot = (op, ref, state = 'Connected') => ({
  ...makeSnapshot('session', state, op), profileRef: ref
});

async function reload({ h, s, client, wait, finish, count, events }) {
  assert.equal(await s.connectVpn(), true);
  const original = s.getOperationId();
  let revision = 'prof-a:r1';
  let target, dns = false, picked = false;
  let ownerChanged = false, committed = false, restarted = false;
  client.reload = (op, ref) => {
    target = snapshot(op, ref);
    return wait('reload');
  };
  return step => {
    if (step === 'reload') {
      revision = 'prof-a:r2';
      h.setSelectedRef(revision);
      s.setSelectedProfile('prof-a', makeRouting('Updated'));
      s.runReconnect();
    }
    if (step === 'dns') {
      dns = true;
      s.changeDnsStrategy('prefer_ipv4');
    }
    if (step === 'picker') {
      picked = true;
      h.setSelectedRef('prof-b:r1');
      s.setSelectedProfile('prof-b', makeRouting('Other'));
    }
    if (step === 'event') s.observeSnapshot(target);
    if (['epoch', 'replacement', 'revision'].includes(step)) {
      ownerChanged = true;
      if (step === 'epoch') client.epoch = 'new-service';
      else s.observeSnapshot(snapshot(step === 'replacement' ? 'other' : original, 'prof-a:r3'));
    }
    if (step === 'ack') {
      committed = !ownerChanged;
      // An old response can reach the awaiting caller without being adopted
      // by the client's observer. Never inject it into the replacement.
      if (committed) s.observeSnapshot(target);
      finish('reload', target);
    }
    if (step === 'wrongRef') finish('reload', { ...target, profileRef: 'prof-a:r7' });
    if (step === 'fallback') {
      restarted = !ownerChanged && !picked;
      finish('reload', 'rebuild');
    }
    return () => {
      assert.equal(target?.profileRef, revision);
      assert.equal(count('stop'), Number(restarted), 'reload fallback ownership');
      assert.equal(count('start'), 1 + Number(restarted));
      assert.equal(events.includes('reloaded'), committed, 'reload confirmation');
      const saved = committed || restarted;
      assert.deepEqual(h.persistedPolicies.map(p => p.dnsStrategy),
        saved ? [dns ? 'prefer_ipv4' : 'profile'] : [], 'reload policy commit');
      if (saved) assert.equal(s.snapshot().dnsStrategy, dns ? 'prefer_ipv4' : 'profile');
      if (picked) assert.equal(s.getSelectedProfileId(), 'prof-b');
      if (ownerChanged && client.epoch === 'epoch-1') assert.equal(s.getRunningProfileRef(), 'prof-a:r3');
      if (committed || restarted) assert.equal(s.getRunningProfileRef(), revision);
    };
  };
}

async function hot({ h, s, client, count, finish, wait, pending }) {
  assert.equal(await s.connectVpn(), true);
  const writes = [];
  client.selectNode = async (group, member) => {
    writes.push([group, member]);
    await wait('member');
    client.groupsPages[0].groups[0].selected = member;
  };
  client.setMode = mode => {
    writes.push(mode);
    return wait('mode');
  };
  const expected = [];
  let interrupted = false, complete = false, memberSaved = false;
  return step => {
    const current = [...pending.keys()][0];
    const reads = count('listGroups');
    if (step === 'hot') s.selectGlobalOutbound('jp-01');
    else if (step === 'stop' || step === 'epoch') {
      interrupted = true;
      if (step === 'stop') s.runDisconnect();
      else client.epoch = 'replacement';
    } else if (step === 'refused') {
      memberSaved = current === 'mode' && !interrupted;
      finish(current, current === 'reserved' ? false : new Error('refused'));
    } else {
      finish(step, step === 'reserved' ? true : '');
      if (!interrupted) {
        if (step === 'reserved') expected.push(['Proxy', 'jp-01']);
        if (step === 'member') expected.push('global');
        if (step === 'mode') complete = true;
      }
    }
    return () => {
      assert.deepEqual(writes, expected, 'hot write order and ownership');
      assert.deepEqual(h.persistedPolicies.map(p => [p.routingMode, p.globalOutbound]),
        complete ? [['global', 'jp-01']] : [], 'hot policy commit');
      assert.deepEqual(h.persistedNodes, complete || memberSaved ? [{ pId: 'prof-a', gId: 'Proxy', nId: 'jp-01' }] : []);
      assert.equal(s.snapshot().routingMode, complete ? 'global' : 'rule');
      assert.equal(s.snapshot().switchingPolicy, pending.size !== 0);
      if (current === 'mode' && step === 'refused' && !interrupted) {
        assert.ok(count('listGroups') > reads, 'refresh the committed member after mode refusal');
        assert.equal(client.groupsPages[0].groups[0].selected, 'jp-01');
      }
    };
  };
}

async function controlled({ h, s, client, wait, finish, count }) {
  assert.equal(await s.connectVpn(), true);
  client.reloadResult = 'rebuild';
  let target, online = false, accepted = false, aborted = false;
  client.start = (op, ref) => {
    target = snapshot(op, ref);
    s.observeStatus('connected');
    return wait('start');
  };
  return step => {
    if (step === 'switch') s.applyPolicyChange({ ...s.currentPolicy(), appProxyMode: 'all' }, 'apps');
    if (step === 'online') {
      online = true;
      s.observeSnapshot(target);
    }
    if (step === 'foreign') s.observeSnapshot(snapshot('other', 'prof-a:r1'));
    if (step === 'wrongAck') {
      aborted = true;
      finish('start', snapshot('other', 'prof-a:r1'));
    }
    if (step === 'connectedAck' || step === 'starting') {
      accepted = true;
      if (step === 'connectedAck') {
        online = true;
        s.observeSnapshot(target);
      }
      finish('start', step === 'connectedAck' ? target : snapshot(target.session.operationId, 'prof-a:r1', 'Starting'));
    }
    if (step === 'ended') {
      aborted = true;
      client.connected = false;
      client.connectionStatus = 'service_ended';
      s.observeStatus('service_ended');
      s.observeServiceEnded(true, s.getLastSnapshot());
    }
    if (step === 'timeout') {
      aborted = true;
      mock.timers.tick(60000);
    }
    return () => {
      assert.ok(target);
      const commit = accepted && online && !aborted;
      assert.equal(count('startVpnExtension'), 2);
      assert.equal(count('stop'), 1);
      assert.deepEqual(h.persistedPolicies.map(p => p.appProxyMode), commit ? ['all'] : [], 'confirmed policy only');
      assert.equal(s.snapshot().policyRestarting, !commit && !aborted);
    };
  };
}

async function policy(path) {
  if (path[0] === 'hot') return drive(path, hot, wait => ({ takeOverSelection: () => wait('reserved') }));
  if (path[0] !== 'switch') return drive(path, reload);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await drive(path, controlled);
  } finally {
    mock.timers.reset();
  }
}
module.exports = { policyPaths, policy };
