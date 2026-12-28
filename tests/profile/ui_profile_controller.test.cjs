// Host Node tests for UiProfileController (error isolation, VPN-active confirmation, busy guard).
const LegacyBox = require('./legacy-box.cjs');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const lookup = require('../strings.cjs')();
const storeMod = require(process.argv[2]);
const { ProfileSheet } = require(path.resolve(path.dirname(process.argv[2]),
  '../../apps/harmony/entry/src/main/ets/control/ProfileSheet.js'));
const {
  ProfileActionError, ProfileManager, ProfileStore, StoreError, SubscriptionDownloader, UiProfileController
} = storeMod;

class MemoryFiles {
  constructor() { this.data = new Map(); }
  async read(path, maxBytes) {
    const value = this.data.get(path);
    if (value !== undefined && value.length > maxBytes) throw new StoreError('too_large', 'cap');
    return value === undefined ? undefined : Uint8Array.from(value);
  }
  async writeAtomic(path, data) { this.data.set(path, Uint8Array.from(data)); }
  async remove(path) { this.data.delete(path); }
  async removeTree(prefix) {
    const p = prefix.endsWith('/') ? prefix : prefix + '/';
    for (const key of [...this.data.keys()]) if (key === prefix || key.startsWith(p)) this.data.delete(key);
  }
  async list(directory) {
    const names = new Set();
    const p = directory.endsWith('/') ? directory : directory + '/';
    for (const key of this.data.keys()) {
      if (key.startsWith(p)) names.add(key.slice(p.length).split('/')[0]);
    }
    return [...names].sort();
  }
}

const aead = {
  random: (length) => new Uint8Array(crypto.randomBytes(length)),
  async seal(key, nonce, aad, plaintext) {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aad);
    return new Uint8Array(Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]));
  },
  async open(key, nonce, aad, sealed) {
    if (sealed.length < 16) throw new StoreError('integrity', 'short');
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAAD(aad);
      decipher.setAuthTag(sealed.subarray(sealed.length - 16));
      return new Uint8Array(Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]));
    } catch (_error) {
      throw new StoreError('integrity', 'tag mismatch');
    }
  }
};

