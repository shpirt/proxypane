const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require(process.argv[3]);
const { output, fake, load } = require('./resolve.cjs');
const { userErrorKey } = require(path.join(output, 'modules/contract/UiFormat.js'));
assert.equal(userErrorKey('bad:private-input'), 'operation_failed');
assert.equal(userErrorKey('validation_unavailable'), 'error_validation_unavailable');
assert.equal(userErrorKey('invalid_config'), 'error_core_validation');
assert.equal(userErrorKey('auth_denied'), 'error_auth_denied');
const { languagePreference, resolveLanguage, setStringLookup, tr, describeUserError,
  processMessage, projectVpnNotification } = require('@proxypane/contract');
const lookup = require('../strings.cjs');

for (const [languages, expected] of [
  [[], 'en'], [['fr-FR', 'ja'], 'en'], [['en-US', 'zh-CN'], 'en'],
  [['zh-CN'], 'zh-Hans'], [['zh_SG'], 'zh-Hans'], [['zh-Hans-HK'], 'zh-Hans'],
  [['zh-TW'], 'zh-Hant'], [['ja', 'zh-HK'], 'zh-Hant'], [['zh-MO'], 'zh-Hant'],
  [['zh-Hant-CN'], 'zh-Hant']
]) {
  assert.equal(resolveLanguage('system', languages), expected);
  assert.equal(resolveLanguage('zh-Hant', languages), 'zh-Hant');
}
assert.equal(languagePreference('unknown'), 'system');
assert.equal(languagePreference('zh-Hans'), 'zh-Hans');

