const assert = require('node:assert/strict');
const path = require('node:path');
const { fake, load, vpn } = require('./resolve.cjs');

let stored, live, onError, fault;
let imports = 0;
const legacy = { appLanguage: 'en', connectionStateFilter: 'closed' };
global.PersistentStorage = { persistProp(key, value) { legacy[key] ??= value; } };
global.AppStorage = { get(key) { imports++; return legacy[key]; } };
fake('@kit.PerformanceAnalysisKit', { hilog: { error() {} } });
fake('@kit.ArkUI', { PersistenceV2: {
  notifyOnError(callback) { onError = callback; },
  globalConnect({ key, defaultCreator }) {
    assert.equal(key, 'displayPreferences');
    if (fault === 'missing') return undefined;
    if (fault === 'read') onError(key, 'serialization', '');
    return live ??= Object.assign(defaultCreator(), stored);
  },
  save(key) {
    assert.equal(key, 'displayPreferences');
    if (fault === 'throw') throw new Error('save failed');
    if (fault === 'quota') return onError(key, 'quota', '');
    stored = { ...live };
  }
} });

function restart() {
  live = undefined;
  delete require.cache[require.resolve(path.join(vpn, 'DisplayPreferences.js'))];
  return load('DisplayPreferences.js');
}

let prefs = restart();
for (fault of ['missing', 'read', 'quota', 'throw']) {
  assert.equal(prefs.writeFilter('all'), false);
  assert.equal(stored, undefined);
}
fault = undefined;
assert.equal(prefs.readLanguage(), 'en');
assert.equal(prefs.readFilter(), 'closed');
const reads = imports;
assert.equal(prefs.writeLanguage('zh-Hant'), true);
fault = 'quota';
assert.equal(prefs.writeFilter('active'), false);
assert.equal(prefs.readFilter(), 'closed');
fault = undefined;
assert.equal(prefs.writeFilter('all'), true);
prefs = restart();
assert.equal(prefs.readLanguage(), 'zh-Hant');
assert.equal(prefs.readFilter(), 'all');
assert.equal(imports, reads);

stored = { imported: true, language: 'unknown', filter: 'unknown' };
prefs = restart();
assert.equal(prefs.readLanguage(), 'system');
assert.equal(prefs.readFilter(), 'active');
assert.equal(imports, reads);

stored = undefined;
delete legacy.appLanguage;
legacy.connectionStateFilter = 'unknown';
prefs = restart();
assert.equal(prefs.readLanguage(), 'system');
assert.equal(prefs.readFilter(), 'active');
assert.equal(stored.imported, true);
