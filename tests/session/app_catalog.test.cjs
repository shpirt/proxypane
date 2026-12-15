const assert = require('node:assert/strict');
const { load } = require('./resolve.cjs');
const { MAX_APP_BUNDLES, toggleCatalogBundles } = require('@proxypane/contract');
const { searchCatalog } = load('HarmonyAppCatalog');

// A match in another category must not send the user to manual entry.
const query = ' UnionPay ';
const found = searchCatalog(query, 'all');
assert.deepEqual(found.items.map(item => item.name), ['云闪付']);
assert.equal(found.otherCategoriesOnly, false);
assert.deepEqual(searchCatalog(query, 'social'), { items: [], otherCategoriesOnly: true });
assert.deepEqual(searchCatalog('云闪付', 'finance'), found);
assert.deepEqual(searchCatalog('org.example.missing', 'social'), { items: [], otherCategoriesOnly: false });
assert.equal(searchCatalog('   ', 'social').items.some(item => item.name === '微信'), true);

const current = Object.freeze(['org.example.manual', 'org.example.b']);
const visible = ['org.example.a', 'org.example.b'];
const selected = toggleCatalogBundles(current, visible);
assert.deepEqual(selected, [...current, 'org.example.a']);
assert.deepEqual(toggleCatalogBundles(selected, visible), ['org.example.manual']);
assert.deepEqual(toggleCatalogBundles(current, []), current);

// The batch either fits in its entirety or leaves the saved list untouched.
const nearlyFull = Object.freeze(Array.from({ length: MAX_APP_BUNDLES - 1 }, (_, i) => 'org.example.app' + i));
assert.equal(toggleCatalogBundles(nearlyFull, visible), undefined);
const full = toggleCatalogBundles(nearlyFull, [visible[0], nearlyFull[0]]);
assert.deepEqual(full, [...nearlyFull, visible[0]]);
assert.equal(toggleCatalogBundles(full, visible), undefined);
assert.deepEqual(toggleCatalogBundles(full, [visible[0]]), nearlyFull);
console.log('PASS: catalog search scope, filtered selection and batch capacity');