class FakeKeys {
  constructor() { this.key = crypto.randomBytes(32); this.id = 'k1'; }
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

const textCodec = {
  encode: (s) => new Uint8Array(Buffer.from(s, 'utf8')),
  decode: (b) => Buffer.from(b).toString('utf8')
};

function setup(options = {}) {
  const files = new MemoryFiles();
  const keys = new FakeKeys();
  const box = new LegacyBox(keys, aead, textCodec);
  let clockNow = 1000;
  const store = options.store ?? new ProfileStore(files, box, textCodec, () => ++clockNow, aead.random);
  let vpnActive = false;
  let runningProfileId = '';
  let disconnectOk = true;
  let disconnectCount = 0;
  let deleteCalls = [];
  let needsUrlFixIds = [];
  let deletedIds = [];
  let pickedFile = undefined;
  let selectedMetaHistory = [];
  const appliedRefs = [];
  const toasts = [];
  const shows = [];

  const manager = new ProfileManager({
    store,
    coreIds: ['sing-box'],
    family: 'sing-box',
    dialect: 'sing-box-json',
    maxConfigBytes: 1024 * 1024,
    check: async (body) => {
      if (body === '{"outbounds":') return { ok: false, code: 'invalid:json', notes: [] };
      if (body.includes('check-unavailable')) throw new ProfileActionError('store_error', 'validation_unavailable');
      if (body.includes('bad')) return { ok: false, code: 'invalid_config', notes: [] };
      return { ok: true, code: '', notes: ['trimmed'], nodeCount: 2, appScope: 'all', appCount: 0 };
    },
    downloader: new SubscriptionDownloader({
      get: options.fetch ?? (async () => ({
        statusCode: 200,
        location: '',
        body: Uint8Array.from(Buffer.from('{"outbounds":[{"type":"direct","tag":"d"}]}', 'utf8'))
      }))
    }),
    isVpnActive: () => vpnActive,
    getRunningProfileId: () => runningProfileId
  });

  const controller = new UiProfileController({
    manager,
    translate: (key, args = []) => lookup(key).replace(/\{(\d+)\}/g, (_, i) => args[i]),
    describeError: (code) => `err:${code}`,
    isVpnActive: () => vpnActive,
    getRunningProfileId: () => runningProfileId,
    disconnectVpn: async () => {
      disconnectCount += 1;
      if (disconnectOk) vpnActive = false;
      return disconnectOk;
    },
    confirmDelete: (name, active, onConfirm) => {
      deleteCalls.push({ name, active, onConfirm });
    },
    pickJsonFile: options.pickJsonFile ?? (async () => pickedFile),
    onNeedsUrlFix: (id) => { needsUrlFixIds.push(id); },
    onStateChange: options.onStateChange ?? (() => {}),
    onSelectedLoaded: options.onSelectedLoaded ?? (async (meta) => { selectedMetaHistory.push(meta ? meta.id : ''); }),
    captureSession: options.captureSession ?? (() => () => vpnActive),
    applyProfileRevision: async ref => {
      appliedRefs.push(ref);
      return options.applyProfileRevision ? options.applyProfileRevision(ref) : 'applied';
    },
    onProfileDeleted: (id) => { deletedIds.push(id); },
    onShow: (kind, text) => { shows.push(`${kind}:${text}`); },
    onToast: (msg) => { toasts.push(msg); }
  });

  return {
    controller,
    files, box,
    manager,
    store,
    keys,
    setVpnActive: (v) => { vpnActive = v; },
    setRunningProfileId: (id) => { runningProfileId = id; },
    setDisconnectOk: (v) => { disconnectOk = v; },
    getDisconnectCount: () => disconnectCount,
    setPickedFile: (f) => { pickedFile = f; },
    deleteCalls,
    needsUrlFixIds,
    deletedIds,
    selectedMetaHistory,
    appliedRefs,
    toasts,
    shows
  };
}

async function waitIdle(controller) {
  for (let i = 0; i < 40; i++) {
    if (!controller.snapshot().profileBusy) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('controller stayed busy');
}

async function main() {
  const unexpectedErrors = [];
  const record = errors => message => { errors.push(message); return true; };
  const unexpectedError = record(unexpectedErrors);

  const { SheetRequests } = require(path.resolve(path.dirname(process.argv[2]),
    '../../apps/harmony/entry/src/main/ets/control/SheetRequests.js'));
  const requests = new SheetRequests();
  assert.equal(requests.openNow('first', false, false), true);
  assert.equal(requests.openNow('duplicate', true, true), false);
  assert.equal(requests.take(), undefined);
  assert.equal(requests.openNow('first', true, false), false);
  assert.equal(requests.openNow('second', true, false), false);
  assert.equal(requests.take(), 'second');
  assert.equal(requests.take(), undefined);

  const idle = new ProfileSheet();
  assert.equal(idle.open('add').canReopen(true, false), false);
  assert.equal(idle.open('edit', 'first').canReopen(true, true), false);
  assert.equal(idle.open('more', 'first').canReopen(false, false), false);
  assert.equal(idle.open('switch').canReopen(false, false), true);
  assert.equal(idle.open('edit', 'first').canReopen(false, true), true);
  // Changing the content of one sheet must not dismiss it or change its target.
  assert.equal(idle.presented(), false);
  for (const kind of ['edit', 'info']) {
    const more = idle.open('more', 'first');
    assert.equal(more.visible('more'), true);
    assert.equal(more.presented(), true);
    assert.equal(more.followUp(kind, false).presented(), false);
    const shown = more.followUp(kind, true);
    assert.equal(shown.presented(), true);
    assert.equal(shown.visible('more'), false);
    assert.equal(shown.visible(kind), true);
    assert.equal(shown.profileId, 'first');
    assert.equal(shown.followUp(kind === 'info' ? 'edit' : 'info', true), shown);
    assert.equal(shown.dismissed(), shown);
  }
  // Dismissing via the mask or an action hides the binding before a catalog refresh.
  for (const kind of ['add', 'switch', 'more', 'edit', 'info']) {
    const id = kind === 'add' || kind === 'switch' ? '' : 'first';
    const sheet = idle.open(kind, id);
    assert.equal(sheet.visible(kind), true);
    const outgoing = sheet.close();
    assert.equal(outgoing.presented(), false);
    assert.equal(outgoing.visible(kind), false);
    assert.equal(outgoing.kind, kind);
    assert.equal(outgoing.profileId, id);
    assert.equal(outgoing.close(), outgoing);
    assert.equal(outgoing.followUp('edit', true), outgoing);
    assert.equal(outgoing.open('more', 'second'), outgoing);
    const cleared = outgoing.dismissed();
    assert.equal(cleared.kind, 'none');
    assert.equal(cleared.profileId, '');
    const reopened = cleared.open('more', 'second');
    assert.equal(reopened.dismissed(), reopened);
    assert.equal(reopened.profileId, 'second');
  }
  assert.equal(idle.open('edit', 'repair').visible('edit'), true);
  assert.equal(idle.open('more', '').kind, 'none');
  // Only stored revisions and the exact revision still used by the VPN survive a refresh.
  {
    const { store, controller } = setup();
    const validate = async () => ({ ok: true, code: '', notes: [] });
    const create = name => store.create({
      source: 'file', name, family: 'sing-box', dialect: 'sing-box-json', subscriptionUrl: '', body: '{}'
    }, validate, true);
    const other = await create('Other');
    const current = await create('Current');
    const ref = rev => storeMod.formatProfileRef(current.id, rev);
    const otherRef = storeMod.formatProfileRef(other.id, other.current.rev);
    const cache = new Map([[otherRef, 'other'], [ref(1), 'running']]);
    const refresh = async running => {
      await controller.refresh();
      assert.equal(controller.snapshot().profileErrorText, '');
      controller.pruneRevisionCache(cache, running);
    };
    for (let i = 2; i <= 12; ++i) {
      const next = await store.update(current.id, JSON.stringify({ revision: i }), validate);
      cache.set(ref(next.current.rev), i);
      await refresh(ref(1));
      assert.deepEqual(new Set(cache.keys()), new Set([otherRef, ref(1), ref(i)]));
    }
    await refresh('');
    assert.deepEqual([...cache.values()], ['other', 12]);
    await store.remove(current.id, ['sing-box']);
    await refresh('');
    assert.deepEqual([...cache.keys()], [otherRef]);
    await store.remove(other.id, ['sing-box']);
    await refresh('');
    assert.equal(cache.size, 0);
  }

  // Only hand a validated URL off to the downloader. The active form owns all failures.
  {
    let requests = 0;
    const h = setup({ fetch: async () => { requests++; throw new ProfileActionError('network_error'); } });
    const errors = [];
    const submit = url => h.controller.submitAddSubscription('', url, () => assert.fail('unexpected close'),
      record(errors));
    for (const value of ['   ', '哈哈哈', 'http://insecure.example']) {
      submit(value);
      assert.equal(h.controller.snapshot().profileBusy, false);
      h.controller.updateAddDraft();
      await h.controller.refresh();
      assert.deepEqual(errors.splice(0), [value.trim() ? 'err:invalid_url' : '请输入 https:// 订阅链接']);
    }
    assert.equal(requests, 0);
    submit('https://feed.example/file');
    submit('https://other.example/file');
    await waitIdle(h.controller);
    assert.equal(requests, 1);
    assert.deepEqual(errors, ['err:network_error']);
    assert.deepEqual(h.toasts, []);
    assert.equal(h.controller.snapshot().profileErrorText, '');
  }

  // close() hides a form before onDisappear clears its draft. Late failures still need a result.
  for (const kind of ['add', 'edit']) {
    const h = setup({ fetch: async () => { throw new ProfileActionError('network_error'); } });
    h.setPickedFile({ name: 'first.json', content: '{}' });
    await h.controller.importLocal();
    const id = h.controller.snapshot().selectedProfileId;
    let sheet = idle.open(kind, kind === 'edit' ? id : '');
    const showInline = () => sheet.visible(kind);
    const close = () => assert.fail('failed write closed the sheet');
    if (kind === 'add') {
      h.controller.submitAddSubscription('Second', 'https://feed.example/file', close, showInline);
    } else {
      h.store.edit = async () => { throw Error('private storage detail'); };
      h.controller.runSaveEdit(id, 'Changed', '', close, showInline);
    }
    sheet = sheet.close();
    await waitIdle(h.controller);
    assert.deepEqual(h.toasts, [kind === 'add' ? '添加订阅失败' : '保存配置失败']);
    assert.equal(h.controller.snapshot().profiles.length, 1);
  }

  // A submitted write may finish after dismissal or a new draft. Only its own sheet can close.
  for (const fails of [false, true]) {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const h = setup({ fetch: async () => {
      await pending;
      if (fails) throw Error('unavailable');
      return { statusCode: 200, location: '', body: Buffer.from('{}') };
    } });
    let closed = false;
    const errors = [];
    h.controller.submitAddSubscription('First', 'https://feed.example/file',
      () => { closed = true; }, record(errors));
    h.controller.updateAddDraft();
    finish();
    await waitIdle(h.controller);
    assert.equal(closed, false, 'late add must not close the replacement draft');
    assert.deepEqual(errors, [], 'late add must not set a replacement form error');
    assert.equal(h.controller.snapshot().profiles.length, fails ? 0 : 1);
    assert.equal(h.toasts.length, 1);
    if (fails) assert.equal(h.toasts[0], '添加订阅失败');
  }
  for (const fails of [false, true]) {
    const h = setup();
    h.setPickedFile({ name: 'first.json', content: '{}' });
    await h.controller.importLocal();
    const id = h.controller.snapshot().selectedProfileId;
    const edit = h.store.edit.bind(h.store);
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    h.store.edit = async (...args) => {
      await pending;
      if (fails) throw new StoreError('store_error', 'write failed');
      return edit(...args);
    };
    let closed = false;
    const errors = [];
    h.controller.runSaveEdit(id, 'Edited', '', () => { closed = true; }, record(errors));
    h.controller.updateEditDraft();
    finish();
    await waitIdle(h.controller);
    assert.deepEqual(errors, [], 'late edit must not set a replacement form error');
    assert.equal(closed, false, 'late edit must not close the replacement draft');
    assert.equal(h.toasts.length, 1);
    if (fails) assert.equal(h.toasts.at(-1), '保存配置失败');
    else assert.equal(h.controller.snapshot().selectedMeta.name, 'Edited');
  }

  // A server name is a one-time suggestion. Never derive it from URL paths or rename on refresh.
  {
    let requests = 0;
    let disposition = "attachment; filename=backup.json; FILENAME*=UTF-8'zh'%E6%97%A5%E5%B8%B8+HK.json";
    const h = setup({ fetch: async () => {
      requests++;
      return { statusCode: 200, location: '', body: Buffer.from('{}'), contentDisposition: disposition };
    } });
    h.controller.submitAddSubscription(' ', 'https://sub.example/private?key=secret', () => {}, unexpectedError);
    await waitIdle(h.controller);
    assert.equal(requests, 1);
    const saved = h.controller.snapshot().profiles[0];
    assert.equal(saved.name, '日常+HK');
    assert.equal(saved.host, 'sub.example');
    assert.equal(h.controller.subscriptionUrl(saved.id), 'https://sub.example/private?key=secret');
    disposition = 'attachment; filename="New Name.json"';
    h.controller.refreshAll();
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().profiles[0].name, saved.name);
    h.controller.submitAddSubscription(' Manual ', 'https://another.example/url', () => {}, unexpectedError);
    await waitIdle(h.controller);
    assert.ok(h.controller.snapshot().profiles.some(p => p.name === 'Manual'));
    assert.equal(requests, 3);
    assert.doesNotMatch(JSON.stringify([h.shows, h.toasts, h.controller.snapshot()]), /private|secret|attachment;/);
  }

  // 2. Import local JSON, then addSubscription while VPN active succeeds directly without disconnecting or hijacking selectedProfileId
  {
    const h = setup();
    h.setPickedFile({ name: 'local.json', content: '{"outbounds":[{"type":"direct","tag":"d"}]}' });
    h.controller.runImportLocal();
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().profiles.length, 1);
    const localId = h.controller.snapshot().selectedProfileId;

    h.setVpnActive(true);
    h.setRunningProfileId(localId);
    let closed = false;
    h.controller.submitAddSubscription('MySub', 'https://sub.example/path', () => { closed = true; }, unexpectedError);
    await waitIdle(h.controller);
    assert.equal(closed, true);
    assert.equal(h.getDisconnectCount(), 0);
    assert.equal(h.controller.snapshot().profiles.length, 2);
    assert.equal(h.controller.snapshot().selectedProfileId, localId);
    assert.ok(h.toasts.includes('订阅已添加'));
  }

  // 3. saveEdit validates empty name / unreadable URL in the current form
  {
    const h = setup();
    let closed = false;
    h.controller.submitAddSubscription('Sub1', 'https://sub.example/1', () => { closed = true; }, unexpectedError);
    await waitIdle(h.controller);
    const id = h.controller.snapshot().profiles[0].id;

    assert.equal(h.controller.subscriptionUrl(id), 'https://sub.example/1');
    await h.controller.saveEdit(id, 'Sub1', 'https://sub.example/1', () => {}, unexpectedError);
    assert.equal((await h.store.list())[0].urlRev, 1);
    const errors = [];
    h.toasts.length = 0;
    await h.controller.saveEdit(id, '   ', '', () => {}, record(errors));
    assert.deepEqual(errors.splice(0), ['配置名称不能为空']);
    assert.equal(h.controller.snapshot().profileErrorText, '');

    // Trigger url_unreadable via key loss + refreshSingle -> next refreshSingle routes to onNeedsUrlFix
    await h.files.writeAtomic(`profiles/${id}/u1.url`, await h.box.seal('url', id, 1, textCodec.encode('https://sub.example/1')));
    h.keys.key = null;
    h.controller.refreshSingle(id);
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().profiles[0].status, 'url_unreadable');
    h.controller.refreshSingle(id);
    assert.deepEqual(h.needsUrlFixIds, [id]);

