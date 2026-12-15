const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { output } = require('./resolve.cjs');
const { userErrorKey } = require(path.join(output, 'modules/contract/UiFormat.js'));
assert.equal(userErrorKey('bad:private-input'), 'operation_failed');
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
    for (const [, key] of code.matchAll(/\b(?:tr|translate)\('([a-z0-9_]+)'(?=[,)])/g)) {
      assert.ok(base.has(key), file + ': ' + key);
    }
  }
}
for (const [locale, connected] of [['base', 'Connected'], ['zh_Hans', '已连接'], ['zh_Hant', '已連線']]) {
  setStringLookup(lookup(locale));
  const session = { phase: 'session', session: { state: 'Connected' } };
  const spec = projectVpnNotification('connected', session, 'sing-box', 'rule');
  assert.equal(spec.content.text, connected + ' · ' + tr('rules'));
  assert.equal(describeUserError('bad:private-input'), tr('operation_failed'));
  assert.equal(describeUserError('auth_denied'), tr('error_auth_denied'));
  assert.ok(tr('delete_profile_prompt', ['{1} $&']).includes('{1} $&'));
}
console.log('PASS: language preference, resources, placeholders, notification and error projection');
