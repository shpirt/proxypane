// Profile store faults (ADR 0009): real AES-256-GCM through Node crypto, an in-memory file
// system with crash injection, and a keystore stand-in whose key can disappear.
const LegacyBox = require('./legacy-box.cjs');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const store = require(process.argv[2]);
const {
  ProfileStore, ProfileReader, SecretBox, StoreError, NewProfile, ValidationResult,
  readAllChunksAsync, readAllChunksSync
} = store;

class MemoryFiles {
  constructor() { this.data = new Map(); this.failWrites = null; this.corruptWrites = null; this.failRemoves = null; }
  async read(path, maxBytes) {
    assert.ok(Number.isInteger(maxBytes) && maxBytes > 0, `read of ${path} without a size cap`);
    const value = this.data.get(path);
    if (value !== undefined && value.length > maxBytes) throw new StoreError('too_large', 'cap');
    return value === undefined ? undefined : Uint8Array.from(value);
  }
  async writeAtomic(path, data) {
    if (this.failWrites !== null && this.failWrites.test(path)) throw new Error(`injected crash before rename of ${path}`);
    const stored = Uint8Array.from(data);
    if (this.corruptWrites !== null && this.corruptWrites.test(path)) stored[stored.length - 1] ^= 1; // bad write
    this.data.set(path, stored);
  }
  async remove(path) {
    if (this.failRemoves !== null && this.failRemoves.test(path)) throw new Error(`injected remove failure for ${path}`);
    this.removed = (this.removed || []).concat(path);
    this.data.delete(path);
  }
  async removeTree(path) {
    if (this.failRemoves !== null && this.failRemoves.test(path)) throw new Error(`injected removeTree failure for ${path}`);
    for (const key of [...this.data.keys()]) if (key.startsWith(`${path}/`)) this.data.delete(key);
  }
  async list(directory) {
    const names = new Set();
    for (const key of this.data.keys()) if (key.startsWith(`${directory}/`)) names.add(key.slice(directory.length + 1).split('/')[0]);
    return [...names].sort();
  }
  paths() { return [...this.data.keys()].sort(); }
  everything() { return Buffer.concat([...this.data.values()].map(v => Buffer.from(v))).toString('latin1'); }
}

const aead = {
  random: length => new Uint8Array(crypto.randomBytes(length)),
  async seal(key, nonce, aad, plaintext) {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce); cipher.setAAD(aad);
    return new Uint8Array(Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]));
  },
  async open(key, nonce, aad, sealed) {
    if (sealed.length < 16) throw new StoreError('integrity', 'short');
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce); decipher.setAAD(aad);
      decipher.setAuthTag(sealed.subarray(sealed.length - 16));
      return new Uint8Array(Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]));
    } catch (error) { throw new StoreError('integrity', 'tag mismatch'); }
  }
};

class Keystore {
  constructor() { this.key = null; this.created = 0; }
  async ensureKey() {
    if (this.key === null) { this.key = crypto.randomBytes(32); this.id = crypto.randomBytes(16).toString('hex'); this.created++; }
    return this.id;
  }
  async currentKeyId() { return this.key === null ? '' : this.id; }
  async wrap(dataKey, aad) {
    if (this.key === null) throw new StoreError('key_unavailable', 'no key');
    const nonce = crypto.randomBytes(12);
    return new Uint8Array(Buffer.concat([nonce, await aead.seal(this.key, nonce, aad, dataKey)]));
  }
  async unwrap(wrapped, aad) {
    if (this.key === null) throw new StoreError('key_unavailable', 'no key');
    return aead.open(this.key, wrapped.subarray(0, 12), aad, wrapped.subarray(12));
  }
}

const text = { encode: s => new Uint8Array(Buffer.from(s, 'utf8')), decode: d => Buffer.from(d).toString('utf8') };
let now = 1000;
function setupDisk(files) {
  // Stable synthetic host key: a fresh process can unwrap records made by the writer.
  const keys = new Keystore();
  keys.key = Buffer.alloc(32, 0x41); keys.id = 'a'.repeat(32);
  return setup(files, keys);
}
function setup(files = new MemoryFiles(), keys = new Keystore()) {
  const box = new LegacyBox(keys, aead, text);
  return { files, keys, box, store: new ProfileStore(files, box, text, () => ++now, aead.random),
    reader: new ProfileReader(files, new SecretBox(keys, aead, text), text) };
}
function result(ok, code = '') { const r = new ValidationResult(); r.ok = ok; r.code = code; return r; }
const accept = async () => result(true);
const reject = async () => result(false, 'syntax');
function profile(body, extra = {}) {
  const p = new NewProfile();
  Object.assign(p, { name: 'Home', source: 'file', family: 'sing-box', dialect: 'sing-box-json', body }, extra);
  return p;
}
async function code(promise, expected) {
  await assert.rejects(promise, error => { assert.equal(error.code, expected, error.message); return true; });
}
const SECRET = '{"outbounds":[{"uuid":"SECRET-UUID-1234","password":"hunter2-secret"}]}';
const URL = 'https://user:pw@Sub.Example.com:8443/api/v1/client/subscribe?token=TOKEN-abcdef';

