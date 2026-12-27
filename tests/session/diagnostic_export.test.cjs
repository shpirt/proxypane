const assert = require('node:assert/strict');
const { fake, load } = require('./resolve.cjs');
const { buildDiagnosticFiles, groupProcessEvents, unavailableCoreDescriptor } = require('@proxypane/contract');

const context = {
  appVersion: '1.0.0', versionCode: 42, core: unavailableCoreDescriptor('not_ready'), status: 'idle',
  routingMode: 'rule', dnsStrategy: 'profile', notificationPermission: 'unknown',
  profileCount: 1, hasSelectedProfile: true
};
const when = Date.UTC(2026, 1, 3, 5, 6, 7);
const group = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa-1';
const events = groupProcessEvents([
  { attempt: group, time: when, sequence: 0, role: 'ui', kind: 'requested' },
  { attempt: group, time: when + 1, sequence: 1, role: 'vpn', kind: 'connected', link: 'abcd1234abcd1234' },
  { attempt: '', time: when + 2, sequence: 2, role: 'ui', kind: 'foreground' }
]);
events[0].outcome = 'private-label';
const entries = Array.from({ length: 512 }, (_, i) => ({
  tsMs: when + i, seq: i + 10, level: i === 0 ? 'warn' : 'info',
  text: 'https://user:p@domain.example/private/path?token=secret\npassword=hidden ' + 'a'.repeat(250) + ' 末尾'
}));
const files = buildDiagnosticFiles(context, { entries, missed: 9, failed: true }, events);
assert(!files.process.includes('abcd1234abcd1234'));
for (const locale of ['base', 'zh_Hant', 'zh_Hans']) {
  require('@proxypane/contract').setStringLookup(require('../strings.cjs')(locale));
  assert.deepEqual(buildDiagnosticFiles(context, { entries, missed: 9, failed: true }, events), files);
}
assert.match(files.summary, /^App version: 1\.0\.0$/m);
assert.match(files.summary, /^App version code: 42$/m);
const summaryFor = versionCode => buildDiagnosticFiles({ ...context, versionCode },
  { entries: [], missed: 0, failed: false }, []).summary;
assert.match(summaryFor(43), /^App version code: 43$/m);
for (const code of [undefined, 0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1, '42\nprivate']) {
  const summary = summaryFor(code);
  assert.match(summary, /^App version code: unknown$/m);
  assert.doesNotMatch(summary, /private/);
}
assert.match(files.summary, /Unread entries: 9/);
assert.match(files.summary, /Kernel coverage: partial/);
assert.match(files.summary, /Kernel UTC range: 2026-02-03T05:06:07.000Z .. 2026-02-03T05:06:07.511Z/);
const mixed = buildDiagnosticFiles(context,
  { entries, source: 'mixed', failed: true, missed: 0, mode: 'disabled' }, []).summary;
assert.match(mixed, /service ring \+ display cache/);
assert.match(mixed, /Kernel mode at first page: disabled/);
assert.match(buildDiagnosticFiles(context, { entries: [], mode: 'private', missed: 0 }, []).summary,
  /Kernel mode at first page: unknown/);
