const assert = require('node:assert/strict');
const { fake, load } = require('./resolve.cjs');
const { encodeProcessEvent, decodeProcessEvent, groupProcessEvents } = require('@proxypane/contract');
const files = new Map();
const warnings = [];
let closed = 0;
let fault = '';
const io = {
  OpenMode: { CREATE: 1, APPEND: 2, WRITE_ONLY: 4 },
  openSync(fd) { return { fd }; },
  closeSync() { closed++; },
  writeSync(fd, data) {
    if (fault === 'write') throw new Error('private detail');
    files.set(fd, (files.get(fd) || '') + data);
    return data.length;
  },
  readTextSync(p) {
    if (fault === 'rotated') throw { code: 13900002 };
    if (fault === 'read') throw new Error('failure');
    return files.get(p);
  },
  statSync(p) { return { size: files.get(p).length }; },
  accessSync(p) { return files.has(p); },
  renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
  unlinkSync(p) {
    if (fault === 'rotated') throw { code: 13900002 };
    if (fault === 'clear') throw new Error('failure');
    files.delete(p);
  }
};
fake('@kit.CoreFileKit', { fileIo: io });
fake('@kit.PerformanceAnalysisKit', { hilog: { info() {}, error() {}, warn: (...args) => warnings.push(args) } });
const { appendLifecycleLog: append, readLifecycleLog: read, clearLifecycleLog: clear } = load('LifecycleLog.js');
const dir = 'sandbox';
const id = '00000000-0000-4000-8000-000000000000-';
const event = { time: 1000, role: 'ui', sequence: 1, kind: 'requested', attempt: id + '1' };
const encoded = encodeProcessEvent({ ...event, detail: 'private detail' });
assert(!encoded.includes('private'));
assert.deepEqual(decodeProcessEvent(encoded.trim()), event);
for (const kind of ['exit_failed_16000050', 'exit_retry', 'exit_failed_401', 'exit_failed']) {
  const failure = { ...event, role: 'vpn', kind };
  const line = encodeProcessEvent({ ...failure, message: 'private payload' });
  assert.deepEqual(decodeProcessEvent(line.trim()), failure);
  assert(!line.includes('private'));
}
assert.equal(decodeProcessEvent(encoded.trim().replace('requested', 'exit_failed_999')), undefined);
for (const bad of [{ time: NaN }, { role: 'private' }, { attempt: 'private' }, { kind: 'constructor' }]) {
  assert.throws(() => encodeProcessEvent({ ...event, ...bad }));
}
assert.equal(decodeProcessEvent(encoded.trim().replace('requested', 'private')), undefined);
const groups = groupProcessEvents([
  { ...event, kind: 'denied', sequence: 2 },
  { ...event, time: 1010, attempt: id + '2', kind: 'connected' }, event,
  { ...event, time: 1060, attempt: '', kind: 'service_created', role: 'vpn' }
]);
assert.deepEqual(groups.map(g => g.outcome), ['connected', 'failed', 'service']);
assert.deepEqual(groups[1].events.map(e => e.kind), ['requested', 'denied']);
assert.equal(groupProcessEvents([event])[0].outcome, 'unknown');
// Background churn must not displace connection attempts in the decoded history.
const attempts = Array.from({ length: 21 }, (_, i) => ({
  ...event, time: 2000, sequence: i, attempt: id + (i + 1)
}));
const background = Array.from({ length: 300 }, (_, i) => ({
  ...event, time: 3000 + i, attempt: '', kind: 'background'
}));
const retained = groupProcessEvents([...background, ...attempts].reverse());
assert.deepEqual(retained.slice(0, -1).map(g => g.key), attempts.slice(1).reverse().map(e => e.attempt));
assert.deepEqual(retained.at(-1).events, background.slice(-30));
assert.deepEqual(groupProcessEvents(background)[0].events, background.slice(-30));

// A late callback does not move an old attempt ahead of the newer one.
const recent = Array.from({ length: 169 }, (_, i) => ({
  ...event, attempt: id + '2', time: 2000 + i, kind: i === 0 ? 'requested' : 'reload'
}));
const late = { ...event, time: 4000, kind: 'denied' };
assert.deepEqual(groupProcessEvents([late, ...recent, event]).map(g => g.key), [id + '2']);
assert.deepEqual(groupProcessEvents([late, ...recent.slice(0, -1), event]).map(g => g.key), [id + '2', id + '1']);
const long = groupProcessEvents([...recent, ...background,
  { ...recent[0], time: 2200, kind: 'stop' }, { ...recent[0], time: 2201, kind: 'stopped' }]);