    // url_unreadable requires a new URL in saveEdit
    await h.controller.saveEdit(id, 'Renamed', '', () => { closed = true; }, record(errors));
    assert.deepEqual(errors, ['原链接已不可读，请输入新的 https:// 订阅链接']);
    assert.deepEqual(h.toasts, []);

    // Provide new URL -> saveEdit succeeds and reports success
    await h.controller.saveEdit(id, 'Renamed', 'https://sub.example/2', () => { closed = true; }, unexpectedError);
    assert.equal(h.controller.snapshot().profiles[0].name, 'Renamed');
    assert.equal(h.controller.snapshot().profiles[0].status, 'ok');
    assert.equal(h.toasts.at(-1), '配置已更新');
  }

  // 4. askDelete confirms and deletes profile + fires onProfileDeleted
  {
    const h = setup();
    h.setPickedFile({ name: 'a.json', content: '{"outbounds":[{"type":"direct","tag":"d"}]}' });
    h.controller.runImportLocal();
    await waitIdle(h.controller);
    const id = h.controller.snapshot().profiles[0].id;
    h.controller.askDelete(id);
    assert.equal(h.deleteCalls.length, 1);
    h.deleteCalls[0].onConfirm();
    await waitIdle(h.controller);
    assert.deepEqual(h.deletedIds, [id]);
    assert.equal(h.controller.snapshot().profiles.length, 0);
  }

  // A slow initial read cannot publish over a newer user selection, even if the read fails.
  for (const phase of ['metadata', 'failed', 'body']) {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    let entered;
    const reading = new Promise(resolve => { entered = resolve; });
    const seen = [];
    const published = [];
    let delay = false;
    const h = setup({
      onStateChange: state => published.push(state.selectedProfileId),
      onSelectedLoaded: async (meta, current) => {
        if (delay && phase === 'body') {
          delay = false;
          entered();
          await pending;
          if (!current()) return;
        }
        seen.push(meta.id);
      }
    });
    for (const name of ['a', 'b']) {
      h.setPickedFile({ name, content: '{"outbounds":[{"type":"direct","tag":"d"}]}' });
      h.controller.runImportLocal();
      await waitIdle(h.controller);
    }
    const next = h.controller.snapshot().profiles.find(p => p.id !== h.controller.snapshot().selectedProfileId);
    const list = h.manager.list.bind(h.manager);
    h.manager.list = async () => {
      const items = await list();
      if (delay && phase !== 'body') {
        delay = false;
        entered();
        await pending;
        if (phase === 'failed') throw new StoreError('store_error', 'stale read');
      }
      return items;
    };
    seen.length = 0;
    published.length = 0;
    delay = true;
    const initial = h.controller.refresh();
    await reading;
    await h.controller.select(next.id);
    release();
    await initial;
    assert.deepEqual(seen, [next.id], phase);
    assert.deepEqual(published, [next.id], phase);
    assert.equal(h.controller.snapshot().selectedProfileId, next.id);
    assert.equal(h.controller.snapshot().profileErrorText, '');
  }

  // A committed selection must not reload the session through an old or superseded snapshot.
  for (const phase of ['selectedId', 'list', 'projection', 'superseded', 'supersededClear', 'revision', 'published']) {
    let fault = '';
    const h = setup({
      onStateChange: () => {
        if (fault !== 'published') return;
        fault = 'selectedId';
        queueMicrotask(() => h.controller.refresh());
      },
      onSelectedLoaded: async (meta) => {
        if (fault === 'projection') throw new StoreError('integrity', 'test read');
        if (fault === 'superseded' || (fault === 'supersededClear' && !meta)) {
          fault = '';
          await h.controller.refresh();
        }
      }
    });
    for (const name of ['a', 'b']) {
      h.setPickedFile({ name, content: '{}' });
      await h.controller.importLocal();
    }
    const [a, b] = h.controller.snapshot().profiles;
    h.setVpnActive(true);
    h.setRunningProfileId(a.id);
    const selectedId = h.manager.selectedId.bind(h.manager);
    const list = h.manager.list.bind(h.manager);
    h.manager.selectedId = async () => {
      if (fault === 'selectedId') throw new StoreError('corrupt_index', 'test read');
      return selectedId();
    };
    h.manager.list = async () => {
      if (fault === 'list' || fault === 'supersededClear') throw new StoreError('corrupt_index', 'test read');
      const result = await list();
      if (fault === 'revision') result.find(p => p.id === b.id).current.rev++;
      return result;
    };
    fault = phase;
    await h.controller.select(b.id);
    assert.equal(await selectedId(), b.id);
    assert.deepEqual(h.appliedRefs, [], phase);
    if (phase === 'supersededClear') {
      assert.equal(h.controller.snapshot().selectedProfileId, b.id);
      assert.equal(h.controller.snapshot().profileErrorText, '');
      assert.ok(!h.shows.includes('profile:profile.unreadable'));
    }
    const failed = ['selectedId', 'list', 'projection'].includes(phase);
    assert.equal(h.getDisconnectCount(), Number(failed), phase);
    if (failed) h.setVpnActive(true);
    fault = '';
    await h.controller.select(b.id);
    assert.deepEqual(h.appliedRefs, [b.id + ':r1']);
    assert.equal(h.controller.snapshot().profileErrorText, '');
  }

  // Selection failures have the same transient feedback from either entry.
  {
    const h = setup({ applyProfileRevision: async () => { throw new Error('handoff unavailable'); } });
    const a = await h.manager.importFile('A', '{}', true);
    const b = await h.manager.importFile('B', '{}', false);
    await h.controller.refresh();
    h.setVpnActive(true);
    h.setRunningProfileId(a.meta.id);
    const write = h.files.writeAtomic;
    h.files.writeAtomic = async () => { throw new Error('private storage detail'); };
    h.controller.runSelect(b.meta.id);
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().profileErrorText, '');
    assert.deepEqual(h.toasts.splice(0), [lookup('profile_selection_failed')]);
    assert.equal(h.controller.snapshot().selectedProfileId, a.meta.id);
    assert.equal(await h.store.selected(), a.meta.id);
    assert.deepEqual(h.appliedRefs, []);
    assert.equal(h.getDisconnectCount(), 0);

    h.files.writeAtomic = write;
    h.controller.runSelect(b.meta.id);
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().selectedProfileId, b.meta.id);
    assert.equal(h.controller.snapshot().profileErrorText, '');
    assert.deepEqual(h.toasts, [lookup('profile_apply_unconfirmed')]);
  }

  // The first list read after committing a selection is catalog work, even when the store fails.
  {
    const h = setup();
    for (const name of ['a', 'b']) {
      h.setPickedFile({ name, content: '{}' });
      await h.controller.importLocal();
    }
    const id = h.controller.snapshot().profiles[1].id;
    const list = h.store.list.bind(h.store);
    h.store.list = async () => {
      h.store.list = list;
      throw new StoreError('corrupt_index', 'test read');
    };
    h.controller.runSelect(id);
    await waitIdle(h.controller);
    assert.equal(await h.store.selected(), id);
    assert.deepEqual(h.toasts, [lookup('profile_list_failed')]);
    assert.equal(h.controller.snapshot().profiles.length, 2);
    assert.equal(h.controller.snapshot().hasSelectedProfile, false);
    assert.equal(h.controller.snapshot().selectedProfileId, '');
    assert.equal(h.controller.snapshot().profileErrorText, 'err:corrupt_index');
    await h.controller.refresh();
    assert.equal(h.controller.snapshot().selectedProfileId, id);
    assert.equal(h.controller.snapshot().profileErrorText, '');
  }

  // 5. An offline selection changes the catalog without starting a connection.
  {
    const h = setup();
    h.setPickedFile({ name: 'a.json', content: '{"outbounds":[{"type":"direct","tag":"d"}]}' });
    h.controller.runImportLocal();
    await waitIdle(h.controller);
    h.setPickedFile({ name: 'b.json', content: '{"outbounds":[{"type":"direct","tag":"d"}]}' });
    h.controller.runImportLocal();
    await waitIdle(h.controller);
    const firstId = h.controller.snapshot().profiles[0].id;
    const secondId = h.controller.snapshot().profiles[1].id;
    assert.equal(h.controller.snapshot().selectedProfileId, firstId);
    h.controller.runSelect(secondId);
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().selectedProfileId, secondId);
    assert.deepEqual(h.appliedRefs, []);
  }

  {
    let downloads = 0;
    const h = setup({ fetch: async () => { downloads++; throw new Error('Unexpected download'); } });
    // Empty and local-only refreshes emit a hint without starting work or changing the catalog.
    for (const local of [false, true]) {
      if (local) await h.manager.importFile('Local', '{}', false);
      await h.controller.refresh();
      const before = h.controller.snapshot();
      h.controller.refreshAll();
      assert.deepEqual(h.toasts.splice(0), [lookup('no_subscriptions_to_update')]);
      assert.deepEqual(h.controller.snapshot(), before);
      assert.equal(downloads, 0);
    }
  }

  // The interaction lock also covers selection. Only actual downloads drive refresh visuals.
  {
    let downloads = 0;
    const states = [];
    const h = setup({
      onStateChange: s => states.push([s.profileBusy, s.refreshingProfileId]),
      fetch: async () => {
        downloads++;
        return { statusCode: 200, location: '', body: Buffer.from('{"outbounds":[{"type":"direct","tag":"d"}]}') };
      }
    });
    for (const name of ['first', 'second']) {
      h.controller.submitAddSubscription(name, 'https://subscriptions.example/' + name, () => {}, unexpectedError);
      await waitIdle(h.controller);
    }
    const [first, second] = h.controller.snapshot().profiles;
    assert.equal(downloads, 2);
    states.length = 0;
    h.controller.runSelect(second.id);
    h.controller.refreshAll();
    h.controller.runSelect(first.id);
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().selectedProfileId, second.id);
    assert.equal(downloads, 2);
    assert.ok(states.some(([busy]) => busy));
    assert.ok(states.every(([, id]) => id === ''));
    states.length = 0;
    h.controller.refreshAll();
    h.controller.refreshAll();
    await waitIdle(h.controller);
    assert.equal(downloads, 4);
    assert.deepEqual(states.filter(([, id]) => id), [[true, first.id], [true, second.id]]);
    assert.deepEqual(states.at(-1), [false, '']);

    // A row refresh owns the same lock as the toolbar, without selecting the row.
    states.length = 0;
    h.controller.refreshSingle(first.id);
    h.controller.refreshSingle(first.id);
    h.controller.refreshAll();
    h.controller.runSelect(first.id);
    await waitIdle(h.controller);
    assert.equal(downloads, 5);
    assert.equal(h.controller.snapshot().selectedProfileId, second.id);
    assert.ok(states.some(([busy, id]) => busy && id === first.id));
    assert.ok(states.every(([, id]) => !id || id === first.id));
    assert.deepEqual(states.at(-1), [false, '']);
  }

  // 6. R27: saveEdit commits name and URL atomically; invalid URL does not partially rename
  {
    const h = setup();
    h.controller.submitAddSubscription('OrigName', 'https://orig.example/1', () => {}, unexpectedError);
    await waitIdle(h.controller);
    const id = h.controller.snapshot().profiles[0].id;

    let closed = false;
    const errors = [];
    h.toasts.length = 0;
    h.controller.runSaveEdit(id, 'PartialName', 'http://insecure.example/2', () => { closed = true; },
      record(errors));
    await waitIdle(h.controller);
    assert.deepEqual(errors, ['err:invalid_url']);
    assert.equal(closed, false);
    assert.deepEqual(h.toasts, []);
    await h.controller.refresh();
    const afterInvalid = h.controller.snapshot().profiles.find(p => p.id === id);
    assert.equal(afterInvalid.name, 'OrigName');
    assert.equal(afterInvalid.host, 'orig.example');

    const edit = h.store.edit;
    h.store.edit = async () => { throw new Error('private storage detail'); };
    h.controller.runSaveEdit(id, 'Uncommitted', '', () => { closed = true; }, record(errors));
    await waitIdle(h.controller);
    assert.equal(closed, false);
    assert.deepEqual(errors.splice(0), ['err:invalid_url', 'err:store_error']);
    assert.deepEqual(h.toasts, []);
    assert.equal(h.controller.snapshot().selectedMeta.name, 'OrigName');
    h.store.edit = edit;

    h.controller.runSaveEdit(id, 'AtomicName', 'https://next.example/2', () => { closed = true; },
      record(errors));
    await waitIdle(h.controller);
    assert.deepEqual(errors, []);
    assert.equal(closed, true);
    assert.equal(h.toasts.at(-1), '配置已更新');
    const afterValid = h.controller.snapshot().profiles.find(p => p.id === id);
    assert.equal(afterValid.name, 'AtomicName');
    assert.equal(afterValid.host, 'next.example');
  }

  // An invalid import leaves a readable catalog empty or unselected. Only a failed read makes it unavailable.
  for (const existing of [false, true]) {
    const h = setup();
    if (existing) await h.manager.importFile('Existing', '{}', false);
    await h.controller.refresh();
    h.setPickedFile({ name: 'invalid.json', content: '{"outbounds":' });
    h.controller.runImportLocal();
    await waitIdle(h.controller);
    const rejected = h.controller.snapshot();
    assert.equal(rejected.profiles.length, existing ? 1 : 0);
    assert.equal(rejected.selectedProfileId, '');
    assert.equal(rejected.profileErrorText, '');
    assert.deepEqual(h.toasts, ['err:invalid:json']);
    assert.equal(rejected.catalogReadFailed, false);

    const list = h.manager.list.bind(h.manager);
    h.manager.list = async () => { throw new StoreError('corrupt_index', 'test read'); };
    await h.controller.refresh();
    assert.equal(h.controller.snapshot().catalogReadFailed, true);
    assert.equal(h.controller.snapshot().profileErrorText, 'err:corrupt_index');
    assert.deepEqual(h.toasts.splice(1), existing ? [lookup('profile_list_failed')] : []);
    h.manager.list = list;
    h.controller.runReloadCatalog();
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().catalogReadFailed, false);
    assert.equal(h.controller.snapshot().profileErrorText, '');
    assert.deepEqual(h.toasts, ['err:invalid:json']);
  }

  // A rejected file must not displace an existing selection or leave feedback on any tab.
  {
    const h = setup();
    const { meta } = await h.manager.importFile('First', '{}', true);
    await h.controller.refresh();
    h.setPickedFile({ name: 'invalid.json', content: '{"bad":true}' });
    for (const run of [() => h.controller.runImportLocal(), () => h.controller.replaceLocal(meta.id)]) {
      run();
      await waitIdle(h.controller);
      assert.deepEqual(h.toasts.splice(0), ['导入失败，配置未通过内核校验']);
      assert.equal(h.controller.snapshot().profileErrorText, '');
      assert.equal(h.controller.snapshot().selectedProfileId, meta.id);
      assert.equal(h.controller.snapshot().selectedMeta.current.rev, meta.current.rev);
      assert.equal(h.controller.snapshot().profiles.length, 1);
    }
  }

  for (const stop of [true, false]) {
    const h = setup();
    const { meta } = await h.manager.importFile('First', '{}', true);
    await h.controller.refresh();
    h.setVpnActive(stop);
    h.setRunningProfileId(meta.id);
    h.setDisconnectOk(false);
    let attempts = 0;
    h.manager.deleteProfile = async () => { attempts++; throw new Error('private detail'); };
    h.controller.askDelete(meta.id);
    h.deleteCalls[0].onConfirm();
    await waitIdle(h.controller);
    assert.equal(attempts, stop ? 0 : 1);
    assert.deepEqual(h.toasts, [stop ? 'err:vpn_active_disconnect_required' : '删除配置失败，请重试']);
    assert.equal(h.controller.snapshot().profileErrorText, '');
    assert.equal(h.controller.snapshot().selectedProfileId, meta.id);
  }

  // R30: report each rejected file once, but never a cancelled picker.
  {
    let mode = 'too_large';
    const h = setup({
      pickJsonFile: async () => {
        if (mode === 'cancel') return undefined;
        if (mode === 'too_large') throw new ProfileActionError('too_large');
        if (mode === 'invalid_utf8') throw new ProfileActionError('invalid_utf8');
        throw new Error('picker io failure');
      }
    });
    await h.controller.importLocal();
    assert.equal(h.controller.snapshot().profileErrorText, '');
    assert.deepEqual(h.toasts, ['err:too_large']);
    mode = 'cancel';
    await h.controller.importLocal();
    assert.equal(h.controller.snapshot().profileErrorText, '');
    assert.deepEqual(h.toasts, ['err:too_large']);

    mode = 'invalid_utf8';
    await h.controller.importLocal();
    assert.equal(h.controller.snapshot().profileErrorText, '');
    assert.deepEqual(h.toasts, ['err:too_large', 'err:invalid_utf8']);

    mode = 'io';
    await h.controller.importLocal();
    assert.equal(h.toasts.at(-1), '导入配置失败，请重试');
    assert.equal(h.controller.snapshot().profileErrorText, '');

    // Also verify replaceLocal catches pickJsonFile errors
    const h2 = setup({
      pickJsonFile: async () => {
        throw new ProfileActionError('invalid_utf8');
      }
    });
    h2.controller.submitAddSubscription('Sub', 'https://sub.example/1', () => {}, unexpectedError);
    await waitIdle(h2.controller);
    const id = h2.controller.snapshot().profiles[0].id;
    h2.toasts.length = 0;
    h2.controller.replaceLocal(id);
    await waitIdle(h2.controller);
    assert.equal(h2.controller.snapshot().profileErrorText, '');
    assert.deepEqual(h2.toasts, ['err:invalid_utf8']);
  }

  // Each failed read with retained data reports once. A subsequent picker failure is independent.
  {
    const h = setup({ pickJsonFile: async () => { throw new ProfileActionError('too_large'); } });
    const { meta } = await h.manager.importFile('First', '{}', true);
    await h.controller.refresh();
    h.manager.list = async () => { throw new StoreError('corrupt_index', 'test read'); };
    await h.controller.refresh();
    assert.deepEqual(h.toasts.splice(0), [lookup('profile_list_failed')]);
    for (const run of [() => h.controller.runImportLocal(), () => h.controller.replaceLocal(meta.id)]) {
      run();
      await waitIdle(h.controller);
      assert.equal(h.controller.snapshot().profileErrorText, 'err:corrupt_index');
      assert.deepEqual(h.toasts.splice(0), ['err:too_large']);
    }
  }

  // A missing URL must not hide the latest download failure, including one held only in memory.
  for (const failedWrite of [false, true]) {
    let statusCode = 200;
    let body = '{}';
    const h = setup({ fetch: async () => ({ statusCode, location: '', body: Buffer.from(body) }) });
    const { meta } = await h.manager.addSubscription('First', 'https://feed.example/file', true);
    await h.controller.refresh();
    statusCode = 503;
    h.controller.refreshSingle(meta.id);
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().selectedMeta.lastRefreshErrorCode, 'http_status');
    if (failedWrite) {
      h.store.recordRefreshFailure = async () => { throw new Error('cannot write'); };
      statusCode = 200;
      body = '{"outbounds":[{"type":"bad"}]}';
      h.controller.refreshSingle(meta.id);
      await waitIdle(h.controller);
      assert.equal(h.controller.snapshot().selectedMeta.lastRefreshErrorCode, 'invalid_config');
      assert.equal((await h.store.list())[0].lastRefreshErrorCode, 'http_status');
    }
    await h.files.remove(`profiles/${meta.id}/u1.url`);
    h.controller.refreshSingle(meta.id);
    await waitIdle(h.controller);
    for (let i = 0; i < 2; i++) {
      const item = h.controller.snapshot().selectedMeta;
      assert.equal(item.status, 'url_unreadable');
      assert.equal(item.lastRefreshErrorCode, failedWrite ? 'invalid_config' : 'http_status');
      await h.controller.refresh();
    }
    assert.deepEqual(h.toasts, []);
  }

  // 8. R16: hasSelectedProfile stays true for url_unreadable and becomes false for unreadable
  {
    const h = setup();
    h.controller.submitAddSubscription('Sub', 'https://sub.example/1', () => {}, unexpectedError);
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().hasSelectedProfile, true);
    assert.equal(h.controller.snapshot().selectedMeta.status, 'ok');

    // Lose key + refreshSingle -> status becomes url_unreadable, hasSelectedProfile stays true
    const id = h.controller.snapshot().profiles[0].id;
    await h.files.writeAtomic(`profiles/${id}/u1.url`, await h.box.seal('url', id, 1, textCodec.encode('https://sub.example/1')));
    h.keys.key = null;
    h.controller.refreshSingle(id);
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().selectedMeta.status, 'url_unreadable');
    assert.equal(h.controller.snapshot().hasSelectedProfile, true);

    // Mark body unreadable -> status becomes unreadable, hasSelectedProfile becomes false
    await h.store.markUnreadable(id);
    await h.controller.refresh();
    assert.equal(h.controller.snapshot().selectedMeta.status, 'unreadable');
    assert.equal(h.controller.snapshot().hasSelectedProfile, false);
  }

  // 9. R11: onShow emits stable event codes without profile names, subscription hosts, or raw error messages
  {
    const h = setup({
      fetch: async () => { throw new Error('https://user:secret@sub.secret.example/path?token=xyz'); }
    });
    const errors = [];
    h.controller.submitAddSubscription('SecretProfileName', 'https://sub.secret.example/1', () => {}, record(errors));
    await waitIdle(h.controller);
    assert.deepEqual(errors, ['err:network_error']);
    assert.deepEqual(h.toasts, []);
    assert.equal(h.shows.length, 1);
    const joined = [...h.shows, ...errors].join('\n');
    assert.ok(!joined.includes('SecretProfileName'));
    assert.ok(!joined.includes('sub.secret.example'));
    assert.ok(!joined.includes('user:secret'));
    assert.ok(!joined.includes('token=xyz'));
    assert.ok(h.shows.some((s) => s.startsWith('message:Subscription failed:')));
  }

  // Keep the write lock through acknowledgement, and reject another selection until it finishes.
  for (const [action, result, message] of [
    ['single', 'applied', '订阅已更新，新配置已生效'],
    ['all', 'disconnected', '配置已保存，但未能生效，VPN 已断开'],
    ['replace', 'unconfirmed', '配置已保存，暂时无法确认是否生效'],
    ['single', 'exception', '配置已保存，暂时无法确认是否生效']
  ]) {
    let body = '{}';
    const calls = [];
    const reply = Promise.withResolvers();
    const h = setup({
      fetch: async url => {
        calls.push(url.slice(-1));
        return { statusCode: 200, location: '', body: Buffer.from(body) };
      },
      applyProfileRevision: () => reply.promise
    });
    const a = action === 'replace' ? await h.manager.importFile('A', body, false) :
      await h.manager.addSubscription('A', 'https://sub.example/a', false);
    const b = await h.manager.addSubscription('B', 'https://sub.example/b', false);
    await h.manager.select(a.meta.id);
    await h.controller.refresh();
    h.setVpnActive(true);
    h.setRunningProfileId(a.meta.id);
    calls.length = 0;
    body = '{"updated":true}';
    h.setPickedFile({ name: 'local', content: body });
    if (action === 'replace') h.controller.replaceLocal(a.meta.id);
    else if (action === 'all') h.controller.refreshAll();
    else h.controller.refreshSingle(a.meta.id);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, action === 'all' ? ['b', 'a'] : action === 'single' ? ['a'] : []);
    assert.deepEqual(h.appliedRefs, [a.meta.id + ':r2']);
    assert.equal(h.controller.snapshot().selectedProfileId, a.meta.id);
    assert.equal(h.controller.snapshot().profileBusy, true);
    assert.deepEqual(h.toasts, []);
    h.controller.runSelect(b.meta.id);
    if (result === 'exception') reply.reject(new Error('handoff unavailable'));
    else reply.resolve(result);
    await waitIdle(h.controller);
    assert.deepEqual(h.toasts, [message]);
    assert.equal(h.controller.snapshot().selectedProfileId, a.meta.id);
    assert.equal(h.controller.snapshot().refreshingProfileId, '');
    assert.equal(h.controller.snapshot().profileErrorText, '');
    assert.equal((await h.store.list()).find(p => p.id === a.meta.id).current.rev, 2);
  }

  // A failed refresh is not evidence that the remote content is unchanged.
  {
    const failures = new Set();
    const downloads = [];
    let changed = false;
    const h = setup({ fetch: async url => {
      downloads.push(url);
      if (failures.has(url.slice(-1))) throw new ProfileActionError(url.endsWith('/b') ? 'http_status' : 'network_error');
      const body = changed && url.endsWith('/b') ? '{"outbounds":[]}' : '{}';
      return { statusCode: 200, location: '', body: Buffer.from(body) };
    } });
    for (const suffix of ['a', 'b']) {
      h.controller.submitAddSubscription(suffix, 'https://sub.example/' + suffix, () => {}, unexpectedError);
      await waitIdle(h.controller);
    }
    const [a, b] = h.controller.snapshot().profiles;
    failures.add('a');
    h.controller.refreshSingle(a.id);
    await waitIdle(h.controller);
    const failed = h.controller.snapshot().profiles.find(p => p.id === a.id);
    assert.equal(failed.lastRefreshErrorCode, 'network_error');
    assert.ok(failed.lastRefreshFailedAt > 0);
    assert.equal(failed.current.rev, a.current.rev);
    assert.equal(h.controller.snapshot().selectedMeta.lastRefreshErrorCode, 'network_error');
    assert.equal(h.controller.snapshot().profileErrorText, '');

    const checkAll = async () => {
      h.toasts.length = 0;
      h.controller.refreshAll();
      await waitIdle(h.controller);
      assert.equal(h.controller.snapshot().refreshingProfileId, '');
      assert.equal(h.toasts.length, 1);
      return h.toasts[0];
    };
    failures.add('b');
    assert.equal(await checkAll(), '2 个订阅更新失败');
    const errors = () => h.controller.snapshot().profiles.map(p => p.lastRefreshErrorCode);
    assert.deepEqual(errors(), ['network_error', 'http_status']);
    assert.equal(h.controller.snapshot().profileErrorText, '');
    failures.delete('b');
    h.controller.refreshSingle(b.id);
    await waitIdle(h.controller);
    assert.deepEqual(errors(), ['network_error', '']);
    assert.equal(await checkAll(), '1 个成功，1 个失败');
    assert.equal(h.controller.snapshot().profileErrorText, '');
    assert.equal(h.appliedRefs.length, 0);
    await h.manager.select(b.id);
    await h.controller.refresh();
    h.setVpnActive(true);
    h.setRunningProfileId(b.id);
    changed = true;
    assert.equal(await checkAll(), '1 个成功，1 个失败，新配置已生效');
    assert.deepEqual(h.appliedRefs, [b.id + ':r2']);
    failures.clear();
    assert.equal(await checkAll(), '2 个订阅更新成功');
    assert.equal(h.controller.snapshot().profileErrorText, '');
    assert.equal(h.controller.snapshot().selectedMeta.lastRefreshErrorCode, '');

    // Unreadable links count as failures without a download or repair dialog.
    downloads.length = 0;
    for (const item of [a, b]) {
      await h.files.remove(`profiles/${item.id}/u${item.urlRev}.url`);
      await h.controller.refresh();
      assert.equal(await checkAll(), item === a ? '1 个成功，1 个失败' : '2 个订阅更新失败');
    }
    assert.deepEqual(downloads, ['https://sub.example/b']);
    assert.deepEqual(h.needsUrlFixIds, []);
  }

  // The list and the saved failure in profile details must identify the same rejected response.
  {
    let body = '{"outbounds":[]}';
    const h = setup({ fetch: async () => ({ statusCode: 200, location: '', body: Buffer.from(body) }) });
    h.controller.submitAddSubscription('Example', 'https://sub.example/a', () => {}, unexpectedError);
    await waitIdle(h.controller);
    const before = h.controller.snapshot().selectedMeta;
    body = '{"outbounds":';
    h.controller.refreshSingle(before.id);
    await waitIdle(h.controller);
    const failed = h.controller.snapshot();
    assert.equal(failed.selectedMeta.lastRefreshErrorCode, 'invalid:json');
    assert.equal(failed.profileErrorText, '');
    assert.equal(failed.selectedMeta.current.rev, before.current.rev);
    await h.controller.saveEdit(before.id, 'Renamed', '', () => {}, unexpectedError);
    const renamed = h.controller.snapshot().selectedMeta;
    assert.equal(renamed.updatedAt, before.updatedAt);
    assert.equal(renamed.lastRefreshErrorCode, 'invalid:json');
    await h.controller.saveEdit(before.id, 'Renamed', 'https://other.example/b', () => {}, unexpectedError);
    const replaced = h.controller.snapshot().selectedMeta;
    assert.equal(replaced.lastRefreshErrorCode, '');
    assert.equal(replaced.lastRefreshFailedAt, 0);
    assert.equal(replaced.updatedAt, before.updatedAt);
    assert.equal(h.appliedRefs.length, 0);
  }

  // A syntactically valid candidate can still fail core validation while a VPN is running.
  {
    let body = '{"outbounds":[{"type":"direct","tag":"original"}]}';
    const h = setup({ fetch: async () => ({ statusCode: 200, location: '', body: Buffer.from(body) }) });
    h.controller.submitAddSubscription('Example', 'https://sub.example/a', () => {}, unexpectedError);
    await waitIdle(h.controller);
    const before = h.controller.snapshot().selectedMeta;
    h.setVpnActive(true);
    h.setRunningProfileId(before.id);
    body = '{"outbounds":[{"type":"bad","tag":"rejected"}]}';
    h.controller.refreshSingle(before.id);
    await waitIdle(h.controller);
    const rejected = h.controller.snapshot().selectedMeta;
    assert.equal(rejected.lastRefreshErrorCode, 'invalid_config');
    assert.deepEqual(rejected.current, before.current);
    assert.equal(h.appliedRefs.length, 0);
    assert.equal(h.getDisconnectCount(), 0);

    body = '{"outbounds":[{"type":"direct","tag":"check-unavailable"}]}';
    h.controller.refreshSingle(before.id);
    await waitIdle(h.controller);
    const unavailable = h.controller.snapshot().selectedMeta;
    assert.equal(unavailable.lastRefreshErrorCode, 'validation_unavailable');
    assert.deepEqual(unavailable.current, before.current);
    assert.equal(h.appliedRefs.length, 0);
    assert.equal(h.getDisconnectCount(), 0);

    body = '{"outbounds":[{"type":"direct","tag":"replacement"}]}';
    h.controller.refreshSingle(before.id);
    await waitIdle(h.controller);
    const accepted = h.controller.snapshot().selectedMeta;
    assert.equal(accepted.lastRefreshErrorCode, '');
    assert.notEqual(accepted.current.rev, before.current.rev);
    assert.deepEqual(h.appliedRefs, [before.id + ':r' + accepted.current.rev]);
    assert.equal(h.getDisconnectCount(), 0);
  }

  // A failed read after a successful write cannot publish an apply event or a success message.
  for (const phase of ['list', 'stopFailed', 'published']) {
    for (const action of ['single', 'all', 'replace']) {
      let body = '{}';
      let supersede = false;
      let ready = false;
      const h = setup({
        fetch: async () => ({ statusCode: 200, location: '', body: Buffer.from(body) }),
        onSelectedLoaded: async () => { ready = supersede; },
        onStateChange: () => {
          if (!supersede || !ready) return;
          supersede = false;
          h.manager.selectedId = async () => { throw new StoreError('corrupt_index', 'test read'); };
          queueMicrotask(() => h.controller.refresh());
        }
      });
      if (action === 'replace') {
        h.setPickedFile({ name: 'local', content: body });
        await h.controller.importLocal();
      } else {
        h.controller.submitAddSubscription('Example', 'https://sub.example/a', () => {}, unexpectedError);
        await waitIdle(h.controller);
      }
      const id = h.controller.snapshot().selectedProfileId;
      h.setVpnActive(true);
      h.setRunningProfileId(id);
      body = '{"outbounds":[]}';
      h.setPickedFile({ name: 'local', content: body });
      supersede = phase === 'published';
      if (phase === 'stopFailed') h.setDisconnectOk(false);
      if (!supersede) h.manager.list = async () => { throw new StoreError('corrupt_index', 'test read'); };
      h.toasts.length = 0;
      if (action === 'single') h.controller.refreshSingle(id);
      if (action === 'all') h.controller.refreshAll();
      if (action === 'replace') h.controller.replaceLocal(id);
      await waitIdle(h.controller);
      assert.equal(h.controller.snapshot().profileErrorText, 'err:corrupt_index', action);
      assert.deepEqual(h.appliedRefs, [], action);
      assert.equal(h.getDisconnectCount(), Number(phase !== 'published'), action);
      if (phase === 'stopFailed') assert.deepEqual(h.toasts, ['配置已保存，暂时无法确认是否生效']);
      assert.equal(h.controller.snapshot().refreshingProfileId, '');
      assert.ok(!h.toasts.some(msg => /正在重新应用|已更新|更新成功/.test(msg)), action);
    }
  }

  // One controller guards reimport through validation and publishes before requesting reload.
  {
    const published = [];
    const h = setup({ onStateChange: state => {
      if (state.profiles[0]?.current.rev === 2) published.push(h.appliedRefs.length);
    } });
    h.setPickedFile({ name: 'local', content: '{}' });
    await h.controller.importLocal();
    const id = h.controller.snapshot().selectedProfileId;
    h.setVpnActive(true);
    h.setRunningProfileId(id);
    const replace = h.manager.replaceLocalProfile.bind(h.manager);
    const calls = [];
    h.manager.replaceLocalProfile = async (key, body) => {
      calls.push(key);
      if (calls.length === 1) h.controller.replaceLocal(id);
      return replace(key, body);
    };
    h.controller.replaceLocal(id);
    assert.equal(h.controller.snapshot().profileBusy, true);
    await waitIdle(h.controller);
    assert.deepEqual(calls, [id]);
    assert.deepEqual(h.appliedRefs, []);
    h.setPickedFile({ name: 'local', content: '{"outbounds":[]}' });
    h.controller.replaceLocal(id);
    await waitIdle(h.controller);
    assert.deepEqual(calls, [id, id]);
    assert.equal(published[0], 0);
    assert.deepEqual(h.appliedRefs, [id + ':r2']);
    assert.equal(h.controller.snapshot().profiles[0].current.rev, 2);
  }

  // An active VPN without a confirmed running profile is not proof that reload started.
  {
    const h = setup();
    h.setPickedFile({ name: 'local', content: '{}' });
    await h.controller.importLocal();
    h.setVpnActive(true);
    h.setPickedFile({ name: 'local', content: '{"outbounds":[]}' });
    h.controller.replaceLocal(h.controller.snapshot().selectedProfileId);
    await waitIdle(h.controller);
    assert.deepEqual(h.appliedRefs, []);
    assert.equal(h.toasts.at(-1), '配置已保存，暂时无法确认是否生效');
  }

  // A successful catalog read clears only the error from the previous read.
  for (const all of [false, true]) {
    const h = setup({ pickJsonFile: async () => { throw new ProfileActionError('invalid_utf8'); } });
    h.controller.submitAddSubscription('Example', 'https://sub.example/a', () => {}, unexpectedError);
    await waitIdle(h.controller);
    const id = h.controller.snapshot().selectedProfileId;
    const list = h.manager.list.bind(h.manager);
    const refresh = async () => {
      if (all) h.controller.refreshAll();
      else h.controller.refreshSingle(id);
      await waitIdle(h.controller);
      return h.controller.snapshot().profileErrorText;
    };
    for (const imported of [false, true]) {
      if (imported) await h.controller.importLocal();
      h.toasts.length = 0;
      h.manager.list = async () => { throw new StoreError('corrupt_index', 'test read'); };
      assert.equal(await refresh(), 'err:corrupt_index');
      assert.deepEqual(h.toasts, [lookup('profile_list_failed')]);
      h.manager.list = list;
      assert.equal(await refresh(), '');
    }
  }

  // Refresh feedback stays on the row without reviving an earlier import error.
  {
    let fail = false;
    const h = setup({
      pickJsonFile: async () => { throw new ProfileActionError('invalid_utf8'); },
      fetch: async () => {
        if (fail) throw new ProfileActionError('http_status');
        return { statusCode: 200, location: '', body: Buffer.from('{}') };
      }
    });
    h.controller.submitAddSubscription('Example', 'https://sub.example/a', () => {}, unexpectedError);
    await waitIdle(h.controller);
    await h.controller.importLocal();
    const id = h.controller.snapshot().selectedProfileId;
    for (const all of [false, true]) {
      for (fail of [true, false]) {
        if (all) h.controller.refreshAll();
        else h.controller.refreshSingle(id);
        await waitIdle(h.controller);
        assert.equal(h.controller.snapshot().profileErrorText, '');
        assert.equal(h.controller.snapshot().selectedMeta.lastRefreshErrorCode, fail ? 'http_status' : '');
      }
    }
  }

  // Each request in an online batch belongs to the session that started it.
  for (const loss of ['disconnect', 'replace', 'stop']) {
    const requests = [];
    let epoch = 1;
    let updating = false;
    const h = setup({
      captureSession: () => {
        const owner = epoch;
        return () => epoch === owner;
      },
      fetch: async url => {
        if (updating) {
          requests.push(url);
          if (loss === 'disconnect') h.setVpnActive(false);
          else if (loss === 'replace') epoch++;
          else h.controller.setSessionBusy(true);
        }
        return { statusCode: 200, location: '', body: Buffer.from(updating ? '{"updated":true}' : '{}') };
      }
    });
    const a = await h.manager.addSubscription('A', 'https://sub.example/a', true);
    await h.manager.addSubscription('B', 'https://sub.example/b', false);
    await h.controller.refresh();
    h.setVpnActive(true);
    h.setRunningProfileId(a.meta.id);
    updating = true;
    h.controller.refreshAll();
    await waitIdle(h.controller);
    assert.deepEqual(requests, ['https://sub.example/b'], loss);
    const state = h.controller.snapshot();
    assert.equal(state.selectedMeta.current.rev, 1);
    assert.equal(state.selectedMeta.lastRefreshErrorCode, 'subscription_session_changed');
    assert.equal(h.toasts.at(-1), '1 个成功，1 个失败');
    assert.deepEqual(h.appliedRefs, []);
  }

  // A refresh of a non-running profile still needs the original network for its first hop.
  {
    let count = 0;
    const h = setup({ fetch: async () => {
      count++;
      return { statusCode: 200, location: '', body: Buffer.from('{}') };
    } });
    const a = await h.manager.addSubscription('A', 'https://sub.example/a', true);
    const b = await h.manager.addSubscription('B', 'https://sub.example/b', false);
    await h.controller.refresh();
    h.setVpnActive(true);
    h.setRunningProfileId(a.meta.id);
    const read = h.store.readSubscriptionUrl.bind(h.store);
    h.store.readSubscriptionUrl = async (...args) => {
      const url = await read(...args);
      h.setVpnActive(false);
      return url;
    };
    h.controller.refreshSingle(b.meta.id);
    await waitIdle(h.controller);
    assert.equal(count, 2);
    assert.equal(h.controller.snapshot().profiles.find(p => p.id === b.meta.id).lastRefreshErrorCode,
      'subscription_session_changed');
  }

  // An online add must not follow a redirect after the original VPN is gone.
  {
    let count = 0;
    const h = setup({ fetch: async () => {
      count++;
      h.setVpnActive(false);
      return { statusCode: 302, location: 'https://sub.example/next', body: Buffer.alloc(0) };
    } });
    h.setVpnActive(true);
    const errors = [];
    h.controller.submitAddSubscription('A', 'https://sub.example/a', () => {}, record(errors));
    await waitIdle(h.controller);
    assert.equal(count, 1);
    assert.deepEqual(errors, ['err:subscription_session_changed']);
    assert.deepEqual(h.toasts, []);
  }

  // An old entry may still have a response in flight while its replacement edits the same row.
  for (const result of ['changed', 'quota', 'network', 'invalid', 'newerBody', 'metadataFailure']) {
    let release;
    let started = false;
    const pending = new Promise(resolve => { release = resolve; });
    const response = body => ({ statusCode: 200, location: '', body: Buffer.from(body) });
    const editor = setup({ fetch: async () => response('{"new":true}') });
    editor.controller.submitAddSubscription('Example', 'https://sub.example/old', () => {}, unexpectedError);
    await waitIdle(editor.controller);
    const id = editor.controller.snapshot().selectedProfileId;
    const old = setup({ store: editor.store, fetch: async () => {
      started = true;
      await pending;
      if (result === 'network' || result === 'metadataFailure') throw new ProfileActionError('network_error');
      const body = result === 'quota' ? '{"new":true}' : result === 'invalid' ? 'bad' : '{"old":true}';
      return { ...response(body), userInfoHeader: 'upload=10; download=15; total=99' };
    } });
    await old.controller.refresh();
    old.setVpnActive(true);
    old.setRunningProfileId(id);
    if (result === 'quota' || result === 'network') old.controller.refreshAll();
    else old.controller.refreshSingle(id);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(started, result);
    if (result === 'newerBody') {
      // A newer write to the same URL must also win.
      await editor.store.update(id, '{"newer":true}', async () => ({ ok: true, code: '' }));
    } else {
      await editor.controller.saveEdit(id, 'Edited', 'https://sub.example/new', () => {}, unexpectedError);
      assert.equal(await editor.store.readSubscriptionUrl(id), 'https://sub.example/new');
    }
    if (result === 'metadataFailure') {
      editor.store.recordRefreshFailure = async () => { throw new Error('cannot write'); };
    }
    const saved = await editor.store.list();
    release();
    await waitIdle(old.controller);
    assert.deepEqual(await editor.store.list(), saved, result);
    assert.deepEqual(old.controller.snapshot().profiles, saved, result);
    assert.deepEqual(old.appliedRefs, [], result);
    assert.deepEqual(old.toasts, [], result);
    assert.equal(old.controller.snapshot().refreshingProfileId, '');
    await editor.controller.refresh();
    editor.controller.refreshSingle(id);
    await waitIdle(editor.controller);
    assert.match(editor.toasts.at(-1), /订阅已更新|订阅已是最新/);
  }

  // A batch snapshot cannot start a download for a URL replaced by a second entry.
  {
    const editor = setup();
    for (const suffix of ['a', 'b']) {
      editor.controller.submitAddSubscription(suffix, 'https://sub.example/' + suffix, () => {}, unexpectedError);
      await waitIdle(editor.controller);
    }
    const calls = [];
    const old = setup({ store: editor.store, fetch: async url => {
      calls.push(url);
      return { statusCode: 200, location: '', body: Buffer.from('{}') };
    } });
    await old.controller.refresh();
    const [a, b] = editor.controller.snapshot().profiles;
    await editor.controller.saveEdit(a.id, 'Edited', 'https://sub.example/new', () => {}, unexpectedError);
    await editor.controller.saveEdit(b.id, 'Renamed', '', () => {}, unexpectedError);
    old.controller.refreshAll();
    await waitIdle(old.controller);
    assert.deepEqual(calls, ['https://sub.example/b']);
    assert.equal(old.toasts.at(-1), '1 个订阅更新成功');
    assert.equal(old.controller.snapshot().profiles[1].name, 'Renamed');
  }

  // A replaced active revision drops out of the batch without hiding other update results.
  {
    let body = '{}';
    const h = setup({ fetch: async () => ({ statusCode: 200, location: '', body: Buffer.from(body) }) });
    const a = await h.manager.addSubscription('A', 'https://sub.example/a', true);
    await h.manager.addSubscription('B', 'https://sub.example/b', false);
    await h.controller.refresh();
    h.setVpnActive(true);
    h.setRunningProfileId(a.meta.id);
    body = '{"updated":true}';
    const list = h.manager.list.bind(h.manager);
    h.manager.list = async links => {
      await h.store.update(a.meta.id, '{"newer":true}', async () => ({ ok: true, code: '' }));
      return list(links);
    };
    h.controller.refreshAll();
    await waitIdle(h.controller);
    assert.deepEqual(h.appliedRefs, []);
    assert.equal(h.getDisconnectCount(), 0);
    assert.deepEqual(h.toasts, ['1 个订阅更新成功']);
  }

  // A metadata write failure must not swallow the download error or attach it to another row.
  {
    let fail = false;
    const h = setup({ fetch: async () => {
      if (fail) throw new ProfileActionError('network_error');
      return { statusCode: 200, location: '', body: Buffer.from('{}') };
    } });
    h.controller.submitAddSubscription('Example', 'https://sub.example/a', () => {}, unexpectedError);
    await waitIdle(h.controller);
    const id = h.controller.snapshot().selectedProfileId;
    h.store.recordRefreshFailure = async () => { throw new Error('cannot write'); };
    fail = true;
    h.controller.refreshSingle(id);
    await waitIdle(h.controller);
    await h.controller.refresh();
    assert.equal(h.controller.snapshot().profiles[0].lastRefreshErrorCode, 'network_error');
    assert.equal(h.controller.snapshot().profileErrorText, '');
    assert.equal((await h.store.list())[0].lastRefreshErrorCode, '');
    fail = false;
    h.controller.refreshSingle(id);
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().profiles[0].lastRefreshErrorCode, '');
  }

  // 10. Online refresh & delete rules: unchanged body skips reload; changed running body fires applyProfileRevision; only running profile delete disconnects
  {
    let nextBody = '{"outbounds":[{"type":"direct","tag":"d1"}]}';
    const h = setup({
      fetch: async () => ({
        statusCode: 200,
        location: '',
        body: Uint8Array.from(Buffer.from(nextBody, 'utf8'))
      })
    });
    h.controller.submitAddSubscription('SubA', 'https://sub.example/a', () => {}, unexpectedError);
    await waitIdle(h.controller);
    const idA = h.controller.snapshot().profiles[0].id;
    h.controller.submitAddSubscription('SubB', 'https://sub.example/b', () => {}, unexpectedError);
    await waitIdle(h.controller);
    const idB = h.controller.snapshot().profiles[1].id;

    h.setVpnActive(true);
    h.setRunningProfileId(idA);

    // 10a. Unchanged body on running profile A -> no disconnect, no applyProfileRevision
    h.controller.refreshSingle(idA);
    await waitIdle(h.controller);
    assert.equal(h.getDisconnectCount(), 0);
    assert.equal(h.appliedRefs.length, 0);
    assert.equal(h.toasts.at(-1), '订阅已是最新，配置无变化');

    // 10b. Changed body on running profile A -> no pre-disconnect, fires applyProfileRevision(A)
    nextBody = '{"outbounds":[{"type":"direct","tag":"d2"}]}';
    h.controller.refreshSingle(idA);
    await waitIdle(h.controller);
    assert.equal(h.getDisconnectCount(), 0);
    assert.equal(h.appliedRefs.length, 1);
    assert.equal(h.appliedRefs[0], idA + ':r2');

    // 10c. refreshAll when B changed and A unchanged -> no applyProfileRevision for running A
    h.appliedRefs.length = 0;
    let callIdx = 0;
    const hAll = setup({
      fetch: async (url) => {
        callIdx += 1;
        const body = url.endsWith('/b') && callIdx > 2
          ? '{"outbounds":[{"type":"direct","tag":"d-b2"}]}'
          : '{"outbounds":[{"type":"direct","tag":"d-init"}]}';
        return { statusCode: 200, location: '', body: Uint8Array.from(Buffer.from(body, 'utf8')) };
      }
    });
    hAll.controller.submitAddSubscription('SubA', 'https://sub.example/a', () => {}, unexpectedError);
    await waitIdle(hAll.controller);
    const aId = hAll.controller.snapshot().profiles[0].id;
    hAll.controller.submitAddSubscription('SubB', 'https://sub.example/b', () => {}, unexpectedError);
    await waitIdle(hAll.controller);
    const bId = hAll.controller.snapshot().profiles[1].id;
    hAll.setVpnActive(true);
    hAll.setRunningProfileId(aId);
    hAll.controller.refreshAll();
    await waitIdle(hAll.controller);
    assert.equal(hAll.appliedRefs.length, 0);
    assert.equal(hAll.toasts.at(-1), '2 个订阅更新成功');

    // 10d. askDelete on non-running B deletes without disconnecting; askDelete on running A disconnects first
    hAll.controller.askDelete(bId);
    assert.equal(hAll.deleteCalls[0].active, false);
    hAll.deleteCalls[0].onConfirm();
    await waitIdle(hAll.controller);
    assert.equal(hAll.getDisconnectCount(), 0);
    assert.equal(hAll.controller.snapshot().profiles.length, 1);

    hAll.controller.askDelete(aId);
    assert.equal(hAll.deleteCalls[1].active, true);
    hAll.deleteCalls[1].onConfirm();
    await waitIdle(hAll.controller);
    assert.equal(hAll.getDisconnectCount(), 1);
    assert.equal(hAll.controller.snapshot().profiles.length, 0);
  }

  // 11. Importing local file or adding subscription only auto-selects when no profile is currently selected
  {
    const h = setup();

    // 11a. First local import on empty store auto-selects
    h.setPickedFile({ name: 'first.json', content: '{"outbounds":[{"type":"direct","tag":"d"}]}' });
    h.controller.runImportLocal();
    await waitIdle(h.controller);
    const firstId = h.controller.snapshot().profiles[0].id;
    assert.equal(h.controller.snapshot().selectedProfileId, firstId);

    // 11b. Second local import while disconnected keeps existing selection
    h.setPickedFile({ name: 'second.json', content: '{"outbounds":[{"type":"direct","tag":"d"}]}' });
    h.controller.runImportLocal();
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().profiles.length, 2);
    assert.equal(h.controller.snapshot().selectedProfileId, firstId);

    // 11c. addSubscription while disconnected keeps existing selection
    h.controller.submitAddSubscription('ThirdSub', 'https://sub.example/3', () => {}, unexpectedError);
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().profiles.length, 3);
    assert.equal(h.controller.snapshot().selectedProfileId, firstId);

    // 11d. Local import while VPN is active succeeds without disconnecting and keeps existing selection
    h.setVpnActive(true);
    h.setRunningProfileId(firstId);
    h.setPickedFile({ name: 'fourth.json', content: '{"outbounds":[{"type":"direct","tag":"d"}]}' });
    h.controller.runImportLocal();
    await waitIdle(h.controller);
    assert.equal(h.getDisconnectCount(), 0);
    assert.equal(h.controller.snapshot().profiles.length, 4);
    assert.equal(h.controller.snapshot().selectedProfileId, firstId);

    // 11e. Delete all profiles until none is selected, then addSubscription auto-selects the new one
    h.setVpnActive(false);
    h.setRunningProfileId('');
    for (const p of [...h.controller.snapshot().profiles]) {
      h.controller.askDelete(p.id);
      h.deleteCalls[h.deleteCalls.length - 1].onConfirm();
      await waitIdle(h.controller);
    }
    assert.equal(h.controller.snapshot().profiles.length, 0);
    assert.equal(h.controller.snapshot().selectedProfileId, '');

    h.controller.submitAddSubscription('FreshSub', 'https://sub.example/fresh', () => {}, unexpectedError);
    await waitIdle(h.controller);
    assert.equal(h.controller.snapshot().profiles.length, 1);
    assert.equal(h.controller.snapshot().selectedProfileId, h.controller.snapshot().profiles[0].id);
  }

  assert.deepEqual(unexpectedErrors, [], 'unexpected inline failure in success path');
  console.log('PASS: ui_profile_controller host tests');
}

Promise.resolve().then(main).catch((err) => {
  console.error(err);
  process.exit(1);
});
