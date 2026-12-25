// Use the actual N-API gate across OS processes. Never send a signal to trigger exit.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { fork, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const bridge = require(process.env.PP_BRIDGE_ADDON);
const old = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const fresh = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const op = randomUUID();
const folder = () => fs.mkdtempSync(process.env.PP_TEST_DIR + '/gate-');
const gate = (dir, action, ui = old, id = op) => bridge.coreHandoff(dir, action, ui, id);
const file = dir => dir + '/core-handoff.v1';

async function main() {
  const [, , mode, base] = process.argv;
  if (mode === 'recycled') {
    const path = file(base);
    const fields = fs.readFileSync(path, 'utf8').trim().split(' ');
    fields[6] = String(process.pid);
    fs.writeFileSync(path, fields.join(' ') + '\n');
    assert.equal(gate(base, 'admit', process.argv[4]), 'ok');
    return;
  }
  if (mode === 'contender') {
    assert.equal(gate(base, 'boot', fresh), 'blocked');
    return;
  }
  if (mode === 'issuer') {
    assert.equal(gate(base, 'boot'), 'ok');
    assert.equal(gate(base, 'launch', old, process.argv[4]), 'ok');
    return;
  }
  if (mode === 'stale') {
    assert.equal(gate(base, 'admit', process.argv[4] ?? old), 'blocked');
    return;
  }
  if (mode === 'incoming') {
    assert.equal(gate(base, 'boot', fresh), 'load');
    assert.equal(bridge.bindCore('sing-box', 'sing-box', 'pp-box-7'), true);
    assert.equal(bridge.ensureBoundCore(), true);
    if (process.argv[4] === 'commit') assert.equal(gate(base, 'commit', fresh), 'ok');
    return;
  }
  if (mode === 'old-owner') {
    assert.equal(gate(base, 'boot'), 'ok');
    assert.equal(gate(base, 'launch', old, op), 'ok');
    process.send(op);
    process.once('message', () => {
      assert.equal(gate(base, 'stop'), 'ok');
      process.disconnect(); // UI dies before the stop reaches the live Extension.
    });
    return;
  }
  if (mode === 'extension') {
    process.send(gate(base, 'admit', process.argv[4] ?? old));
    process.on('message', command => {
      if (command === 'done') process.disconnect();
      else process.send(gate(base, command));
    });
    return;
  }
  if (mode) {
    assert.equal(gate(base, 'boot'), 'ok');
    if (mode === 'boot') return;
    assert.equal(gate(base, 'offline'), 'ok');
    if (mode === 'intent') return;
    assert.equal(gate(base, 'arm'), 'ok');
    return;
  }

  // A stale ticket must fail even if the recorded UI PID now exists again.
  const stale = folder();
  execFileSync(process.execPath, [__filename, 'issuer', stale, op]);
  const dead = fs.readFileSync(file(stale), 'utf8').split(' ');
  dead[5] = String(process.pid);
  fs.writeFileSync(file(stale), dead.join(' '));
  execFileSync(process.execPath, [__filename, 'stale', stale, op]);
  assert.equal(gate(stale, 'boot'), 'ok');
  execFileSync(process.execPath, [__filename, 'stale', stale, op]);

  const recycled = folder();
  assert.equal(gate(recycled, 'boot'), 'ok');
  assert.equal(gate(recycled, 'launch', old, op), 'ok');
  assert.equal(gate(recycled, 'boot'), 'ok', 'same UI keeps its pending ticket');
  execFileSync(process.execPath, [__filename, 'contender', recycled]);
  execFileSync(process.execPath, [__filename, 'recycled', recycled, op]);
  assert.equal(gate(recycled, 'ready'), 'ok');
  assert.equal(gate(recycled, 'ready', fresh), 'blocked');

  const dir = folder();
  assert.equal(bridge.ensureBoundCore(), false);
  assert.equal(gate(dir, 'boot'), 'ok');
  assert.equal(gate(dir, 'stop'), 'unknown');
  assert.equal(gate(dir, 'boot', fresh, ''), 'ok');
  assert.equal(gate(dir, 'admit'), 'blocked');
  assert.equal(gate(dir, 'boot'), 'ok');
  const ticket = randomUUID();
  assert.equal(gate(dir, 'launch', old, fresh), 'ok');
  assert.equal(gate(dir, 'launch', old, ticket), 'ok');
  execFileSync(process.execPath, [__filename, 'stale', dir, fresh]);
  const vpn = fork(__filename, ['extension', dir, ticket]);
  try {
    assert.equal((await once(vpn, 'message'))[0], 'ok');
    assert.equal(gate(dir, 'ready'), 'waiting');
    assert.equal(gate(dir, 'launch'), 'blocked');
    assert.equal(gate(dir, 'offline'), 'unknown');
    assert.equal(gate(dir, 'stop'), 'ok');
    assert.equal(gate(dir, 'launch'), 'blocked');
    assert.equal(gate(dir, 'arm'), 'blocked');
    assert.equal(gate(dir, 'released'), 'ignored');
    vpn.send('released');
    assert.equal((await once(vpn, 'message'))[0], 'ok');
    assert.equal(gate(dir, 'arm'), 'waiting');
  } finally {
    vpn.send('done');
    await once(vpn, 'exit');
  }
  execFileSync(process.execPath, [__filename, 'stale', dir, ticket]);
  assert.equal(gate(dir, 'arm', old, randomUUID()), 'blocked');
  assert.equal(gate(dir, 'arm'), 'ok');
  assert.equal(gate(dir, 'boot', fresh), 'blocked');
  execFileSync(process.execPath, [__filename, 'stale', dir]);
  assert.equal(gate(dir, 'abort'), 'ok');
  execFileSync(process.execPath, [__filename, 'stale', dir]);
  assert.equal(gate(dir, 'launch'), 'ok');
  assert.equal(gate(dir, 'offline'), 'limited');

  const rollback = folder();
  assert.equal(gate(rollback, 'boot'), 'ok');
  fs.writeFileSync(file(rollback), `1 sing-box idle ${old} - ${process.pid} 0 ${Date.now() + 60000}\n`);
  assert.equal(gate(rollback, 'offline'), 'ok');

  const cancelled = folder();
  assert.equal(gate(cancelled, 'boot'), 'ok');
  assert.equal(gate(cancelled, 'launch', old, ticket), 'ok');
  assert.equal(gate(cancelled, 'offline'), 'ok');
  assert.equal(gate(cancelled, 'abort'), 'ok');
  execFileSync(process.execPath, [__filename, 'stale', cancelled, ticket]);

  for (const phase of ['boot', 'intent', 'armed']) {
    const path = folder();
    execFileSync(process.execPath, [__filename, phase, path]);
    assert.equal(gate(path, 'boot', fresh), phase === 'armed' ? 'load' : 'ok');
    assert.equal(gate(path, 'admit'), 'blocked');
    if (phase !== 'armed') continue;
    assert.equal(gate(path, 'launch', fresh), 'blocked');
    assert.equal(gate(path, 'commit', fresh), 'blocked');
    assert.equal(bridge.bindCore('sing-box', 'sing-box', 'pp-box-7'), true);
    assert.equal(bridge.ensureBoundCore(), true);
    fs.mkdirSync(file(path) + '.tmp');
    assert.equal(gate(path, 'commit', fresh), 'storage');
    assert.equal(gate(path, 'launch', fresh), 'blocked');
    fs.rmdirSync(file(path) + '.tmp');
    assert.equal(gate(path, 'commit', fresh), 'ok');
    assert.equal(gate(path, 'launch', fresh), 'ok');
    assert.equal(gate(path, 'admit'), 'blocked');
  }

  for (const end of ['load', 'commit']) {
    const path = folder();
    execFileSync(process.execPath, [__filename, 'armed', path]);
    assert.equal(gate(path, 'boot', old), 'blocked');
    execFileSync(process.execPath, [__filename, 'incoming', path, end]);
    const next = randomUUID();
    assert.equal(gate(path, 'boot', next), 'ok');
    assert.equal(gate(path, 'launch', next), 'ok');
    execFileSync(process.execPath, [__filename, 'stale', path]);
  }

  // A free lease alone cannot certify death: simulate a recycled PID and
  // a missing PID for an active stop, without sending any signal.
  const reused = folder();
  assert.equal(gate(reused, 'boot'), 'ok');
  fs.writeFileSync(file(reused), `1 sing-box released ${old} ${op} ${process.pid} ${process.ppid} 0\n`);
  assert.equal(gate(reused, 'arm'), 'waiting');
  fs.writeFileSync(file(reused), `1 sing-box stopping ${old} ${op} ${process.pid} 0 0\n`);
  assert.equal(gate(reused, 'arm'), 'invalid');

  const interrupted = folder();
  const owner = fork(__filename, ['old-owner', interrupted]);
  const [issued] = await once(owner, 'message');
  const survivor = fork(__filename, ['extension', interrupted, issued]);
  try {
    assert.equal((await once(survivor, 'message'))[0], 'ok');
    owner.send('stop');
    assert.equal((await once(owner, 'exit'))[0], 0);
    assert.equal(gate(interrupted, 'boot', fresh), 'ok', 'recover UI with surviving VPN');
    assert.equal(gate(interrupted, 'arm', fresh), 'blocked');
    survivor.send('released');
    assert.equal((await once(survivor, 'message'))[0], 'ignored');
  } finally {
    if (owner.connected) owner.disconnect();
    survivor.send('done');
    await once(survivor, 'exit');
  }

  const leaseFault = folder();
  fs.mkdirSync(file(leaseFault) + '.ui');
  assert.equal(gate(leaseFault, 'boot'), 'storage');
  fs.rmdirSync(file(leaseFault) + '.ui');
  fs.mkdirSync(file(leaseFault) + '.tmp');
  assert.equal(gate(leaseFault, 'boot'), 'storage');
  fs.rmdirSync(file(leaseFault) + '.tmp');
  assert.equal(gate(leaseFault, 'boot'), 'ok', 'failed boot releases its provisional lock');

  const fault = folder();
  assert.equal(gate(fault, 'boot'), 'ok');
  fs.mkdirSync(file(fault) + '.tmp');
  assert.equal(gate(fault, 'offline'), 'storage');
  assert.equal(gate(fault, 'launch'), 'storage');
  fs.rmdirSync(file(fault) + '.tmp');
  assert.equal(gate(fault, 'launch'), 'ok');
  fs.writeFileSync(file(fault), 'corrupt');
  assert.equal(gate(fault, 'boot'), 'invalid');
  assert.equal(gate(fault, 'admit'), 'invalid');
  console.log('PASS: cross-process restart admission, exit, interrupted writes and recovery');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
