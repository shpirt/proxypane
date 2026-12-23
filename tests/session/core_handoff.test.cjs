const assert = require('node:assert/strict');
const { fake, load } = require('./resolve.cjs');
let focused = true;
let loadOK = true;
let fail = {};
let events = [];
fake('@kit.ArkTS', { util: { generateRandomUUID: () => 'op' } });
fake('@kit.ArkUI', { window: { getLastWindow: async () => ({ isFocused: () => focused }) } });
fake('libproxypane.so', { default: {
  coreHandoff(dir, action, ui, op) {
    assert.equal(dir, '/private');
    assert.equal(ui, 'ui');
    if (['arm', 'abort', 'stop', 'offline'].includes(action)) assert.equal(op, 'op');
    events.push(action);
    return fail[action] ?? 'ok';
  },
  ensureBoundCore() { events.push('load'); return loadOK; }
} });
const { CoreHandoff } = load('CoreHandoff');
function fixture() {
  events = [];
  focused = true;
  fail = {};
  const handoff = new CoreHandoff('ui');
  const ctx = { filesDir: '/private', getApplicationContext: () => ({
    restartApp(want) {
      events.push('restart');
      if (fail.restart) throw new Error('refused');
    }
  }) };
  const session = { isSessionConnected: () => true, canStopUi: () => true,
    hasExistingVpnSession: () => false,
    disconnectVpn: async () => { events.push('disconnect'); return !fail.disconnect; } };
  const run = (target = 'sing-box', current = 'other') =>
    handoff.request(target, current, ctx, 'example', session, () => true);
  return { handoff, session, run };
}
async function main() {
  {
    const { handoff } = fixture();
    fail.ready = 'waiting';
    assert.equal(handoff.launchReadiness('/private'), 'waiting');
    fail.ready = 'ok';
    assert.equal(handoff.launchReadiness('/private'), 'ok');
    handoff.cancel();
    assert.equal(handoff.launchReadiness('/private'), 'blocked');
  }
  let f = fixture();
  assert.equal(await f.run('unknown'), 'unsupported');
  assert.equal(await f.run('sing-box', 'sing-box'), 'unchanged');
  focused = false;
  assert.equal(await f.run(), 'cancelled');
  assert.deepEqual(events, []);
  for (const reason of ['storage', 'limited', 'unknown']) {
    f = fixture();
    fail.stop = reason;
    assert.equal(await f.run(), reason);
    assert.deepEqual(events, ['stop']);
  }
  f = fixture();
  f.session.isSessionConnected = () => false;
  f.session.hasExistingVpnSession = () => true;
  assert.equal(await f.run(), 'busy');
  assert.deepEqual(events, []);
  f.session.hasExistingVpnSession = () => false;
  assert.equal(await f.run(), 'requested');
  assert.deepEqual(events, ['offline', 'arm', 'restart']);
  assert.equal(f.handoff.issueLaunch('/private'), '');
  assert.equal(await f.run(), 'blocked');

  f = fixture();
  fail.disconnect = true;
  assert.equal(await f.run(), 'stop_failed');
  assert.deepEqual(events, ['stop', 'disconnect', 'abort']);
  f = fixture();
  f.session.disconnectVpn = async () => { f.handoff.cancel(); return true; };
  assert.equal(await f.run(), 'cancelled');
  assert.deepEqual(events, ['stop', 'abort']);

  f = fixture();
  fail.restart = true;
  const attempt = f.run();
  assert.equal(await f.run(), 'blocked');
  assert.equal(await attempt, 'rejected');
  assert.deepEqual(events, ['stop', 'disconnect', 'arm', 'restart', 'abort']);
  assert.equal(f.handoff.issueLaunch('/private'), 'op');
  f = fixture();
  fail.arm = 'waiting';
  fail.abort = 'storage';
  const timer = global.setTimeout;
  try {
    global.setTimeout = cb => queueMicrotask(cb);
    assert.equal(await f.run(), 'exit_timeout');
  } finally { global.setTimeout = timer; }
  assert.equal(events.includes('restart'), false);
  assert.equal(events.at(-1), 'abort');
  assert.equal(f.handoff.issueLaunch('/private'), '');

  f = fixture();
  fail.boot = 'load';
  loadOK = false;
  assert.equal(f.handoff.boot('/private'), 'core_load_failed');
  assert.deepEqual(events, ['boot', 'load']);
  loadOK = true;
  fail.commit = 'storage';
  assert.equal(f.handoff.boot('/private'), 'commit_failed');
  assert.deepEqual(events.slice(-3), ['boot', 'load', 'commit']);
  console.log('PASS: restart cancellation, refusal, duplicate, timeout and commit faults');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