assert.equal(long.flatMap(g => g.events).length, 200);
assert.equal(long[0].events[0].time, 2001);
assert.equal(long[0].outcome, 'stopped');
assert.equal(long[0].partial, true);
assert.equal(retained[0].partial, false);
assert.equal(groupProcessEvents([late])[0].partial, true);

files.set(dir + '/lifecycle-ui.log', '2026-12-12 08:00:00.100 [ui pid=123] EntryAbility.onCreate\n' +
  '2026-12-12 08:00:01.100 [ui pid=123] onStatus=private detail\n');
assert.deepEqual(read(dir)[0].events.map(e => e.kind), ['created']);
for (let i = 0; i < 650; i++) append(dir, 'ui', 'requested', id + (i + 1));
append(dir, 'vpn', 'service_created');
const rotated = read(dir);
assert.equal(rotated.filter(g => g.key).length, 20);
assert.equal(rotated[0].key, id + '650');
assert.equal(rotated[19].key, id + '631');
assert.deepEqual(rotated.at(-1).events.map(e => e.kind).sort(), ['created', 'service_created']);
assert.equal(files.size, 4);
fault = 'write';
append(dir, 'ui', 'requested', id + '1');
assert.equal(closed, 652);
assert.equal(warnings.length, 1);
assert(!JSON.stringify(warnings).includes('private'));
fault = 'rotated';
assert.equal(read(dir)[0].events[0].kind, 'history_gap');
clear(dir);
fault = 'read';
assert.throws(() => read(dir));
fault = 'clear';
assert.throws(() => clear(dir));
fault = '';
clear(dir);
assert.deepEqual(read(dir), []);
append(dir, 'ui', 'requested', id + '7');
assert.deepEqual(read(dir).map(g => g.key), [id + '7']);
// Reattachment after UI recreation is linked only by the service lifetime, never by nearby timestamps.
clear(dir);
const epoch = '01234567-1234-4222-8123-111122223333';
const other = '01234567-1234-4222-8123-111122223334';
append(dir, 'ui', 'requested', id + '1');
append(dir, 'vpn', 'service_created', '', epoch);
append(dir, 'ui', 'starting', id + '1', epoch);
append(dir, 'vpn', 'tunnel_up', '', epoch);
append(dir, 'vpn', 'tunnel_down', '', other);
append(dir, 'ui', 'attached', '', epoch);
append(dir, 'vpn', 'tunnel_lost', '', epoch);
const linked = read(dir);
assert.equal(linked[0].key, id + '1');
assert.equal(linked[0].outcome, 'interrupted');
assert.equal(linked[0].partial, false);
assert.deepEqual(linked[0].events.map(e => e.kind).sort(),
  ['attached', 'requested', 'service_created', 'starting', 'tunnel_lost', 'tunnel_up']);
