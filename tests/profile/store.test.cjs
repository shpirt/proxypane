// Profile store faults (ADR 0009): real AES-256-GCM through Node crypto, an in-memory file
// system with crash injection, and a keystore stand-in whose key can disappear.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const store = require(process.argv[2]);
const { ProfileStore, ProfileReader, SecretBox, StoreError, NewProfile, ValidationResult } = store;

class MemoryFiles {
  constructor() { this.data = new Map(); this.failWrites = null; }
  async read(path) { const value = this.data.get(path); return value === undefined ? undefined : Uint8Array.from(value); }
  async writeAtomic(path, data) {
    if (this.failWrites !== null && this.failWrites.test(path)) throw new Error(`injected crash before rename of ${path}`);
    this.data.set(path, Uint8Array.from(data));
  }
  async remove(path) { this.data.delete(path); }
  async removeTree(path) { for (const key of [...this.data.keys()]) if (key.startsWith(`${path}/`)) this.data.delete(key); }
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
  async ensureKey() { if (this.key === null) { this.key = crypto.randomBytes(32); this.created++; } }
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
function setup() {
  const files = new MemoryFiles(), keys = new Keystore();
  const box = new SecretBox(keys, aead, text);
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
  { // round trip, Extension-side reader, no plaintext at rest
    const { files, store: s, reader } = setup();
    const seen = [];
    const meta = await s.create(profile(SECRET, { source: 'subscription', subscriptionUrl: URL }),
      async (body, ref) => { seen.push(ref); assert.equal(body, SECRET); return result(true); });
    assert.match(seen[0], /^[0-9a-f-]{36}:r1$/);
    assert.equal(meta.host, 'sub.example.com');
    assert.equal(await reader.readBody(`${meta.id}:r1`), SECRET);
    assert.equal(await s.readSubscriptionUrl(meta.id), URL);
    const raw = files.everything();
    for (const secret of ['SECRET-UUID', 'hunter2', 'TOKEN-abcdef', 'subscribe', 'user:pw']) assert.ok(!raw.includes(secret), secret);
    assert.deepEqual(files.paths(), ['index.json', `profiles/${meta.id}/r1.body`, `profiles/${meta.id}/url`]);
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
  { // retention: current and previous only
    const { store: s, files, reader } = setup();
    const meta = await s.create(profile('v1'), accept);
    await s.update(meta.id, 'v2', accept);
    const third = await s.update(meta.id, 'v3', accept);
    assert.equal(third.current.rev, 3); assert.equal(third.previous.rev, 2);
    assert.deepEqual(files.paths(), ['index.json', `profiles/${meta.id}/r2.body`, `profiles/${meta.id}/r3.body`]);
    assert.equal(await reader.readBody(`${meta.id}:r2`), 'v2');
    await code(reader.readBody(`${meta.id}:r1`), 'not_found');
  }
  { // crash between sealing and the index swap keeps the old state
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
    const original = await files.read(pathA);
    const flipped = Uint8Array.from(original); flipped[flipped.length - 1] ^= 1;
    await files.writeAtomic(pathA, flipped);
    await code(reader.readBody(`${a.id}:r1`), 'integrity');
    await files.writeAtomic(pathB, original); // A's file in B's slot
    await code(reader.readBody(`${b.id}:r1`), 'integrity');
    const forged = Buffer.from(original).toString('latin1').replace(a.id, b.id); // header claims B, AAD was A
    await files.writeAtomic(pathB, new Uint8Array(Buffer.from(forged, 'latin1')));
    await code(reader.readBody(`${b.id}:r1`), 'integrity');
    await files.writeAtomic(pathA, new Uint8Array([1, 2, 3]));
    await code(reader.readBody(`${a.id}:r1`), 'integrity');
  }
  { // key unavailable: no plaintext fallback, metadata kept, new data under a new key only
    const { store: s, keys, reader } = setup();
    const meta = await s.create(profile('old-secret'), accept);
    keys.key = null;
    await code(reader.readBody(`${meta.id}:r1`), 'key_unavailable');
    await s.markUnreadable(meta.id);
    assert.equal((await s.list())[0].status, 'unreadable');
    const updated = await s.update(meta.id, 'new-secret', accept);
    assert.equal(keys.created, 2);
    assert.equal(updated.status, 'ok');
    assert.equal(await reader.readBody(`${meta.id}:r2`), 'new-secret');
    await code(reader.readBody(`${meta.id}:r1`), 'integrity');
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
    const good = Buffer.from(await files.read('index.json')).toString();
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
  console.log('PASS: profile store tests');
}

const watchdog = setTimeout(() => { console.error('FAIL: profile store tests did not settle'); process.exit(1); }, 20000);
main().then(() => clearTimeout(watchdog), error => { console.error(error); process.exit(1); });
