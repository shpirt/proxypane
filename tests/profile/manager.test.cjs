// ProfileManager and SubscriptionDownloader host tests (no network).
const LegacyBox = require('./legacy-box.cjs');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const storeMod = require(process.argv[2]);
const {
  decodeStrictUtf8, ProfileActionError, ProfileManager, ProfileReader, ProfileStore, resolveHttpsRedirect,
  SecretBox, StoreError, SubscriptionDownloader
} = storeMod;

class MemoryFiles {
  constructor() { this.data = new Map(); this.failWrites = null; this.readCount = 0; }
  async read(path, maxBytes) {
    this.readCount++;
    assert.ok(Number.isInteger(maxBytes) && maxBytes > 0);
    const value = this.data.get(path);
    if (value !== undefined && value.length > maxBytes) throw new StoreError('too_large', 'cap');
    return value === undefined ? undefined : Uint8Array.from(value);
  }
  async writeAtomic(path, data) {
    if (this.failWrites !== null && this.failWrites.test(path)) throw new Error(`injected write fail: ${path}`);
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
    } catch (_error) { throw new StoreError('integrity', 'tag mismatch'); }
  }
};

class Keystore {
  constructor() { this.key = null; this.id = ''; }
  async ensureKey() {
    if (this.key === null) { this.key = crypto.randomBytes(32); this.id = crypto.randomBytes(16).toString('hex'); }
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

const textCodec = { encode: s => new Uint8Array(Buffer.from(s, 'utf8')), decode: d => Buffer.from(d).toString('utf8') };
let clockNow = 5000;

function makeCheck() {
  return (body) => {
    try {
      const parsed = JSON.parse(body);
      if (parsed && parsed.ok === true) return { ok: true, code: '', notes: parsed.notes || [] };
      return { ok: false, code: (parsed && parsed.code) || 'unsupported:profile', notes: [] };
    } catch (_e) {
      return { ok: false, code: 'invalid:json', notes: [] };
    }
  };
}

function setup(handler, vpnActiveFn, check = makeCheck()) {
  const files = new MemoryFiles();
  const keys = new Keystore();
  const box = new SecretBox(keys, aead, textCodec);
  const store = new ProfileStore(files, box, textCodec, () => ++clockNow, aead.random);
  const reader = new ProfileReader(files, new SecretBox(keys, aead, textCodec), textCodec);
  const calls = [];
  const transport = {
    async get(url, timeoutMs, maxBytes) {
      calls.push({ url, timeoutMs, maxBytes });
      return handler(url, timeoutMs, maxBytes);
    }
  };
  let active = false;
  let runningId = '';
  const downloader = new SubscriptionDownloader(transport);
  const manager = new ProfileManager({
    store,
    coreIds: ['sing-box'],
    family: 'sing-box',
    dialect: 'sing-box-json',
    maxConfigBytes: 1024 * 1024,
    check,
    downloader,
    isVpnActive: vpnActiveFn || (() => active),
    getRunningProfileId: () => runningId
  });
  return {
    files,
    keys,
    store,
    reader,
    calls,
    manager,
    setActive: v => { active = v; },
    setRunningId: id => { runningId = id; }
  };
}

async function expectActionError(promise, expectedCode, forbiddenText) {
  let caught = null;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof ProfileActionError, `expected ProfileActionError, got ${caught}`);
  assert.equal(caught.code, expectedCode, caught.message);
  if (forbiddenText) {
    assert.ok(!caught.message.includes(forbiddenText), `leaked forbidden text in: ${caught.message}`);
  }
  return caught;
}

async function main() {
  // 1. decodeStrictUtf8 accepts valid ASCII + multi-byte UTF-8 and rejects malformed sequences.
  assert.equal(decodeStrictUtf8(Uint8Array.from(Buffer.from('hello-世界-🚀', 'utf8'))), 'hello-世界-🚀');
  for (const bad of [
    [0x80], // stray continuation
    [0xc0, 0xaf], // overlong /
    [0xe0, 0x80, 0xaf], // overlong 3-byte
    [0xed, 0xa0, 0x80], // UTF-16 surrogate U+D800
    [0xf4, 0x90, 0x80, 0x80], // > U+10FFFF
    [0xe2, 0x82] // truncated
  ]) {
    assert.throws(() => decodeStrictUtf8(Uint8Array.from(bad)), err => err instanceof ProfileActionError && err.code === 'invalid_utf8');
  }

  // 2. resolveHttpsRedirect: HTTPS-only, relative paths, non-https refused.
  assert.equal(resolveHttpsRedirect('https://sub.example.com/a/b?x=1', 'https://cdn.example.com/c'), 'https://cdn.example.com/c');
  assert.equal(resolveHttpsRedirect('https://sub.example.com/a/b?x=1', '/v2/cfg'), 'https://sub.example.com/v2/cfg');
  assert.equal(resolveHttpsRedirect('https://sub.example.com/a/b', 'next/../cfg.json'), 'https://sub.example.com/a/cfg.json');
  assert.equal(resolveHttpsRedirect('https://sub.example.com/a/b', '//other.example.com/p'), 'https://other.example.com/p');
  assert.equal(resolveHttpsRedirect('https://sub.example.com/a#b/c?d', 'rel'), 'https://sub.example.com/rel');
  assert.equal(resolveHttpsRedirect('https://sub.example.com/a/b?x=1', '#frag'), 'https://sub.example.com/a/b?x=1#frag');
  assert.equal(resolveHttpsRedirect('https://sub.example.com/a/b', '/a/b/..'), 'https://sub.example.com/a/');
  assert.equal(resolveHttpsRedirect('https://sub.example.com/a/b', '/a/b/.'), 'https://sub.example.com/a/b/');
  assert.equal(resolveHttpsRedirect('https://[2001:db8::1]:8443/a', '/b'), 'https://[2001:db8::1]:8443/b');
  assert.throws(() => resolveHttpsRedirect('http://ab.example.com/x', '/y'),
    err => err instanceof ProfileActionError && err.code === 'invalid_url');
  for (const badTarget of ['https://[2001:db8::1]garbage/x', 'https://example.com:notaport/x']) {
    assert.throws(() => resolveHttpsRedirect('https://sub.example.com/a', badTarget),
      err => err instanceof ProfileActionError && err.code === 'redirect_refused');
  }
  for (const badLoc of ['http://sub.example.com/x', 'file:///etc/passwd', 'javascript:alert(1)', '', 'https://sub.example.com/a b']) {
    assert.throws(() => resolveHttpsRedirect('https://sub.example.com/a', badLoc),
      err => err instanceof ProfileActionError && err.code === 'redirect_refused');
  }

  // 3. SubscriptionDownloader: redirects, limits, error redaction.
  {
    const secretUrl = 'https://user:pw@sub.example.com/sub?token=SECRET-TOK-99';
    const validBody = JSON.stringify({ ok: true, notes: ['overridden:inbounds[0].mtu'] });
    let step = 0;
    const dl = new SubscriptionDownloader({
      async get(url) {
        step++;
        if (step === 1) return { statusCode: 302, location: '/step2?k=1', body: new Uint8Array(0) };
        assert.equal(url, 'https://user:pw@sub.example.com/step2?k=1');
        return { statusCode: 200, location: '', body: Uint8Array.from(Buffer.from(validBody, 'utf8')) };
      }
    });
    assert.equal(await dl.download(secretUrl), validBody);

    // Non-https redirect rejected
    const nonHttpsErr = await expectActionError(
      new SubscriptionDownloader({ async get() { return { statusCode: 302, location: 'http://evil.example/x', body: new Uint8Array(0) }; } }).download(secretUrl),
      'redirect_refused'
    );
    assert.equal(nonHttpsErr.detailCode, 'redirect_non_https'); // rejects: redirect allows non-https scheme
    // Redirect limit rejected (returns 200 on hop 4 if limit of 2 were ignored)
    let redirHops = 0;
    await expectActionError( // rejects: downloader ignores redirect limit
      new SubscriptionDownloader({
        async get() {
          redirHops++;
          if (redirHops <= 3) return { statusCode: 302, location: '/loop', body: new Uint8Array(0) };
          return { statusCode: 200, location: '', body: Uint8Array.from(Buffer.from(validBody, 'utf8')) };
        }
      }).download(secretUrl, { maxRedirects: 2 }),
      'redirect_refused'
    );
    // Size limit rejected
    await expectActionError( // rejects: downloader ignores maxBytes
      new SubscriptionDownloader({ async get() { return { statusCode: 200, location: '', body: new Uint8Array(100) }; } }).download(secretUrl, { maxBytes: 50 }),
      'too_large'
    );
    // Empty body rejected
    await expectActionError(
      new SubscriptionDownloader({ async get() { return { statusCode: 200, location: '', body: new Uint8Array(0) }; } }).download(secretUrl),
      'invalid_profile'
    );
    // HTTP error status
    const httpErr = await expectActionError(
      new SubscriptionDownloader({ async get() { return { statusCode: 503, location: '', body: new Uint8Array(0) }; } }).download(secretUrl),
      'http_status', 'SECRET-TOK-99'
    );
    assert.equal(httpErr.httpStatus, 503);
    // Raw transport error with URL/token never leaks
    await expectActionError( // rejects: downloader leaks raw transport error
      new SubscriptionDownloader({ async get() { throw new Error(`connect failed for ${secretUrl}`); } }).download(secretUrl),
      'network_error', 'SECRET-TOK-99'
    );
  }

  // 4. ProfileManager lifecycle: add subscription, failed refresh preserves r1, successful refresh creates r2, delete cleans core workDir.
  {
    const subUrl = 'https://sub.example.com/api?token=SUB-SECRET-123';
    const r1Body = JSON.stringify({ ok: true, rev: 1 });
    const badBody = JSON.stringify({ ok: false, code: 'unsupported:dns.servers[0].type' });
    const r2Body = JSON.stringify({ ok: true, rev: 2 });
    let nextBody = r1Body;
    const ctx = setup(async () => ({ statusCode: 200, location: '', body: Uint8Array.from(Buffer.from(nextBody, 'utf8')) }));

    const added = await ctx.manager.addSubscription('My Sub', subUrl, true);
    assert.equal(added.meta.host, 'sub.example.com');
    assert.equal(added.meta.current.rev, 1);
    assert.equal(await ctx.manager.selectedId(), added.meta.id);
    assert.ok(!textCodec.decode(ctx.files.data.get('index.json')).includes('SUB-SECRET-123'));

    // Failed refresh keeps r1 intact
    nextBody = badBody;
    await expectActionError(ctx.manager.refreshSubscription(added.meta.id), 'invalid_profile', 'SUB-SECRET-123');
    assert.equal(await ctx.reader.readBody(`${added.meta.id}:r1`), r1Body);

    assert.equal((await ctx.manager.list())[0].lastRefreshErrorCode, 'unsupported:dns.servers_0_.type');
    nextBody = JSON.stringify({ ok: false, code: 'too_large:config' });
    await expectActionError(ctx.manager.refreshSubscription(added.meta.id), 'invalid_profile');
    assert.equal((await ctx.manager.list())[0].lastRefreshErrorCode, 'too_large');
    // Successful refresh -> r2
    nextBody = r2Body;
    const updated = await ctx.manager.refreshSubscription(added.meta.id);
    assert.equal(updated.meta.current.rev, 2);
    assert.equal(await ctx.reader.readBody(`${added.meta.id}:r2`), r2Body);

    const r3Body = JSON.stringify({ ok: true, rev: 3 });
    nextBody = r3Body;
    const third = await ctx.manager.refreshSubscription(added.meta.id);
    assert.equal(third.meta.current.rev, 3);
    // select('') fails without clearing selectedId
    await expectActionError(ctx.manager.select(''), 'invalid_argument');
    assert.equal(await ctx.manager.selectedId(), added.meta.id);

    // VPN-active guard blocks deleting the running profile & sweep(), while allowing online add/refresh & non-running delete
    ctx.setActive(true);
    ctx.setRunningId(added.meta.id);
    await expectActionError(ctx.manager.deleteProfile(added.meta.id), 'vpn_active_disconnect_required');
    await expectActionError(ctx.manager.sweep(), 'vpn_active_disconnect_required');

    ctx.setActive(false);
    const queued = ctx.manager.deleteProfile(added.meta.id);
    ctx.setActive(true);
    await expectActionError(queued, 'vpn_active_disconnect_required'); // rejects: deleteProfile skips VPN active guard

    // Online addSubscription succeeds while VPN is active, and non-running profile can be deleted without disconnecting
    const onlineIdle = await ctx.manager.addSubscription('OnlineIdle', subUrl, false);
    assert.equal(onlineIdle.changed, true);
    await ctx.manager.deleteProfile(onlineIdle.meta.id);

    // Online refreshSubscription with unchanged body returns changed:false without bumping rev
    nextBody = r3Body;
    const unchangedRefresh = await ctx.manager.refreshSubscription(added.meta.id);
    assert.equal(unchangedRefresh.changed, false); // rejects: refreshSubscription ignores unchanged body
    assert.equal(unchangedRefresh.meta.current.rev, 3);

    // Online refreshSubscription with changed body bumps rev and returns changed:true
    const r4Body = JSON.stringify({ ok: true, rev: 4 });
    nextBody = r4Body;
    const changedRefresh = await ctx.manager.refreshSubscription(added.meta.id);
    assert.equal(changedRefresh.changed, true);
    assert.equal(changedRefresh.meta.current.rev, 4);
    assert.equal(await ctx.reader.readBody(`${added.meta.id}:r3`), r3Body);
    ctx.setRunningId('');
    ctx.setActive(false);
    assert.equal(await ctx.store.sweep([], () => true), 0);
    assert.equal(await ctx.reader.readBody(`${added.meta.id}:r3`), r3Body);
    assert.equal(await ctx.store.sweep([], () => false), 1);
    assert.equal(await ctx.manager.sweep(), 0);
    await assert.rejects(ctx.reader.readBody(`${added.meta.id}:r3`), StoreError);

    // Delete removes profile + url + core workDir
    await ctx.files.writeAtomic(`cores/sing-box/${added.meta.id}/cache.db`, new Uint8Array([1, 2, 3]));
    await ctx.manager.deleteProfile(added.meta.id);
    assert.deepEqual(ctx.files.paths(), ['index.json']); // rejects: deleteProfile skips core directory cleanup
    assert.equal(await ctx.manager.selectedId(), '');
  }

  // 5. url_unreadable when key is lost + recovery via updateSubscriptionUrl + missing profile N1
  {
    const subUrl = 'https://sub.example.com/sub?t=abc';
    const r1Body = JSON.stringify({ ok: true });
    const ctx = setup(async () => ({ statusCode: 200, location: '', body: Uint8Array.from(Buffer.from(r1Body, 'utf8')) }));
    await expectActionError(ctx.manager.refreshSubscription('00000000-0000-4000-8000-000000000000'), 'not_found');
    const added = await ctx.manager.addSubscription('Sub2', subUrl, false);
    const legacy = new LegacyBox(ctx.keys, aead, textCodec);
    const id = added.meta.id;
    await ctx.files.writeAtomic(`profiles/${id}/u1.url`, await legacy.seal('url', id, 1, textCodec.encode(subUrl)));
    await ctx.files.writeAtomic(`profiles/${id}/r1.body`, await legacy.seal('body', id, 1, textCodec.encode(r1Body)));
    const unwrap = ctx.keys.unwrap;
    ctx.keys.unwrap = async () => { throw new StoreError('keystore_error', 'transient'); };
    const failing = await expectActionError(ctx.manager.refreshSubscription(added.meta.id), 'store_error', 'transient');
    assert.equal(failing.detailCode, 'keystore_error');
    assert.equal((await ctx.manager.list())[0].status, 'ok');
    assert.equal(ctx.calls.length, 1);
    ctx.keys.unwrap = unwrap;
    const retry = await ctx.manager.refreshSubscription(added.meta.id);
    assert.equal(retry.meta.current.rev, 1);
    assert.equal(ctx.calls.length, 2);
    ctx.keys.key = null;
    ctx.keys.id = '';
    await expectActionError(ctx.manager.refreshSubscription(added.meta.id), 'url_unreadable');
    assert.equal((await ctx.manager.list())[0].status, 'url_unreadable');
    await ctx.manager.updateSubscriptionUrl(added.meta.id, 'https://new.example.com/sub');
    const currentKeyId = ctx.keys.currentKeyId;
    ctx.keys.currentKeyId = async () => { throw new StoreError('keystore_error', 'temporary'); };
    const error = await expectActionError(ctx.manager.refreshSubscription(id), 'store_error');
    assert.equal(error.detailCode, 'keystore_error');
    assert.equal((await ctx.manager.list())[0].current.rev, 1);
    ctx.keys.currentKeyId = currentKeyId;
    const refreshed = await ctx.manager.refreshSubscription(added.meta.id);
    assert.equal(refreshed.meta.host, 'new.example.com');
    assert.equal(refreshed.meta.current.rev, 2);
  }

  // 6. N5 & B2: ProfileManager sanitizes unsafe check codes and does not mask store errors when ok:true
  {
    const files = new MemoryFiles();
    const keys = new Keystore();
    const box = new SecretBox(keys, aead, textCodec);
    const store = new ProfileStore(files, box, textCodec, () => ++clockNow, aead.random);
    const dl = new SubscriptionDownloader({ async get() { return { statusCode: 200, location: '', body: new Uint8Array(0) }; } });
    const manager = new ProfileManager({
      store,
      coreIds: ['sing-box'],
      family: 'sing-box',
      dialect: 'sing-box-json',
      maxConfigBytes: 1024 * 1024,
      check: (body) => body === 'good'
        ? { ok: true, code: 'should_not_mask', notes: [] }
        : { ok: false, code: `bad code\nwith spaces ${'x'.repeat(120)}`, notes: [] },
      downloader: dl,
      isVpnActive: () => false
    });
    const badErr = await expectActionError(manager.importFile('Unsafe', 'bad', false), 'invalid_profile', '\n');
    assert.ok(!badErr.detailCode.includes(' '), badErr.detailCode);
    assert.ok(badErr.detailCode.length <= 96);
    files.failWrites = /^index\.json$/;
    await expectActionError(manager.importFile('StoreFail', 'good', false), 'store_error', 'should_not_mask');
  }

  // 7. Mid-download VPN activation succeeds cleanly for addSubscription and refreshSubscription
  {
    const subUrl = 'https://sub.example.com/midflight';
    const r1Body = JSON.stringify({ ok: true, rev: 1 });
    const r2Body = JSON.stringify({ ok: true, rev: 2 });
    let nextBody = r1Body;
    let flipActiveInFlight = false;
    let ctxRef = null;
    ctxRef = setup(async () => {
      if (flipActiveInFlight) {
        ctxRef.setActive(true);
      }
      return { statusCode: 200, location: '', body: Uint8Array.from(Buffer.from(nextBody, 'utf8')) };
    });

    const initial = await ctxRef.manager.addSubscription('Initial', subUrl, true);
    assert.equal(await ctxRef.manager.selectedId(), initial.meta.id);

    // 7a. addSubscription: VPN becomes active while download is in flight
    flipActiveInFlight = true;
    const midAdded = await ctxRef.manager.addSubscription('MidAdd', subUrl, false);
    assert.equal(midAdded.changed, true);
    flipActiveInFlight = false;
    ctxRef.setActive(false);
    assert.equal((await ctxRef.manager.list()).length, 2);
    assert.equal(await ctxRef.manager.selectedId(), initial.meta.id);

    // 7b. refreshSubscription: VPN becomes active while download is in flight
    nextBody = r2Body;
    flipActiveInFlight = true;
    const midRefreshed = await ctxRef.manager.refreshSubscription(initial.meta.id);
    assert.equal(midRefreshed.changed, true);
    flipActiveInFlight = false;
    ctxRef.setActive(false);
    const listAfter = await ctxRef.manager.list();
    assert.equal(listAfter[0].current.rev, 2);
    assert.equal(await ctxRef.manager.selectedId(), initial.meta.id);
  }

  // 8. Async ProfileChecker (e.g. native PpBoxCheckConfig) is awaited on import and rejection
  {
    const files = new MemoryFiles();
    const keys = new Keystore();
    const box = new SecretBox(keys, aead, textCodec);
    const store = new ProfileStore(files, box, textCodec, () => ++clockNow, aead.random);
    const dl = new SubscriptionDownloader({ async get() { return { statusCode: 200, location: '', body: new Uint8Array(0) }; } });
    const manager = new ProfileManager({
      store,
      coreIds: ['sing-box'],
      family: 'sing-box',
      dialect: 'sing-box-json',
      maxConfigBytes: 1024 * 1024,
      check: async (body) => {
        await Promise.resolve();
        return body === 'good'
          ? { ok: true, code: '', notes: ['ignored:services'] }
          : { ok: false, code: 'core_check:invalid_config', notes: [] };
      },
      downloader: dl,
      isVpnActive: () => false
    });
    const okRes = await manager.importFile('AsyncOk', 'good', true);
    assert.deepEqual(okRes.notes, ['ignored:services']);
    const asyncBad = await expectActionError(manager.importFile('AsyncBad', 'bad', false), 'invalid_profile');
    assert.equal(asyncBad.detailCode, 'core_check:invalid_config');
  }

  // Use advisory filenames from the final HTTPS response only. Bad metadata must not reject the body.
  {
    const cases = [
      ['attachment; filename="My; Daily.json"', 'My; Daily'],
      ['inline; FILENAME=Daily.JSON', 'Daily'],
      ["attachment; filename*=utf-8''%FF; filename=Good.json", 'Good'],
      ['attachment; filename=One; filename=Two'],
      ['attachment; filename="broken'],
      ['attachment; filename="Bad\r\nHeader.json"'],
      ['attachment; filename="../../outside.json"'],
      ["attachment; filename*=UTF-8''%E2%80%AEhidden.json"],
      ['attachment; filename="https://sub.example/x?t=secret"'],
      ['attachment; filename="token=secret.json"'],
      ['attachment; filename="secret.json"'],
      ['attachment; filename="private.json"'],
      ['attachment; filename="redirectKey.json"'],
      ['attachment; filename="0123456789abcdef0123456789abcdef.json"'],
      ['attachment; filename="12345678-abcd-abcd-abcd-123456789abc.json"'],
      ['attachment; filename="' + 'x'.repeat(2048) + '"'],
      ['attachment; filename=".json"'],
      [undefined]
    ];
    for (const [header, expected = 'sub.example'] of cases) {
      let requests = 0;
      const ctx = setup(async () => ++requests === 1 ?
        { statusCode: 302, location: 'https://cdn.example/file?key=redirectKey',
          contentDisposition: 'attachment; filename=Redirect.json', body: Buffer.alloc(0) } :
        { statusCode: 200, location: '', contentDisposition: header, body: Buffer.from('{"ok":true}') });
      const result = await ctx.manager.addSubscription('', 'https://sub.example/private?key=secret', true);
      assert.equal(result.meta.name, expected);
      assert.equal(requests, 2);
    }
  }

  // A corrupt body can be replaced in place, but a failed replacement must not advance the index.
  for (const source of ['file', 'subscription']) {
    for (const fault of ['integrity', 'too_large', 'keystore_error']) {
      let body = '{"ok":true}';
      const ctx = setup(() => ({ statusCode: 200, location: '', body: Buffer.from(body) }));
      const local = source === 'file';
      const { meta } = local ? await ctx.manager.importFile('Original', body, true) :
        await ctx.manager.addSubscription('Original', 'https://sub.example/profile', true);
      const id = meta.id;
      const path = `profiles/${id}/r1.body`;
      const repair = () => local ? ctx.manager.replaceLocalProfile(id, body) : ctx.manager.refreshSubscription(id);
      if (fault === 'keystore_error') {
        ctx.store.readBody = async () => { throw new StoreError(fault, 'transient'); };
        body = '{"ok":true,"rev":2}';
        await expectActionError(repair(), 'store_error');
        assert.equal(await ctx.reader.readBody(id + ':r1'), '{"ok":true}');
        assert.equal((await ctx.store.list())[0].current.rev, 1);
        continue;
      }
      if (fault === 'too_large') ctx.files.data.set(path, new Uint8Array(storeMod.MAX_BODY_BYTES * 2));
      else ctx.files.data.get(path)[0] ^= 1;
      await assert.rejects(ctx.reader.readBody(id + ':r1'), { code: fault });
      body = '{"ok":false}';
      await expectActionError(repair(), 'invalid_profile');
      assert.equal((await ctx.store.list())[0].current.rev, 1);
      assert.ok(ctx.files.data.has(path));
      body = '{"ok":true,"rev":2}';
      const repaired = await repair();
      assert.equal(repaired.changed, true);
      assert.equal(repaired.meta.id, id);
      assert.equal(repaired.meta.name, 'Original');
      assert.equal(await ctx.store.selected(), id);
      assert.equal(await ctx.reader.readBody(id + ':r2'), body);
      assert.equal((await repair()).changed, false);
    }
  }

  // 9. subscription-userinfo parsing, suggestProfileName, renameProfile, replaceLocalProfile & refresh failure record
  {
    assert.equal(storeMod.parseSubscriptionUserInfo(undefined), null);
    assert.equal(storeMod.parseSubscriptionUserInfo(''), null);
    assert.equal(storeMod.parseSubscriptionUserInfo('x'.repeat(storeMod.MAX_USERINFO_HEADER_LENGTH + 1)), null);
    assert.equal(storeMod.parseSubscriptionUserInfo('upload=-1; total=100'), null);
    assert.equal(storeMod.parseSubscriptionUserInfo('upload=abc; total=100'), null);
    const parsedQuota = storeMod.parseSubscriptionUserInfo('Upload=1024; DOWNLOAD=2048; total=0; expire=0');
    assert.deepEqual({ ...parsedQuota }, { upload: 1024, download: 2048, total: 0, expire: 0 });

    assert.equal(storeMod.suggestProfileName('\u202aA\r\nB\u202c', ''), 'AB');
    assert.equal(storeMod.suggestProfileName('', '/tmp/\u202aA\r\nB\u202c.json'), 'AB');
    assert.equal(storeMod.suggestProfileName('', 'https://Sub.Example.COM:8443/feed'), 'sub.example.com');
    assert.equal(storeMod.suggestProfileName('', '/tmp/my\u202e-cfg.json'), 'my-cfg');
    assert.equal(storeMod.suggestProfileName('  Custom\u200eName  ', 'https://a.example.com/1'), 'CustomName');

    let nextResp = {
      statusCode: 200,
      location: '',
      body: Uint8Array.from(Buffer.from(JSON.stringify({ ok: true, rev: 1 }), 'utf8')),
      userInfoHeader: 'upload=100; download=200; total=1000; expire=1893456000'
    };
    let shouldFailDownload = false;
    const ctx = setup(async () => {
      if (shouldFailDownload) {
        throw new ProfileActionError('network_error', 'timeout');
      }
      return nextResp;
    });

    const sub = await ctx.manager.addSubscription('SubQuota', 'https://sub.example.com/q', true);
    assert.equal(sub.meta.quota.total, 1000);
    assert.equal(sub.meta.quota.expire, 1893456000);

    shouldFailDownload = true;
    await expectActionError(ctx.manager.refreshSubscription(sub.meta.id), 'network_error');
    const afterFail = (await ctx.manager.list()).find(p => p.id === sub.meta.id);
    assert.equal(afterFail.status, 'ok');
    assert.equal(afterFail.lastRefreshErrorCode, 'network_error');
    assert.ok(afterFail.lastRefreshFailedAt > 0);

    shouldFailDownload = false;
    await ctx.manager.refreshSubscription(sub.meta.id);
    const afterRecover = (await ctx.manager.list()).find(p => p.id === sub.meta.id);
    assert.equal(afterRecover.lastRefreshErrorCode, '');
    assert.equal(afterRecover.lastRefreshFailedAt, 0);

    const local = await ctx.manager.importFile('LocalOne', JSON.stringify({ ok: true, v: 1 }), false);
    const renamed = await ctx.manager.renameProfile(local.meta.id, 'LocalRenamed');
    assert.equal(renamed.name, 'LocalRenamed');
    await expectActionError(ctx.manager.replaceLocalProfile(sub.meta.id, JSON.stringify({ ok: true })), 'invalid_argument');

    ctx.setActive(true);
    ctx.setRunningId(local.meta.id);
    const unchangedLocal = await ctx.manager.replaceLocalProfile(local.meta.id, JSON.stringify({ ok: true, v: 1 }));
    assert.equal(unchangedLocal.changed, false);
    assert.equal(unchangedLocal.meta.current.rev, 1);
    const replaced = await ctx.manager.replaceLocalProfile(local.meta.id, JSON.stringify({ ok: true, v: 2 }));
    assert.equal(replaced.changed, true);
    assert.equal(replaced.meta.current.rev, 2);
    ctx.setRunningId('');
    ctx.setActive(false);
  }

  // 10. R27: create+select and editProfile commit atomically
  {
    const ctx = setup(async () => ({
      statusCode: 200,
      location: '',
      body: Uint8Array.from(Buffer.from(JSON.stringify({ ok: true, v: 1 }), 'utf8'))
    }));
    const origWriteAtomic = ctx.files.writeAtomic.bind(ctx.files);
    let indexWrites = 0;
    ctx.files.writeAtomic = async (path, data) => {
      if (path === 'index.json') {
        indexWrites += 1;
      }
      return origWriteAtomic(path, data);
    };

    const imported = await ctx.manager.importFile('SingleCommit', JSON.stringify({ ok: true, v: 1 }), true);
    assert.equal(indexWrites, 1);
    assert.equal(await ctx.manager.selectedId(), imported.meta.id);

    const sub = await ctx.manager.addSubscription('SubAtomic', 'https://atomic.example/1', true);
    assert.equal(indexWrites, 2);
    assert.equal(await ctx.manager.selectedId(), sub.meta.id);

    // Invalid URL leaves name unchanged; invalid name leaves URL unchanged
    await expectActionError(
      ctx.manager.editProfile(sub.meta.id, { name: 'ShouldNotRename', subscriptionUrl: 'http://bad.example/2' }),
      'invalid_url'
    );
    await expectActionError(
      ctx.manager.editProfile(sub.meta.id, { name: '   ', subscriptionUrl: 'https://atomic.example/2' }),
      'invalid_argument'
    );
    const untouched = (await ctx.manager.list()).find(p => p.id === sub.meta.id);
    assert.equal(untouched.name, 'SubAtomic');
    assert.equal(await ctx.store.readSubscriptionUrl(sub.meta.id), 'https://atomic.example/1');

    // index.json write failure leaves both name and URL unchanged
    ctx.files.failWrites = /^index\.json$/;
    await expectActionError(
      ctx.manager.editProfile(sub.meta.id, { name: 'FailCommit', subscriptionUrl: 'https://atomic.example/2' }),
      'store_error'
    );
    ctx.files.failWrites = null;
    const afterFail = (await ctx.manager.list()).find(p => p.id === sub.meta.id);
    assert.equal(afterFail.name, 'SubAtomic');
    assert.equal(await ctx.store.readSubscriptionUrl(sub.meta.id), 'https://atomic.example/1');

    // Successful editProfile commits both in one index.json write
    indexWrites = 0;
    const edited = await ctx.manager.editProfile(sub.meta.id, {
      name: 'SubAtomicRenamed',
      subscriptionUrl: 'https://atomic.example/2'
    });
    assert.equal(indexWrites, 1);
    assert.equal(edited.name, 'SubAtomicRenamed');
    assert.equal(edited.host, 'atomic.example');
    assert.equal(await ctx.store.readSubscriptionUrl(sub.meta.id), 'https://atomic.example/2');
  }

  // 11. R07: SubscriptionDownloader.setBeforeHop aborts redirect before issuing 2nd HTTP request
  {
    let hopCount = 0;
    let blocked = false;
    const dl = new SubscriptionDownloader({
      async get(url) {
        hopCount += 1;
        if (hopCount === 1) {
          blocked = true;
          return {
            statusCode: 302,
            location: 'https://hop2.example.com/sub',
            body: new Uint8Array(0)
          };
        }
        throw new Error(`unexpected 2nd HTTP request to ${url}`);
      }
    });
    dl.setBeforeHop(() => {
      if (blocked) {
        throw new ProfileActionError('vpn_active_disconnect_required', 'aborted_mid_redirect');
      }
    });

    await expectActionError(dl.downloadWithMeta('https://hop1.example.com/sub', { maxBytes: 1024 * 1024 }), 'vpn_active_disconnect_required'); // rejects: downloader skips beforeHop guard on redirect
    assert.equal(hopCount, 1);
  }

  // A validator exception is neither a negative verdict nor safe diagnostic text.
  for (const subscription of [true, false]) {
    for (const changed of [true, false]) {
      let input = 'original';
      let unavailable = false;
      let checks = 0;
      const ctx = setup(async () => ({ statusCode: 200, location: '', body: textCodec.encode(input) }),
        undefined, async () => {
          checks++;
          if (unavailable) throw Object.assign(new Error('private-marker'), { code: 'work_unavailable' });
          return { ok: true, code: '', notes: [], nodeCount: checks };
        });
      const { manager, reader } = ctx;
      const { meta } = subscription ? await manager.addSubscription('sub', 'https://example.test/feed', true)
        : await manager.importFile('local', input, true);
      if (changed) input = 'updated';
      const update = () => subscription ? manager.refreshSubscription(meta.id) : manager.replaceLocalProfile(meta.id, input);
      unavailable = true;
      const error = await expectActionError(update(), 'store_error', 'private-marker');
      assert.equal(error.detailCode, 'store_error');
      const [after] = await manager.list();
      assert.equal(after.lastRefreshErrorCode, subscription ? 'store_error' : '');
      assert.equal(after.nodeCount, 1);
      assert.equal(after.current.rev, 1);
      assert.equal(await manager.selectedId(), meta.id);
      assert.equal(await reader.readBody(meta.id + ':r1'), 'original');
      assert.ok(!ctx.files.everything().includes('private-marker'));
      unavailable = false;
      const retry = await update();
      assert.equal(retry.changed, changed);
      assert.equal(retry.meta.current.rev, changed ? 2 : 1);
      assert.equal(retry.meta.nodeCount, 3);
      assert.equal(retry.meta.lastRefreshErrorCode, '');
    }
  }

  // A storage exception message is never a trusted diagnostic, even if it looks like one.
  {
    const { store, manager } = setup();
    store.create = async () => { throw new StoreError('invalid_profile', 'private-marker'); };
    const error = await expectActionError(manager.importFile('file', '{}', false), 'invalid_profile', 'private-marker');
    assert.equal(error.detailCode, 'invalid_profile');
  }

  // A rejected or unavailable native check cannot publish candidate metadata.
  for (const changed of [false, true]) {
    let input = 'original';
    let failure = '';
    const validations = [];
    const { manager, reader, files } = setup(async () => ({
      statusCode: 200, location: '', body: textCodec.encode(input)
    }), undefined, async body => {
      validations.push(body);
      if (failure === 'validation_unavailable' || failure === 'core_load_failed') throw new ProfileActionError('store_error', failure);
      return { ok: failure === '', code: failure, notes: ['note:one'], nodeCount: validations.length,
        appScope: 'only', appCount: validations.length };
    });
    const { meta } = await manager.addSubscription('sub', 'https://example.test/feed', true);
    const paths = files.paths();
    if (changed) input = 'replacement';
    for (failure of ['invalid_config', 'validation_unavailable', 'core_load_failed']) {
      const action = failure === 'invalid_config' ? 'invalid_profile' : 'store_error';
      const error = await expectActionError(manager.refreshSubscription(meta.id), action);
      assert.equal(error.detailCode, failure);
      const [after] = await manager.list();
      assert.equal(after.lastRefreshErrorCode, failure);
      assert.equal(after.nodeCount, 1);
      assert.equal(after.appCount, 1);
      assert.equal(after.current.rev, 1);
      assert.equal(await reader.readBody(meta.id + ':r1'), 'original');
      assert.deepEqual(files.paths(), paths);
    }
    failure = '';
    const retry = await manager.refreshSubscription(meta.id);
    assert.deepEqual(validations, ['original', input, input, input, input]);
    assert.equal(retry.meta.current.rev, changed ? 2 : 1);
    assert.equal(retry.meta.lastRefreshErrorCode, '');
    assert.equal(retry.meta.nodeCount, 5);
    assert.equal(retry.meta.appCount, 5);
    assert.equal(retry.meta.skippedNotesCount, 1);
    assert.deepEqual(retry.notes, ['note:one']);
  }

  // Race at the manager boundary. The UI normally serializes local imports.
  for (const unchanged of [true, false]) {
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    let pause = false;
    const { manager, reader, store } = setup(undefined, undefined, async body => {
      if (pause && unchanged && body === 'first') {
        entered.resolve();
        await resume.promise;
      }
      return { ok: true, code: '', notes: [], nodeCount: body === 'second' ? 2 : 1 };
    });
    const { meta } = await manager.importFile('file', 'first', true);
    pause = true;
    if (!unchanged) {
      // Changed bodies are validated under the write lock. Pause before acquiring it.
      const read = store.readBody.bind(store);
      store.readBody = async ref => {
        store.readBody = read;
        const body = await read(ref);
        entered.resolve();
        await resume.promise;
        return body;
      };
    }
    const pending = manager.replaceLocalProfile(meta.id, unchanged ? 'first' : 'late');
    await entered.promise;
    await manager.replaceLocalProfile(meta.id, 'second');
    resume.resolve();
    const error = await pending.then(() => undefined, e => e);
    const [current] = await manager.list();
    assert.equal(current.nodeCount, 2); // rejects: old summary overwrites revision
    assert.equal(current.current.rev, 2);
    assert.equal(await reader.readBody(meta.id + ':r2'), 'second');
    assert.ok(error instanceof ProfileActionError);
    assert.equal(error.detailCode, 'stale_refresh');
  }

  // Deletion supersedes both outcomes of an old request. A rename preserves its target.
  for (const action of ['delete', 'rename']) {
    for (const failed of [false, true]) {
      const entered = Promise.withResolvers();
      const resume = Promise.withResolvers();
      let first = true;
      const { manager, files } = setup(async () => {
        if (first) {
          first = false;
          return { statusCode: 200, location: '', body: textCodec.encode('{"ok":true}') };
        }
        entered.resolve();
        await resume.promise;
        if (failed) throw new Error('private-marker');
        return { statusCode: 200, location: '', body: textCodec.encode('{"ok":true,"updated":true}') };
      });
      const { meta } = await manager.addSubscription('sub', 'https://example.test/feed', true);
      const pending = manager.refreshSubscription(meta.id);
      await entered.promise;
      if (action === 'delete') await manager.deleteProfile(meta.id);
      else await manager.renameProfile(meta.id, 'renamed');
      const before = new Map(files.data);
      resume.resolve();
      if (action === 'delete') {
        const error = await expectActionError(pending, 'store_error');
        assert.equal(error.detailCode, 'stale_refresh');
        assert.deepEqual(files.data, before);
        assert.deepEqual(await manager.list(), []);
      } else {
        if (failed) await expectActionError(pending, 'network_error', 'private-marker');
        else await pending;
        const [after] = await manager.list();
        assert.equal(after.name, 'renamed');
        assert.equal(after.current.rev, failed ? 1 : 2);
        assert.equal(after.lastRefreshErrorCode, failed ? 'network_error' : '');
      }
    }
  }

  // A parseable body under a foreign identity must not be adopted or silently converted.
  for (const field of ['family', 'dialect']) {
    const { manager, store, reader, files, calls } = setup();
    const local = await manager.importFile('same.json', '{"ok":true}', true);
    const sub = await store.create(Object.assign(new storeMod.NewProfile(), {
      name: 'foreign', source: 'subscription', subscriptionUrl: 'https://example.test/feed',
      family: 'sing-box', dialect: 'sing-box-json', body: '{"ok":true}', [field]: 'foreign'
    }), async () => ({ ok: true, code: '' }));
    const index = JSON.parse(textCodec.decode(files.data.get('index.json')));
    index.profiles[0][field] = 'foreign';
    files.data.set('index.json', textCodec.encode(JSON.stringify(index)));
    const before = new Map(files.data);
    const id = local.meta.id;
    assert.equal(await manager.selectedId(), '');
    assert.equal(await store.selected(), id); // No migration or destructive deselection.
    for (const act of [() => manager.select(sub.id), () => manager.refreshSubscription(sub.id),
      () => manager.replaceLocalProfile(id, '{"ok":true,"new":1}')]) {
      const error = await expectActionError(act(), 'invalid_profile');
      assert.equal(error.detailCode, 'unsupported:profile_format');
    }
    const format = { family: 'sing-box', dialect: 'sing-box-json' };
    await assert.rejects(reader.readBody(id + ':r1', format), { code: 'incompatible_profile' });
    assert.equal(calls.length, 0);
    assert.deepEqual(files.data, before);
    const next = await manager.importFile('valid', '{"ok":true}', true);
    assert.equal(await manager.selectedId(), next.meta.id);
    assert.equal((await manager.list()).length, 3);
  }

  console.log('PASS: profile manager, subscription downloader and revision fault tests');
}

process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch(require('../mutation_failure.cjs'));