const root = path.resolve(__dirname, '../../apps/harmony/entry/src/main');
function inventory(locale) {
  const schema = new Map();
  for (const file of ['string', 'interface', 'runtime']) {
    const { string } = require(path.join(root, 'resources', locale, 'element', file + '.json'));
    for (const { name, value } of string) {
      assert.ok(!schema.has(name), 'duplicate key ' + name);
      assert.ok(value.trim(), 'empty string ' + name);
      schema.set(name, (value.match(/\{\d+\}/g) || []).sort());
      if (locale === 'base' && name.startsWith('event_')) {
        assert.equal(value, processMessage(name.slice(6)), name);
      }
    }
  }
  return schema;
}
const base = inventory('base');
for (const locale of ['zh_Hans', 'zh_Hant']) assert.deepEqual(inventory(locale), base);
for (const folder of [path.join(root, 'ets'), path.resolve(__dirname, '../../modules/contract'),
  path.resolve(__dirname, '../../modules/profile-store')]) {
  for (const file of fs.readdirSync(folder, { recursive: true })) {
    if (!/\.e?ts$/.test(file) || /^(build|oh_modules|\.hvigor)\//.test(file)) continue;
    const code = fs.readFileSync(path.join(folder, file), 'utf8');
    if (file === 'UiFormat.ts') {
      for (const [, key] of code.matchAll(/return '(error_\w+|operation_failed)'/g)) {
        assert.ok(base.has(key), file + ': ' + key);
      }
    }
    const source = ts.createSourceFile(file, code.replace(/\bstruct (\w+) \{/g, 'class $1 {'),
      ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    function checkCall(node) {
      if (ts.isCallExpression(node) && /(?:^|\.)(tr|translate)$/.test(node.expression.getText(source)) &&
          node.arguments.length && ts.isStringLiteral(node.arguments[0])) {
        const key = node.arguments[0].text;
        const placeholders = base.get(key);
        assert.ok(placeholders, file + ': ' + key);
        const args = node.arguments[1];
        assert.ok(!args || ts.isArrayLiteralExpression(args), file + ': ' + key);
        const expected = Math.max(-1, ...placeholders.map(token => Number(token.slice(1, -1)))) + 1;
        assert.equal(args?.elements.length ?? 0, expected, file + ': ' + key);
      }
      ts.forEachChild(node, checkCall);
    }
    checkCall(source);
  }
}
const { quotaUsedLabel, quotaTotalSuffix, formatExpiry, quotaPercent, formatProfileCompatibility,
  profileRefreshSummary, profileRefreshFailure } = load('ProfileFormat.js');
const quotaUsageText = q => quotaUsedLabel(q) + quotaTotalSuffix(q);
const gib = 1024 ** 3;
const quota = { upload: gib, download: gib / 2, total: 3 * gib };
assert.equal(quotaPercent({ ...quota, total: 0 }), 0);
assert.equal(quotaPercent({ upload: 0, download: 0, total: gib }), 0);
assert.equal(quotaPercent({ upload: 0, download: 1, total: 1000 }), 0.1);
assert.equal(quotaPercent(quota), 50);
assert.equal(quotaPercent({ ...quota, total: gib }), 100);
const expiration = new Date(2026, 0, 9).getTime() / 1000;
for (const [locale, connected] of [['base', 'Connected'], ['zh_Hans', '已连接'], ['zh_Hant', '已連線']]) {
  setStringLookup(lookup(locale));
  assert.equal(formatProfileCompatibility([]), tr('compatibility_checked'));
  assert.equal(formatProfileCompatibility(null), tr('compatibility_unavailable'));
  assert.equal(formatProfileCompatibility(['process', 'network', 'managed', 'ignored']),
    [tr('compatibility_process'), tr('compatibility_network'), tr('compatibility_managed'),
      tr('compatibility_skipped')].join('\n'));
  const subscription = { source: 'subscription', updatedAt: 100, lastRefreshFailedAt: 100 };
  for (const [code, summary, detail] of [
    ['http_status', 'profile_refresh_http', 'error_http_status'],
    ['network_error', 'profile_refresh_network', 'error_network'],
    ['invalid:json', 'profile_refresh_invalid', 'error_invalid_json'],
    ['core_check:private-input', 'profile_refresh_invalid', 'error_core_validation'],
    ['bad:private-input', 'profile_refresh_failed', 'operation_failed']
  ]) {
    const item = { ...subscription, lastRefreshErrorCode: code };
    assert.equal(profileRefreshSummary(item), tr(summary));
    assert.equal(profileRefreshFailure(item), tr(detail));
  }
  const broken = { ...subscription, status: 'url_unreadable', lastRefreshErrorCode: 'http_status' };
  assert.equal(profileRefreshFailure(broken), tr('error_http_status'));
  for (const change of [{ lastRefreshErrorCode: 'url_unreadable' }, { updatedAt: 101 }, { source: 'file' }]) {
    assert.equal(profileRefreshSummary({ ...broken, ...change }), '');
    assert.equal(profileRefreshFailure({ ...broken, ...change }), '');
  }
  const used = locale === 'base' ? 'Used' : '已用';
  assert.equal(quotaUsageText(quota), used + ' 1.50 / 3.00 GiB');
  assert.equal(quotaUsageText({ ...quota, upload: 0 }), used + ' 512.00 MiB / 3.00 GiB');
  assert.equal(quotaUsageText({ ...quota, total: 0 }), used + ' 1.50 GiB');
  assert.equal(formatExpiry(expiration), locale === 'base' ? 'Expires 01/09/2026' : '2026-01-09 到期');
  assert.equal(formatExpiry(0), '');
  const session = { phase: 'session', session: { state: 'Connected' } };
  const spec = projectVpnNotification('connected', session, 'sing-box', 'rule');
  assert.equal(spec.content.text, connected + ' · ' + tr('rules'));
  assert.equal(describeUserError('bad:private-input'), tr('operation_failed'));
  assert.equal(describeUserError('auth_denied'), tr('error_auth_denied'));
  assert.equal(describeUserError('subscription_session_changed'), tr('error_subscription_session_changed'));
  assert.equal(describeUserError('profile_apply_required'), tr('error_profile_apply_required'));
  assert.doesNotMatch(tr('switching_mode', ['']), /reconnect|重连|重新連線/iu);
  assert.doesNotMatch(describeUserError('reload_unsupported'), /reconnecting|将重新|將重新/iu);
  assert.ok(tr('profile_update_applied', ['{0} $&']).includes('{0} $&'));
  assert.notEqual(tr('profile_apply_unconfirmed'), tr('profile_apply_disconnected'));
  assert.ok(tr('delete_profile_prompt', ['{1} $&']).includes('{1} $&'));
}
setStringLookup(() => '{0} / {1}');
assert.equal(tr('missing_argument', ['one']), 'one / {1}');

const fail = () => { throw new Error('platform unavailable'); };
const System = { getPreferredLanguageList: fail, getSystemLanguage: () => 'zh-TW' };
fake('@kit.LocalizationKit', { i18n: { System } });
fake('@kit.PerformanceAnalysisKit', { hilog: { warn() {} } });
const { applyLanguage, SettingsDraft } = load('Language.js');
const manager = {
  getConfigurationSync: () => ({}),
  getOverrideResourceManager: config => ({ getStringByNameSync: () => config.locale }),
  getStringByNameSync: () => 'system resource'
};
const context = { resourceManager: manager };
assert.equal(applyLanguage(context, 'system'), 'zh-Hant');
System.getSystemLanguage = fail;
assert.equal(applyLanguage(context, 'system'), 'en');
assert.equal(applyLanguage(context, 'zh-Hans'), 'zh-Hans');
assert.equal(tr('test'), 'zh-Hans');
for (const method of ['getConfigurationSync', 'getOverrideResourceManager']) {
  applyLanguage({ resourceManager: { ...manager, [method]: fail } }, 'zh-Hant');
  assert.equal(tr('test'), 'system resource');
  assert.equal(applyLanguage(context, 'zh-Hant'), 'zh-Hant');
  assert.equal(tr('test'), 'zh-Hant');
}

const probe = new SettingsDraft();
const bundle = new SettingsDraft();
const active = new Set();
const change = (draft, open) => open ? active.add(draft) : assert.ok(active.delete(draft));
// An interrupted exit keeps the original editing owner until the final close.
const edits = [];
probe.open((draft, editing) => {
  edits.push(editing);
  change(draft, editing);
});
probe.open(fail);
assert.deepEqual(edits, [true]);
bundle.open(change);
probe.close();
probe.close();
assert.deepEqual(edits, [true, false]);
assert.deepEqual([...active], [bundle]);
// A later session must use its own listener.
probe.open(change);
assert.ok(active.has(probe));
probe.close();
assert.deepEqual(edits, [true, false]);
bundle.close();
assert.equal(active.size, 0);

console.log('PASS: language preference, resources, placeholders, notification and error projection');
