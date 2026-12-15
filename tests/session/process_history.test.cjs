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
    if (fault === 'read') throw new Error('failure');
    return files.get(p);
  },
  statSync(p) { return { size: files.get(p).length }; },
  accessSync(p) { return files.has(p); },
  renameSync(from, to) { files.set(to, files.get(from)); files.delete(from); },
  unlinkSync(p) {
    if (fault === 'clear') throw new Error('failure');
    files.delete(p);
  }
};
fake('@kit.CoreFileKit', { fileIo: io });
fake('@kit.PerformanceAnalysisKit', { hilog: { warn: (...args) => warnings.push(args) } });
const { appendLifecycleLog: append, readLifecycleLog: read, clearLifecycleLog: clear } = load('LifecycleLog.js');
const dir = 'sandbox';
const id = '00000000-0000-4000-8000-000000000000-';
const event = { time: 1000, role: 'ui', sequence: 1, kind: 'requested', attempt: id + '1' };
const encoded = encodeProcessEvent({ ...event, detail: 'private detail' });
assert(!encoded.includes('private'));
assert.deepEqual(decodeProcessEvent(encoded.trim()), event);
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
fault = 'read';
assert.throws(() => read(dir));
fault = 'clear';
assert.throws(() => clear(dir));
fault = '';
clear(dir);
assert.deepEqual(read(dir), []);
append(dir, 'ui', 'requested', id + '7');
assert.deepEqual(read(dir).map(g => g.key), [id + '7']);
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
failRegistration = true;
next.arm(4);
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