async function main() {
  { // round trip, Extension-side reader, plaintext payloads outside metadata
    const { files, store: s, reader } = setup();
    const seen = [];
    const meta = await s.create(profile(SECRET, { source: 'subscription', subscriptionUrl: URL }),
      async (body, ref) => { seen.push(ref); assert.equal(body, SECRET); return result(true); });
    assert.match(seen[0], /^[0-9a-f-]{36}:r1$/);
    assert.equal(meta.host, 'sub.example.com');
    assert.equal(await reader.readBody(`${meta.id}:r1`), SECRET);
    assert.equal(await s.readSubscriptionUrl(meta.id), URL);
    assert.ok(files.everything().includes(SECRET));
    assert.ok(files.everything().includes(URL));
    const raw = text.decode(await files.read('index.json', 1e6));
    for (const secret of ['SECRET-UUID', 'hunter2', 'TOKEN-abcdef', 'subscribe', 'user:pw']) assert.ok(!raw.includes(secret), secret);
    assert.deepEqual(files.paths(), ['index.json', `profiles/${meta.id}/r1.body`, `profiles/${meta.id}/u1.url`]);
  }
  { // input validation at the entry
    const { store: s, files } = setup();
    for (const url of ['http://a.example/x', 'ftp://a', 'https://', 'https://a b/', 'https://a.example/\n', `https://a.example/${'x'.repeat(5000)}`])
      await code(s.create(profile(SECRET, { source: 'subscription', subscriptionUrl: url }), accept), 'invalid_argument');
    await code(s.create(profile(SECRET, { subscriptionUrl: URL }), accept), 'invalid_argument');
    await code(s.create(profile(SECRET, { name: ' ' }), accept), 'invalid_argument');
    await code(s.create(profile(SECRET, { name: 'a\u0007' }), accept), 'invalid_argument');
    await code(s.create(profile(''), accept), 'too_large');
    await code(s.create(profile('x'.repeat(store.MAX_BODY_BYTES + 1)), accept), 'too_large');
    assert.deepEqual(files.paths(), []);
    for (const ref of ['../index.json', 'x:r1', '00000000-0000-4000-8000-000000000000:r0',
      '00000000-0000-4000-8000-000000000000:r1/../../x', 'a/00000000-0000-4000-8000-000000000000:r1', '00000000-0000-4000-8000-00000000000A:r1'])
      assert.throws(() => store.parseProfileRef(ref), StoreError, ref);
    await code(setup().reader.readBody('00000000-0000-4000-8000-000000000000:r1'), 'not_found');
  }
  { // failed candidates never become current (P01)
    const { store: s, files, reader } = setup();
    await code(s.create(profile(SECRET), reject), 'invalid_profile');
    await assert.rejects(s.create(profile(SECRET), async () => { throw new Error('validator crashed'); }), /crashed/);
    assert.deepEqual(files.paths(), []);
    const meta = await s.create(profile('v1'), accept);
    await code(s.update(meta.id, 'v2', reject), 'invalid_profile');
    const [after] = await s.list();
    assert.equal(after.current.rev, 1);
    assert.deepEqual(files.paths(), ['index.json', `profiles/${meta.id}/r1.body`]);
    assert.equal(await reader.readBody(`${meta.id}:r1`), 'v1');
  }
  for (const ok of [true, false]) {
    const { store: s, files, reader } = setup();
    const meta = await s.create(profile('v1'), accept);
    const before = files.data.get('index.json').slice();
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    const pending = s.update(meta.id, 'v2', async candidate => {
      entered.resolve(candidate);
      return resume.promise;
    });
    assert.equal(await entered.promise, 'v2');
    // Read independently while the manager's writer holds the transaction.
    const format = { family: 'sing-box', dialect: 'sing-box-json' };
    assert.equal(await reader.readBody(meta.id + ':r2'), 'v2');
    await code(reader.readBody(meta.id + ':r2', format), 'not_found');
    assert.equal(await reader.readBody(meta.id + ':r1', format), 'v1');
    assert.deepEqual(files.data.get('index.json'), before);
    resume.resolve(result(ok, ok ? '' : 'syntax'));
    if (ok) await pending;
    else await code(pending, 'invalid_profile');
    const rev = ok ? 2 : 1;
    assert.equal((await s.list())[0].current.rev, rev);
    assert.deepEqual(files.paths(), ['index.json', `profiles/${meta.id}/r${rev}.body`]);
  }
  { // A running revision remains usable across updates and a change of selection.
    const { store: s, reader } = setup();
    const format = { family: 'sing-box', dialect: 'sing-box-json' };
    const old = await s.create(profile('v1'), accept, true);
    await s.update(old.id, 'v2', accept, {}, old, () => true);
    await s.create(profile('different'), accept, true);
    assert.equal(await reader.readBody(old.id + ':r1', format), 'v1');
    assert.equal(await reader.readBody(old.id + ':r2', format), 'v2');
  }
  { // retention: current only
    const { store: s, files, reader } = setup();
    const meta = await s.create(profile('v1'), accept);
    await s.update(meta.id, 'v2', accept);
    const third = await s.update(meta.id, 'v3', accept);
    assert.equal(third.current.rev, 3); assert.equal(third.previous, undefined);
    assert.deepEqual(files.paths(), ['index.json', `profiles/${meta.id}/r3.body`]);
    await code(reader.readBody(`${meta.id}:r1`), 'not_found');
  }
  { // crash between writing and the index swap keeps the old state
    const { store: s, files, reader } = setup();
    const meta = await s.create(profile('v1'), accept);
    files.failWrites = /^index\.json$/;
    await assert.rejects(s.update(meta.id, 'v2', accept), /injected crash/);
    await assert.rejects(s.create(profile('other'), accept), /injected crash/);
    files.failWrites = null;
    const list = await s.list();
    assert.equal(list.length, 1); assert.equal(list[0].current.rev, 1);
    assert.deepEqual(files.paths(), ['index.json', `profiles/${meta.id}/r1.body`]);
    assert.equal(await reader.readBody(`${meta.id}:r1`), 'v1');
  }
  { // tampering and slot swaps are detected
    const { store: s, files, reader } = setup();
    const a = await s.create(profile('alpha'), accept), b = await s.create(profile('beta'), accept);
    const pathA = `profiles/${a.id}/r1.body`, pathB = `profiles/${b.id}/r1.body`;
    const original = await files.read(pathA, 1e9);
    const flipped = Uint8Array.from(original); flipped[flipped.length - 1] ^= 1;
    await files.writeAtomic(pathA, flipped);
    await code(reader.readBody(`${a.id}:r1`), 'integrity');
    await files.writeAtomic(pathB, original); // A's file in B's slot
    await code(reader.readBody(`${b.id}:r1`), 'integrity');
    const forged = Buffer.from(original).toString('latin1').replace(a.id, b.id); // slot changed without updating checksum
    await files.writeAtomic(pathB, new Uint8Array(Buffer.from(forged, 'latin1')));
    await code(reader.readBody(`${b.id}:r1`), 'integrity');
    await files.writeAtomic(pathA, new Uint8Array([1, 2, 3]));
    await code(reader.readBody(`${a.id}:r1`), 'integrity');
  }
  { // key unavailable: no plaintext fallback, metadata kept, new data needs no key
    const { store: s, keys, reader, files, box } = setup();
    const meta = await s.create(profile('old-secret'), accept);
    await files.writeAtomic(`profiles/${meta.id}/r1.body`, await box.seal('body', meta.id, 1, text.encode('old-secret')));
    keys.key = null;
    await code(reader.readBody(`${meta.id}:r1`), 'key_unavailable');
    await s.markUnreadable(meta.id);
    assert.equal((await s.list())[0].status, 'unreadable');
    const updated = await s.update(meta.id, 'new-secret', accept);
    assert.equal(keys.created, 1);
    assert.equal(updated.status, 'ok');
    assert.equal(await reader.readBody(`${meta.id}:r2`), 'new-secret');
    await code(reader.readBody(`${meta.id}:r1`), 'not_found');
  }
  { // delete and orphan sweep
    const { store: s, files } = setup();
    const keep = await s.create(profile('keep'), accept);
    const gone = await s.create(profile('gone', { source: 'subscription', subscriptionUrl: URL }), accept);
    await s.select(gone.id);
    await files.writeAtomic(`cores/sing-box/${gone.id}/cache.db`, new Uint8Array([1]));
    await files.writeAtomic(`cores/sing-box/${keep.id}/cache.db`, new Uint8Array([1]));
    await s.remove(gone.id, ['sing-box']);
    assert.equal(await s.selected(), '');
    assert.ok(files.paths().every(path => !path.includes(gone.id)));
    await code(s.remove(gone.id, ['sing-box']), 'not_found');
    const orphan = '11111111-1111-4111-8111-111111111111';
    await files.writeAtomic(`profiles/${orphan}/r1.body`, new Uint8Array([1]));
    await files.writeAtomic(`profiles/${keep.id}/r9.body`, new Uint8Array([1]));
    await files.writeAtomic(`cores/sing-box/${orphan}/cache.db`, new Uint8Array([1]));
    assert.equal(await s.sweep(['sing-box']), 3);
    assert.deepEqual(files.paths(), [`cores/sing-box/${keep.id}/cache.db`, 'index.json', `profiles/${keep.id}/r1.body`]);
    assert.throws(() => store.coreDirectory('../x', keep.id), StoreError);
  }
  { // persisted index is validated at the entry
    const { store: s, files } = setup();
    await s.create(profile('v1'), accept);
    const good = Buffer.from(await files.read('index.json', 1e9)).toString();
    for (const bad of ['not json', '{"format":2,"selected":"","profiles":[]}',
      good.replace('"selected":""', '"selected":"00000000-0000-4000-8000-000000000000"'),
      good.replace(/"current":\{[^}]*\}/, '"current":null'), good.replace(/"id":"[^"]*"/, '"id":"../x"')]) {
      await files.writeAtomic('index.json', new Uint8Array(Buffer.from(bad)));
      await code(s.list(), 'corrupt_index');
    }
  }
  { // writers are serialized
    const { store: s } = setup();
    await Promise.all([s.create(profile('a'), accept), s.create(profile('b'), accept), s.create(profile('c'), accept)]);
    assert.equal((await s.list()).length, 3);
  }
  { // P01 invariants: sweep keeps current; a failed index save loses no revision (review should-fix 1)
    const { store: s, files, reader } = setup();
    const meta = await s.create(profile('v1'), accept);
    await s.update(meta.id, 'v2', accept);
    await s.update(meta.id, 'v3', accept);
    assert.equal(await s.sweep(['sing-box']), 0);
    files.removed = [];
    files.failWrites = /^index\.json$/;
    await assert.rejects(s.update(meta.id, 'v4', accept), /injected crash/);
    assert.equal(await reader.readBody(`${meta.id}:r3`), 'v3');
    await assert.rejects(s.remove(meta.id, ['sing-box']), /injected crash/);
    assert.equal(await reader.readBody(`${meta.id}:r3`), 'v3'); // files stay until the index no longer names them
    files.failWrites = null;
    assert.equal((await s.list())[0].current.rev, 3);
  }
  { // A revision that does not read back as written never becomes current (should-fix 3)
    const { store: s, files } = setup();
    const meta = await s.create(profile('v1'), accept);
    files.corruptWrites = /r2\.body$/;
    let validated = false;
    await code(s.update(meta.id, 'v2', async () => { validated = true; return result(true); }), 'integrity');
    assert.equal(validated, false);
    assert.equal((await s.list())[0].current.rev, 1);
    assert.ok(!files.paths().includes(`profiles/${meta.id}/r2.body`));
    files.corruptWrites = /r1\.body$/;
    await code(s.create(profile('again'), accept), 'integrity');
    assert.equal((await s.list()).length, 1);
  }
  { // A transient URL read failure after validating a new body must retire only the candidate.
    const { store: s, files, box, reader } = setup();
    const meta = await s.create(profile('v1', { source: 'subscription', subscriptionUrl: URL }), accept);
    await s.update(meta.id, 'v2', accept);
    const before = files.paths();
    const open = box.open.bind(box);
    box.open = async (kind, ...args) => {
      if (kind === 'url') throw new StoreError('keystore_error', 'temporarily unavailable');
      return open(kind, ...args);
    };
    await code(s.update(meta.id, 'v3', accept), 'keystore_error');
    assert.deepEqual(files.paths(), before, 'failed update left an uncommitted revision on disk');
    assert.equal((await s.list())[0].status, 'ok');
    assert.equal(await reader.readBody(`${meta.id}:r2`), 'v2');
    box.open = open;
    assert.equal((await s.update(meta.id, 'v3', accept)).current.rev, 3);
  }
  { // Key loss also loses the URL: the profile says so, and re-entering the URL fixes it (should-fix 5)
    const { store: s, keys, files, box } = setup();
    const meta = await s.create(profile('old', { source: 'subscription', subscriptionUrl: URL }), accept);
    await files.writeAtomic(`profiles/${meta.id}/u1.url`, await box.seal('url', meta.id, 1, text.encode(URL)));
    keys.key = null;
    const updated = await s.update(meta.id, 'new', accept);
    assert.equal(updated.status, 'url_unreadable');
    await code(s.readSubscriptionUrl(meta.id), 'key_unavailable');
    const fixed = await s.setSubscriptionUrl(meta.id, 'https://other.example/sub?token=NEW');
    assert.equal(fixed.status, 'ok');
    assert.equal(fixed.host, 'other.example');
    assert.equal(await s.readSubscriptionUrl(meta.id), 'https://other.example/sub?token=NEW');
    const plain = await s.create(profile('file body'), accept);
    await code(s.setSubscriptionUrl(plain.id, URL), 'invalid_argument');
  }
  { // Entry validation added by the review (should-fix 6 and notes)
    const { store: s, files } = setup();
    for (const extra of [{ source: 'other' }, { family: '' }, { family: 'Sing Box' }, { dialect: '../x' },
      { name: 'evil\u202Etxt.exe' }, { name: 'a\u2066b' }]) {
      await code(s.create(profile(SECRET, extra), accept), 'invalid_argument');
    }
    await code(s.create(profile(SECRET, { source: 'subscription', subscriptionUrl: 'https://good.example\\@evil.example/' }), accept), 'invalid_argument');
    assert.deepEqual(files.paths(), []);
    const meta = await s.create(profile('v1'), accept);
    await files.writeAtomic(`cores/sing-box/${meta.id}/cache.db`, new Uint8Array([1]));
    await code(s.remove(meta.id, ['sing-box', '../x']), 'invalid_argument');
    assert.ok(files.paths().includes(`profiles/${meta.id}/r1.body`), 'files deleted before core ids were checked');
    await code(s.sweep(['BAD']), 'invalid_argument');
  }
  { // Leftover temporary files are swept; oversized files are refused before reading (notes)
    const { store: s, files, reader } = setup();
    const meta = await s.create(profile('v1'), accept);
    await files.writeAtomic(`profiles/${meta.id}/r2.body.tmp-3`, new Uint8Array([1]));
    assert.equal(await s.sweep([]), 1);
    assert.ok(!files.paths().includes(`profiles/${meta.id}/r2.body.tmp-3`));
    files.data.set(`profiles/${meta.id}/r1.body`, new Uint8Array(store.MAX_BODY_BYTES + 4096));
    await code(reader.readBody(`${meta.id}:r1`), 'too_large');
  }
  { // Fresh nonce and data key per secret (review mutation I); inconsistent revisions in the index (mutation C)
    const { box, files, store: s } = setup();
    const a = await box.seal('body', '11111111-1111-4111-8111-111111111111', 1, text.encode('same'));
    const b = await box.seal('body', '11111111-1111-4111-8111-111111111111', 1, text.encode('same'));
    const nonce = data => JSON.parse(Buffer.from(data.subarray(8, 8 + Buffer.from(data).readUInt32BE(4))).toString()).nonce;
    assert.notEqual(nonce(a), nonce(b));
    assert.notDeepEqual(Buffer.from(a.subarray(-16)), Buffer.from(b.subarray(-16)));
    const meta = await s.create(profile('v1'), accept);
    await s.update(meta.id, 'v2', accept);
    const good = Buffer.from(await files.read('index.json', 1e9)).toString();
    await files.writeAtomic('index.json', new Uint8Array(Buffer.from(good.replace('"rev":2', '"rev":5'))));
    await code(s.list(), 'corrupt_index');
  }
  { // Rename preserves current.savedAt; corrupt summary fields in index.json are rejected
    const { store: s, files } = setup();
    const created = await s.create(profile('v1', { nodeCount: 8, appScope: 'only', appCount: 2, skippedNotesCount: 1 }), accept);
    assert.equal(created.nodeCount, 8);
    assert.equal(created.appScope, 'only');
    assert.equal(created.appCount, 2);
    assert.equal(created.skippedNotesCount, 1);
    const savedAtBefore = created.current.savedAt;
    const renamed = await s.rename(created.id, 'Renamed');
    assert.equal(renamed.name, 'Renamed');
    assert.equal(renamed.current.savedAt, savedAtBefore);
    await code(s.rename(created.id, 'bad\u202ename'), 'invalid_argument');

    const good = Buffer.from(await files.read('index.json', 1e9)).toString();
    await files.writeAtomic('index.json', new Uint8Array(Buffer.from(good.replace('"nodeCount":8', '"nodeCount":-3'))));
    await code(s.list(), 'corrupt_index');
  }
  { // R5: setSubscriptionUrl atomic commit point (index.json write failure preserves old URL & host; sweep cleans orphan)
    const { store: s, files } = setup();
    const meta = await s.create(profile('sub-body', { source: 'subscription', subscriptionUrl: 'https://old.example/sub?token=OLD' }), accept);
    assert.equal(meta.urlRev, 1);
    files.failWrites = /^index\.json$/;
    await assert.rejects(() => s.setSubscriptionUrl(meta.id, 'https://new.example/sub?token=NEW'), /injected crash/);
    files.failWrites = null;
    const oldUrlResult = await s.readSubscriptionUrl(meta.id).then(
      value => ({ ok: true, value }),
      err => ({ ok: false, message: err.message })
    );
    assert.deepEqual(oldUrlResult, { ok: true, value: 'https://old.example/sub?token=OLD' }); // rejects: setSubscriptionUrl overwrites old URL before index commit
    const listed = await s.list();
    assert.equal(listed[0].host, 'old.example');
    assert.equal(listed[0].urlRev, 1);
    assert.ok(!files.paths().includes(`profiles/${meta.id}/u2.url`));
    // Simulate crash leaving unreferenced u2.url behind -> sweep() reclaims it
    files.failWrites = /^index\.json$/;
    files.failRemoves = /u2\.url$/;
    await assert.rejects(() => s.setSubscriptionUrl(meta.id, 'https://new2.example/sub?token=NEW2'), /injected crash/);
    files.failWrites = null;
    files.failRemoves = null;
    assert.ok(files.paths().includes(`profiles/${meta.id}/u2.url`));
    assert.equal(await s.sweep([]), 1);
    assert.ok(!files.paths().includes(`profiles/${meta.id}/u2.url`));
    assert.equal(await s.readSubscriptionUrl(meta.id), 'https://old.example/sub?token=OLD');
  }
  { // R5 backward compatibility: legacy index.json without urlRev reads profiles/<id>/url and migrates to u1.url
    const { store: s, files, box } = setup();
    const id = '22222222-2222-4222-8222-222222222222';
    await files.writeAtomic(`profiles/${id}/r1.body`, await box.seal('body', id, 1, text.encode('legacy-body')));
    await files.writeAtomic(`profiles/${id}/url`, await box.seal('url', id, 0, text.encode('https://legacy.example/sub')));
    const legacyIndex = {
      format: 1,
      selected: id,
      profiles: [{
        id, name: 'Legacy', source: 'subscription', family: 'sing-box', dialect: 'sing-box-json',
        host: 'legacy.example', current: { rev: 1, savedAt: 100, bytes: 11 }, previous: null,
        nextRev: 2, status: 'ok', updatedAt: 100
      }]
    };
    await files.writeAtomic('index.json', new Uint8Array(Buffer.from(JSON.stringify(legacyIndex))));
    assert.equal(await s.readSubscriptionUrl(id), 'https://legacy.example/sub');
    await s.markUrlUnreadable(id);
    const links = new Map();
    const before = (await s.list(links))[0];
    assert.equal(before.status, 'ok');
    assert.equal(links.get(id), 'https://legacy.example/sub');
    assert.equal((await s.list())[0].status, 'url_unreadable', 'preview does not rewrite the index');
    const read = files.read.bind(files);
    files.read = async (path, limit) => {
      if (path.endsWith('/url')) throw new Error('temporary file I/O failure');
      return read(path, limit);
    };
    assert.equal((await s.list(links)).length, 1);
    assert.equal(links.size, 0);
    files.read = read;
    assert.equal((await s.list(links))[0].status, 'ok');
    const updated = await s.setSubscriptionUrl(id, 'https://migrated.example/sub');
    await code(s.readSubscriptionUrl(id, before), 'stale_refresh');
    await code(s.markUrlUnreadable(id, before), 'stale_refresh');
    assert.equal((await s.list())[0].status, 'ok');
    assert.equal(updated.urlRev, 1);
    assert.equal(updated.host, 'migrated.example');
    assert.equal(await s.readSubscriptionUrl(id), 'https://migrated.example/sub');
    assert.ok(!files.paths().includes(`profiles/${id}/url`));
  }
  { // No key service for new files, including a fresh Extension reader.
    const { files, keys, store: s } = setup();
    keys.ensureKey = keys.currentKeyId = async () => assert.fail('unexpected key access');
    const { id } = await s.create(profile('v1', { source: 'subscription', subscriptionUrl: URL }), accept);
    await s.update(id, 'v2', accept);
    files.corruptWrites = /u2\.url$/;
    await code(s.setSubscriptionUrl(id, 'https://other.example/sub'), 'integrity');
    assert.equal(await s.readSubscriptionUrl(id), URL);
    files.corruptWrites = null;
    await s.setSubscriptionUrl(id, 'https://other.example/sub');
    const restarted = setup(files, keys);
    assert.equal(await restarted.reader.readBody(`${id}:r2`), 'v2');
    assert.equal(await restarted.store.readSubscriptionUrl(id), 'https://other.example/sub');
    const path = `profiles/${id}/r2.body`;
    const data = files.data.get(path);
    for (const invalid of [data.slice(0, -1), text.encode('v2'), text.encode('PPP9unknown')]) {
      await files.writeAtomic(path, invalid);
      await code(restarted.reader.readBody(`${id}:r2`), 'integrity');
    }
  }
  for (const replace of ['body', 'url']) {
    const { files, keys, box, store: s } = setup();
    const { id } = await s.create(profile('old', { source: 'subscription', subscriptionUrl: URL }), accept);
    const body = await box.seal('body', id, 1, text.encode('old'));
    const url = await box.seal('url', id, 1, text.encode(URL));
    const base = `profiles/${id}/`;
    await files.writeAtomic(base + 'r1.body', body);
    await files.writeAtomic(base + 'u1.url', url);
    const links = new Map();
    await s.list(links);
    assert.equal(links.get(id), URL);
    await s.edit(id, { name: 'renamed', subscriptionUrl: URL });
    assert.deepEqual(files.data.get(base + 'r1.body'), body);
    assert.deepEqual(files.data.get(base + 'u1.url'), url);
    if (replace === 'body') await s.update(id, 'new', accept);
    else await s.setSubscriptionUrl(id, 'https://new.example/sub');
    const { reader, store } = setup(files, keys);
    const meta = (await store.list())[0];
    assert.equal(await reader.readBody(`${id}:r${meta.current.rev}`), replace === 'body' ? 'new' : 'old');
    assert.equal(await store.readSubscriptionUrl(id), replace === 'url' ? 'https://new.example/sub' : URL);
    const legacy = files.data.get(base + (replace === 'url' ? 'r1.body' : 'u1.url'));
    legacy[legacy.length - 1] ^= 1;
    await code(replace === 'url' ? reader.readBody(`${id}:r1`) : store.readSubscriptionUrl(id), 'integrity');
    await store.remove(id, []);
    assert.deepEqual(files.paths(), ['index.json']);
  }
  { // R6: post-commit cleanup failures do not fail committed update, setSubscriptionUrl, or remove; sweep reclaims
    const { store: s, files } = setup();
    const meta = await s.create(profile('v1', { source: 'subscription', subscriptionUrl: 'https://a.example/1' }), accept);
    await s.update(meta.id, 'v2', accept);
    files.failRemoves = /r2\.body$/;
    const updateOutcome = await s.update(meta.id, 'v3', accept).then(
      value => ({ ok: true, value }),
      err => ({ ok: false, error: err.message })
    );
    assert.equal(updateOutcome.ok, true, updateOutcome.error || ''); // rejects: update throws on post-commit old revision cleanup failure
    const afterUpdate = updateOutcome.value;
    assert.equal(afterUpdate.current.rev, 3);
    assert.equal(s.pendingCleanupCount(), 1);
    assert.ok(files.paths().includes(`profiles/${meta.id}/r2.body`));

    files.failRemoves = /u1\.url$/;
    const afterUrl = await s.setSubscriptionUrl(meta.id, 'https://b.example/2');
    assert.equal(afterUrl.urlRev, 2);
    assert.equal(s.pendingCleanupCount(), 2);
    assert.ok(files.paths().includes(`profiles/${meta.id}/u1.url`));

    files.failRemoves = null;
    assert.equal(await s.sweep([]), 2);
    assert.deepEqual(files.paths(), ['index.json', `profiles/${meta.id}/r3.body`, `profiles/${meta.id}/u2.url`]);

    files.failRemoves = new RegExp(`^profiles/${meta.id}$`);
    await s.remove(meta.id, []);
    assert.equal(s.pendingCleanupCount(), 3);
    assert.equal((await s.list()).length, 0);
    files.failRemoves = null;
    assert.equal(await s.sweep([]), 1);
    assert.deepEqual(files.paths(), ['index.json']);
  }
  { // R26: save enforces MAX_INDEX_BYTES before atomic write and preserves prior index.json
    const { store: s, files } = setup();
    const id = '33333333-3333-4333-8333-333333333333';
    const largeHost = 'a'.repeat(4 * 1024 * 1024 - 500);
    const nearLimitIndex = {
      format: 1,
      selected: id,
      profiles: [{
        id, name: 'NearLimit', source: 'file', family: 'sing-box', dialect: 'sing-box-json',
        host: largeHost, current: { rev: 1, savedAt: 100, bytes: 10 }, previous: null,
        nextRev: 2, status: 'ok', updatedAt: 100, quota: null, nodeCount: 0,
        appScope: 'all', appCount: 0, skippedNotesCount: 0, lastRefreshErrorCode: '',
        lastRefreshFailedAt: 0, urlRev: 0
      }]
    };
    const initialRaw = text.encode(JSON.stringify(nearLimitIndex));
    await files.writeAtomic('index.json', initialRaw);
    await code(s.create(profile('Overflow', { name: 'Second' }), accept), 'too_large');
    const list = await s.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, id);
    assert.equal(list[0].name, 'NearLimit');
    assert.deepEqual(files.paths(), ['index.json']);
  }
  { // R27: create(..., true) selects atomically; edit commits name+url atomically and rolls back on failure
    const { store: s, files } = setup();
    const first = await s.create(profile('v1', { name: 'First', source: 'subscription', subscriptionUrl: 'https://a.example/1' }), accept, true);
    assert.equal(await s.selected(), first.id);

    files.failWrites = /^index\.json$/;
    await assert.rejects(s.create(profile('v2', { name: 'Second' }), accept, true), /injected crash/);
    files.failWrites = null;
    assert.equal(await s.selected(), first.id);
    assert.equal((await s.list()).length, 1);

    // Invalid name or URL or URL on file profile rejects before writing any new u<rev>.url
    const local = await s.create(profile('local', { name: 'Local' }), accept, false);
    await code(s.edit(local.id, { name: 'Local2', subscriptionUrl: 'https://evil.example/sub' }), 'invalid_argument');
    assert.equal((await s.list()).find(p => p.id === local.id).name, 'Local');
    await code(s.edit(first.id, { name: 'Bad\u202eName', subscriptionUrl: 'https://b.example/2' }), 'invalid_argument');
    await code(s.edit(first.id, { name: 'RenamedFirst', subscriptionUrl: 'http://insecure.example/2' }), 'invalid_argument');
    assert.equal((await s.list()).find(p => p.id === first.id).name, 'First');
    assert.equal(await s.readSubscriptionUrl(first.id), 'https://a.example/1');
    assert.ok(!files.paths().includes(`profiles/${first.id}/u2.url`));

    // index.json write failure during edit rolls back u2.url and keeps both old name and old URL
    files.failWrites = /^index\.json$/;
    await assert.rejects(s.edit(first.id, { name: 'HalfRenamed', subscriptionUrl: 'https://b.example/2' }), /injected crash/);
    files.failWrites = null;
    const afterFail = (await s.list()).find(p => p.id === first.id);
    assert.equal(afterFail.name, 'First');
    assert.equal(afterFail.urlRev, 1);
    assert.equal(await s.readSubscriptionUrl(first.id), 'https://a.example/1');
    assert.ok(!files.paths().includes(`profiles/${first.id}/u2.url`));

    // Successful atomic edit updates both name and URL and removes old u1.url
    const edited = await s.edit(first.id, { name: 'EditedFirst', subscriptionUrl: 'https://b.example/2' });
    assert.equal(edited.name, 'EditedFirst');
    assert.equal(edited.urlRev, 2);
    assert.equal(edited.host, 'b.example');
    assert.equal(await s.readSubscriptionUrl(first.id), 'https://b.example/2');
    assert.ok(!files.paths().includes(`profiles/${first.id}/u1.url`));
  }
  { // R14: ChunkedRead handles multi-chunk short reads without overwriting, premature EOF, and > maxBytes
    const payload = new Uint8Array(70000);
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = i % 251;
    }
    const makeSyncReader = (src, step) => {
      let pos = 0;
      return (buf) => {
        const end = Math.min(src.length, pos + step, pos + buf.byteLength);
        const n = end - pos;
        if (n <= 0) return 0;
        new Uint8Array(buf, 0, n).set(src.subarray(pos, end));
        pos = end;
        return n;
      };
    };
    const makeAsyncReader = (src, step) => {
      const sync = makeSyncReader(src, step);
      return async (buf) => sync(buf);
    };

    const syncOut = readAllChunksSync(makeSyncReader(payload, 7), 100000, payload.length);
    assert.deepEqual(syncOut, payload);
    const asyncOut = await readAllChunksAsync(makeAsyncReader(payload, 7), 100000);
    assert.deepEqual(asyncOut, payload);

    assert.throws(() => readAllChunksSync(makeSyncReader(payload.subarray(0, 42), 7), 100, 100), (e) => e.code === 'short_read');
    await assert.rejects(readAllChunksAsync(makeAsyncReader(payload.subarray(0, 42), 7), 100, 100), (e) => e.code === 'short_read');

    assert.throws(() => readAllChunksSync(makeSyncReader(payload.subarray(0, 51), 30), 50), (e) => e.code === 'too_large');
    await assert.rejects(readAllChunksAsync(makeAsyncReader(payload.subarray(0, 51), 30), 50), (e) => e.code === 'too_large');
    await assert.rejects(readAllChunksAsync(makeAsyncReader(payload.subarray(0, 10), 10), 50, 51), (e) => e.code === 'too_large');
  }
  await require('./crash-store.cjs').verify(setupDisk);
  console.log('PASS: profile store tests (including process death before/after index rename)');
}

const watchdog = setTimeout(() => { console.error('FAIL: profile store tests did not settle'); process.exit(1); }, 20000);
const run = process.argv[3] === '--crash-writer'
  ? require('./crash-store.cjs').writer(setupDisk, process.argv[4], process.argv[5], profile, accept)
  : main();
run.then(() => clearTimeout(watchdog), require('../mutation_failure.cjs'));