assert.match(files.summary, /Kernel logs: 512/);
assert.match(files.summary, /display cache only/);
assert.match(buildDiagnosticFiles(context, { entries: [], source: 'service', missed: 0, failed: false }, []).summary,
  /Kernel logs: 0 \(service ring/);
assert.match(files.summary, /Process logs: 3/);
assert.match(files.summary, /read failed/);
assert.equal(files.kernel.trimEnd().split('\n').length, 512);
assert.match(files.kernel, /^2026-02-03T05:06:07\.000Z #10 \[warn\]/);
assert.match(files.kernel, /#521 \[info\].+末尾\n$/);
assert.ok(files.kernel.includes('https://user:p@domain.example/private/path?token=secret password=hidden '));
assert.match(files.summary, /unredacted/);
assert.doesNotMatch(files.summary + files.process, /private|user:p|secret|hidden/);
assert.doesNotMatch(files.process, /aaaaaaaa|private-label/);
assert.match(files.process, /\[Connection 1\]\n.*\[App\] Connection requested\n.*\[VPN\] Connection confirmed\n\[App and service\]\n.*Entered foreground/);
assert.doesNotMatch(files.process, /Missing connection start/);
const partial = groupProcessEvents([{ attempt: group, time: when, sequence: 1, role: 'ui', kind: 'stopped' }]);
const history = buildDiagnosticFiles(context, { entries: [], missed: 0, failed: false }, partial);
assert.match(history.process, /Missing connection start\n.*Disconnection confirmed/);
assert.match(history.summary, /Process logs: 1/);
const empty = buildDiagnosticFiles(context, { entries: [], missed: 0, failed: false }, []);
assert.match(empty.kernel, /No kernel logs/);
assert.match(empty.process, /No process events/);

let fault, cleaned, copied, warnings, saves;
let expected = files;
let atStep = () => {};
const handles = new Set();
const written = new Map();
const dir = '/temp/unique';
const uri = 'file://docs/selected.zip';
fake('@kit.CoreFileKit', {
  fileIo: {
    OpenMode: { CREATE: 1, WRITE_ONLY: 2 },
    accessSync() {
      if (fault === 'history') throw new Error('history');
      return false;
    },
    async mkdtemp(prefix) {
      assert.ok(prefix.startsWith('/temp/diagnostic-'));
      return dir;
    },
    async open(path) {
      assert.ok(path.startsWith(dir + '/') || path === uri);
      if (fault === 'open' && path === uri) throw new Error('open');
      handles.add(path);
      return { fd: path };
    },
    async write(fd, text) {
      written.set(fd, text);
      return Buffer.byteLength(text) - (fault === 'short' ? 1 : 0);
    },
    async close(file) { assert.ok(handles.delete(file.fd)); },
    async copyFile(path, fd) {
      atStep('copy');
      assert.equal(path, dir + '/diagnostic.zip');
      assert.equal(fd, uri);
      if (fault === 'copy' || fault === 'both') throw new Error('copy');
      copied++;
    },
    async rmdir(path) {
      assert.equal(path, dir);
      assert.equal(handles.size, 0);
      if (fault === 'both') throw new Error('cleanup');
      cleaned++;
    }
  },
  picker: {
    DocumentSaveOptions: class {},
    DocumentViewPicker: class {
      async save(options) {
        saves++;
        atStep('picker');
        assert.match(options.newFileNames[0], /^ProxyPane-.*\.zip$/);
        if (fault === 'picker') throw new Error('picker');
        if (fault === 'bad') return ['/private/path'];
        return fault === 'cancel' ? [] : [uri];
      }
    }
  }
});
fake('@kit.BasicServicesKit', {
  zlib: {
    async compressFiles(inputs, path) {
      assert.equal(handles.size, 0);
      assert.deepEqual(inputs, ['summary.txt', 'kernel.log', 'process.log'].map(x => dir + '/' + x));
      assert.deepEqual(inputs.map(p => written.get(p)), [expected.summary, expected.kernel, expected.process]);
      atStep('zip');
      assert.equal(path, dir + '/diagnostic.zip');
      if (fault === 'zip') throw new Error('zip');
    }
  }
});
fake('@kit.PerformanceAnalysisKit', { hilog: { warn() { warnings++; } } });
const { DiagnosticExporter, saveDiagnosticArchive } = load('DiagnosticExport');

(async () => {
  for (fault of ['short', 'zip', 'cancel', 'picker', 'bad', 'open', 'copy', 'both', 'ok']) {
    cleaned = copied = warnings = saves = 0;
    written.clear();
    const saving = saveDiagnosticArchive({ tempDir: '/temp' }, files, () => true);
    if (fault === 'ok' || fault === 'cancel') {
      assert.equal(await saving, fault === 'ok');
    } else {
      const errors = { short: 'incomplete_diagnostic_write', bad: 'invalid_diagnostic_destination', both: 'copy' };
      await assert.rejects(saving, { message: errors[fault] || fault });
    }
    assert.equal(copied, fault === 'ok' ? 1 : 0);
    assert.equal(saves, ['short', 'zip'].includes(fault) ? 0 : 1);
    assert.equal(cleaned, fault === 'both' ? 0 : 1);
    assert.equal(warnings, fault === 'both' ? 1 : 0);
    assert.equal(handles.size, 0);
  }
  const ability = { tempDir: '/temp', filesDir: '/files' };
  const feedback = [];
  const actions = { setBusy: value => feedback.push(value), notify: text => feedback.push(text) };
  const exporter = new DiagnosticExporter(actions);
  const logs = { entries: [], missed: 0, failed: false };
  await exporter.run(undefined, context, async () => ({ ...logs }));
  assert.deepEqual(feedback.splice(0), ['无法打开文件选择器']);
  await exporter.run(ability, context, async () => { throw new Error('private-log-error'); });
  assert.deepEqual(feedback.splice(0), [true, '导出诊断包失败', false]);
  const incomplete = { ...logs, entries, source: 'mixed', failed: true };
  const saved = require('../strings.cjs')()('diagnostics_saved_logs_incomplete');
  assert.notEqual(saved, '已保存诊断包');
  expected = buildDiagnosticFiles(context, incomplete, []);
  for (fault of ['ok', 'cancel', 'copy']) {
    cleaned = copied = warnings = saves = 0;
    await exporter.run(ability, context, async () => incomplete);
    const messages = fault === 'cancel' ? [] : [fault === 'ok' ? saved : '导出诊断包失败'];
    assert.deepEqual(feedback.splice(0), [true, ...messages, false]);
    assert.equal(copied, fault === 'ok' ? 1 : 0);
    assert.equal(cleaned, 1);
    assert.equal(handles.size, 0);
  }
  expected = empty;
  for (fault of ['history', 'cancel', 'picker', 'ok']) {
    cleaned = copied = warnings = saves = 0;
    const running = exporter.run(ability, context, async () => ({ ...logs }));
    if (fault !== 'history') {
      // Repeated requests can race before ArkUI disables the menu item.
      const second = exporter.run(ability, context, async () => ({ ...logs }));
      logs.entries = entries;
      await second;
    }
    await running;
    logs.entries = [];
    const messages = fault === 'cancel' ? [] : [fault === 'ok' ? '已保存诊断包' : '导出诊断包失败'];
    assert.deepEqual(feedback.splice(0), [true, ...messages, false]);
    assert.equal(saves, fault === 'history' ? 0 : 1);
    assert.equal(cleaned, fault === 'history' ? 0 : 1);
    assert.equal(copied, fault === 'ok' ? 1 : 0);
    assert.equal(handles.size, 0);
  }
  for (const step of ['zip', 'picker', 'copy']) {
    cleaned = copied = warnings = saves = 0;
    fault = 'ok';
    const owner = new DiagnosticExporter(actions);
    atStep = current => { if (current === step) owner.dispose(); };
    await owner.run(ability, context, async () => ({ ...logs }));
    await owner.run(ability, context, async () => ({ ...logs }));
    assert.deepEqual(feedback.splice(0), [true]);
    assert.equal(saves, step === 'zip' ? 0 : 1);
    assert.equal(copied, step === 'copy' ? 1 : 0);
    assert.equal(cleaned, 1);
    assert.equal(handles.size, 0);
  }
  console.log('PASS: diagnostic contents, archive allowlist, picker cancellation and resource cleanup');
})().catch(error => { console.error(error); process.exitCode = 1; });