assert.deepEqual(linked[1].events.map(e => e.kind), ['tunnel_down']);
assert(!Array.from(files.values()).join('').includes(epoch));
assert.throws(() => encodeProcessEvent({ ...event, link: 'invalid' }));
const path = dir + '/process-ui.v2';
files.set(path, 'private broken line\n' + files.get(path));
files.set(dir + '/process-vpn.v1', encodeProcessEvent({ ...event, role: 'vpn', attempt: '', kind: 'service_destroyed' }));
const recovered = read(dir);
assert.equal(recovered[0].events.length, 6);
assert.ok(recovered[1].events.some(e => e.kind === 'history_gap'));
assert.ok(recovered[1].events.some(e => e.kind === 'service_destroyed'));
assert(!JSON.stringify(recovered).includes('private'));
clear(dir);
assert.equal(files.size, 0);
// Exercise the real ability callback and storage, including destruction after context teardown.
{
  let input;
  fake('@kit.NetworkKit', { VpnExtensionAbility: class {} });
  fake('@kit.ArkTS', { process: { pid: 1 }, util: { generateRandomUUID: () => epoch } });
  fake('@proxypane/vpn/HarmonyExtensionAssembly', { openExtensionHost(x) { input = x; } });
  fake('@proxypane/profile-store/harmony/HarmonyStore', { openProfileReader: () => ({}) });
  let revision = 'test';
  let exits = 0;
  fake('@proxypane/vpn/HarmonyExtensionExit', { HarmonyExtensionExit: class { async end() { exits++; } } });
  const ticket = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const admitted = [];
  const released = [];
  let bindings = 0;
  fake('../control/CoreHandoff', {
    admitExtension(path, launch) {
      assert.equal(path, dir);
      admitted.push(launch);
      return launch === ticket;
    },
    acknowledgeRelease(path, launch) { released.push(launch); }
  });
  fake('../control/ControlRevision', {
    bindAppCore() { bindings++; return { linked: true }; },
    selfInfo: core => ({ revision: core.linked ? revision : '' })
  });
  fake('../control/LifecycleLog', load('LifecycleLog.js'));
  fake('./NativeBindings', { BridgeControl: class {}, BridgeSession: class {} });
  const Ability = load('VpnAbility.js').default;
  const ability = new Ability();
  ability.context = { filesDir: dir };
  ability.onCreate({ parameters: { ppLaunch: ticket } });
  const previous = input;
  assert.ok(previous.isCurrent());
  append(dir, 'ui', 'starting', id + '1', epoch);
  input.record('exit_failed_16000050');
  ability.context = undefined;
  ability.onDestroy();
  assert.equal(previous.isCurrent(), false);
  const history = read(dir);
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].events.filter(e => e.role === 'vpn').map(e => e.kind),
    ['service_created', 'exit_failed_16000050', 'service_destroyed']);
  clear(dir);
  ability.context = { filesDir: dir };
  // On a fresh grant the system wraps the caller parameters once.
  ability.onCreate({ parameters: { myParams: { ppLaunch: ticket } } });
  assert.deepEqual(admitted, [ticket, ticket]);
  assert.ok(input.isCurrent());
  input.record('release_done');
  assert.deepEqual(released, [ticket]);
  assert.equal(previous.isCurrent(), false);
  ability.onDestroy();
  clear(dir);
  for (const parameters of [undefined, {}, { myParams: null }, { myParams: JSON.stringify({ ppLaunch: ticket }) },
    { myParams: { ppLaunch: 1 } }, { myParams: { myParams: { ppLaunch: ticket } } },
    { ppLaunch: 1, myParams: { ppLaunch: ticket } }, { ppLaunch: 'stale', myParams: { ppLaunch: ticket } }]) {
    input = undefined;
    const before = exits;
    ability.onCreate({ parameters });
    assert.equal(input, undefined);
    assert.equal(exits, before + 1);
    assert.equal(bindings, 2);
    ability.onDestroy();
    clear(dir);
  }
  exits = 0;
  revision = '';
  input = undefined;
  ability.onCreate({ parameters: { ppLaunch: ticket } });
  assert.equal(input, undefined);
  assert.equal(exits, 1);
  ability.onDestroy();
  clear(dir);
}
const callbacks = [];
const removed = [];
let created = 0;
let failRegistration = false;
const platform = {
  onAuthorizationResult(cb) {
    if (failRegistration) throw new Error('registration failed');
    callbacks.push(cb);
  },
  offAuthorizationResult(cb) { removed.push(cb); }
};
fake('@kit.NetworkKit', { vpnExtension: { createVpnObserver() { created++; return platform; } } });
const { VpnAuthObserver } = load('VpnAuthObserver.js');
const results = [];
const observer = new VpnAuthObserver((...args) => results.push(args));
observer.arm(1);
observer.arm(2);
callbacks[0](false);
callbacks[1](true);
callbacks[1](false);
observer.arm(3);
observer.dispose();
callbacks[2](true);
assert.deepEqual(results, [[2, true]]);
assert.deepEqual(removed, callbacks);
// Releasing and recreating the native observer between attempts can block its finalizer during idle GC.
assert.equal(created, 1);
const next = new VpnAuthObserver((...args) => results.push(args));
observer.arm(6);
const replaced = callbacks.at(-1);
failRegistration = true;
next.arm(4);
assert.equal(removed.at(-1), replaced);
assert.equal(removed.length, callbacks.length);
replaced(true);
failRegistration = false;
next.arm(5);
const last = callbacks.at(-1);
last(false);
assert.equal(removed.includes(last), false);
Promise.resolve().then(() => {
  assert.deepEqual(results, [[2, true], [5, false]]);
  assert.equal(created, 1);
  assert.equal(removed.at(-1), last);
  next.dispose();
  assert.equal(removed.filter(cb => cb === last).length, 1);
  console.log('PASS process history, storage failures and authorization callbacks');
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
