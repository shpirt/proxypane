// Full-chain Host Node tests for UiSessionCoordinator and UiNodesController (R3, R4, hot-switch, probe & lifecycle).
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { load, output } = require('./resolve.cjs');
const { filteredNodeMembers } = require(join(output, 'apps/harmony/entry/src/main/ets/control/NodeList.js'));
const contract = require('@proxypane/contract');

const { makeDescriptor, makeRouting, makeSnapshot, setupHarness } = require('./ui_harness.cjs');

function appProxyHarness(overrides = {}) {
  let disk;
  let failures = 0;
  const views = [];
  const store = new contract.SessionPreferencesStore({
    read: async () => disk,
    write: async data => {
      if (overrides.write) await overrides.write();
      disk = data;
    }
  }, () => failures++);
  const h = setupHarness({ ...overrides, persistPolicy: policy => store.updatePolicy(policy) });
  const alerts = h.toasts;
  h.session.setSelectedProfile('prof-a', makeRouting());
  h.client.reloadResult = 'rebuild';
  const selfBundle = overrides.selfBundle ?? 'org.example.self';
  const editor = new contract.UiAppProxyEditor(h.session, store, v => views.push(v), msg => alerts.push(msg), selfBundle);
  const preview = items => editor.previewManual(items, views.at(-1).mode, views.at(-1).bundles);
  return { ...h, store, editor, views, alerts, preview, failures: () => failures,
    onDisk: () => disk === undefined ? undefined : contract.parseSessionPreferences(disk) };
}

async function testAppProxyEditor() {
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const first = 'org.example.first';
  const second = 'org.example.second';
  // Preview references the editable row (including gaps), never the deduplicated list.
  for (const mode of ['only', 'except']) {
    const h = appProxyHarness({ selfBundle: 'org.example.signed' });
    h.editor.begin();
    assert.equal(h.preview(['']).error, contract.tr('choose_list_mode'));
    h.editor.selectMode(mode);
    assert.equal(h.preview(['']).error, '');
    assert.deepEqual(h.preview([first]).additions, [first]);
    h.editor.toggle([first]);
    assert.deepEqual(h.preview([first]).duplicates, [0]);
    const batch = contract.splitManualBundles('  ' + first + ',\n' + second + ';org..example.maps ' + second);
    assert.deepEqual(batch, [first, second, 'org..example.maps', second]);
    const mixed = h.preview(['', 'Jdjdj', first, 'org..example', second, second]);
    assert.equal(mixed.errorIndex, 1);
    assert.deepEqual(mixed.rowErrors, ['', contract.tr('bundle_short_no_dot', ['7']), '',
      contract.tr('bundle_extra_dot'), '', '']);
    assert.deepEqual(mixed.duplicates, [2, 5]);
    assert.equal(h.preview(['Jdjdj12']).error, contract.tr('bundle_no_dot'));
    assert.equal(h.preview(['org.a']).error, contract.tr('bundle_short', ['7']));
    assert.equal(h.preview(['1rg.example']).error, contract.tr('bundle_first_letter'));
    assert.equal(h.preview(['app.' + 'x'.repeat(125)]).error, contract.tr('bundle_long', ['128']));
    const invalid = h.preview(batch);
    assert.equal(invalid.errorIndex, 2);
    assert.equal(invalid.error, contract.tr('bundle_extra_dot'));
    assert.equal(h.editor.addManual(batch.join('\n')), invalid.error);
    assert.equal(h.preview(['', second, 'org.example.signed']).errorIndex, 2);
    assert.deepEqual(h.views.at(-1).bundles, [first]);
    assert.deepEqual(h.alerts, []);
    batch.splice(0, 1);
    batch[1] = 'org.example.maps';
    const fixed = h.preview([first, '', ...batch]);
    assert.equal(fixed.error, '');
    assert.ok(fixed.rowErrors.every(message => !message));
    assert.deepEqual(fixed.additions, [second, 'org.example.maps']);
    assert.deepEqual(fixed.duplicates, [0, 4]);
    assert.deepEqual(h.views.at(-1).bundles, [first]);
    assert.equal(h.editor.addManual(batch.join(',')), '');
    assert.deepEqual(h.views.at(-1).bundles, [first, second, 'org.example.maps']);
    h.editor.selectMode('profile');
    assert.equal(h.editor.addManual(first), contract.tr('choose_list_mode'));
    assert.deepEqual(h.views.at(-1).bundles, []);
    h.editor.dispose();
    h.session.dispose();
  }
  // Bulk actions affect only the current category and search results, including on disk.
  {
    const { searchCatalog } = load('HarmonyAppCatalog');
    const outside = searchCatalog('wechat', 'all').items[0].bundleName;
    const filtered = searchCatalog('银行', 'finance').items.map(item => item.bundleName);
    assert.ok(filtered.length > 1);
    const h = appProxyHarness();
    assert.equal(h.editor.begin(), true);
    h.editor.selectMode('except');
    h.editor.toggle([outside]);
    h.editor.toggle(filtered);
    assert.deepEqual(h.views.at(-1).bundles, [outside, ...filtered]);
    h.editor.toggle(filtered);
    await tick();
    assert.deepEqual(h.views.at(-1).bundles, [outside]);
    assert.deepEqual(h.onDisk().appProxyBypassBundles, [outside]);
    assert.equal(h.onDisk().policy.appProxyMode, 'profile');
    h.editor.dispose();
    h.session.dispose();
  }
  // Draft lists survive editing and a return to the initial mode without a restart.
  {
    const h = appProxyHarness();
    await h.session.connectVpn();
    assert.equal(h.editor.begin(), true);
    assert.equal(h.editor.begin(), false);
    h.editor.selectMode('except');
    h.editor.toggle([first]);
    h.editor.selectMode('only');
    assert.equal(h.editor.addManual(second + ' ' + second), '');
    await tick();
    assert.deepEqual(h.onDisk().appProxyBypassBundles, [first]);
    assert.deepEqual(h.onDisk().appProxyOnlyBundles, [second]);
    assert.equal(h.onDisk().policy.appProxyMode, 'profile');
    h.editor.selectMode('profile');
    await h.editor.exit();
    assert.equal(h.calls.some(c => c[0] === 'stop'), false);
    assert.equal(h.editor.begin(), true);
    h.editor.selectMode('only');
    assert.deepEqual(h.views.at(-1).bundles, [second]);
    const applied = h.editor.exit();
    assert.equal(h.views.at(-1).reconnecting, true);
    assert.equal(h.editor.begin(), false);
    await h.editor.exit();
    await applied;
    await tick();
    assert.equal(h.calls.filter(c => c[0] === 'stop').length, 1);
    assert.equal(h.calls.filter(c => c[0] === 'start').length, 2);
    assert.equal(h.session.isSessionConnected(), true);
    assert.equal(h.onDisk().policy.appProxyMode, 'only');
    assert.deepEqual(h.onDisk().policy.appProxyBundles, [second]);
    assert.equal(h.views.at(-1).applying, false);
    h.session.dispose();
  }
  for (const fault of ['invalid', 'stop', 'start']) {
    const h = appProxyHarness();
    if (fault === 'invalid') h.client.reloadError = Error('invalid_config');
    await h.session.connectVpn();
    if (fault === 'stop') h.client.stopResult = { ended: false };
    if (fault === 'start') h.client.start = async op => makeSnapshot('session', 'Failed', op, 'start_failed');
    h.editor.begin();
    h.editor.selectMode('only');
    h.editor.toggle([first]);
    await h.editor.exit();
    await tick();
    assert.equal(h.views.at(-1).mode, 'profile', fault);
    assert.equal(h.views.at(-1).reconnecting, false);
    const key = { invalid: 'app_rules_failed', stop: 'policy_stopping', start: 'policy_unconfirmed' }[fault];
    assert.deepEqual(h.alerts, [contract.tr(key)], fault);
    if (fault === 'invalid') assert.equal(h.session.snapshot().userErrorText, '');
    assert.equal(h.onDisk().policy.appProxyMode, 'profile', fault);
    assert.deepEqual(h.onDisk().appProxyOnlyBundles, [first]);
    assert.equal(h.calls.filter(c => c[0] === 'stop').length, fault === 'invalid' ? 0 : 1);
    assert.equal(h.calls.filter(c => c[0] === 'startVpnExtension').length, fault === 'start' ? 2 : 1);
    assert.equal(h.editor.begin(), true);
    assert.equal(h.views.at(-1).mode, 'profile');
    h.editor.selectMode('only');
    assert.deepEqual(h.views.at(-1).bundles, [first]);
    h.session.dispose();
  }
  // A delayed first write cannot roll back subsequent edits or the policy committed on exit.
  {
    let unblock;
    let writes = 0;
    const h = appProxyHarness({ write: async () => {
      if (++writes === 1) await new Promise(resolve => { unblock = resolve; });
    } });
    h.editor.begin();
    h.editor.selectMode('only');
    h.editor.toggle([first]);
    h.editor.clear();
    h.editor.toggle([second]);
    await h.editor.exit();
    assert.equal(h.onDisk(), undefined);
    assert.deepEqual(h.session.currentPolicy().appProxyBundles, [second]);
    unblock();
    await tick();
    assert.deepEqual(h.onDisk().appProxyOnlyBundles, [second]);
    assert.deepEqual(h.onDisk().policy.appProxyBundles, [second]);
    assert.equal(h.failures(), 0);
    h.session.dispose();
  }
  {
    const h = appProxyHarness();
    h.session.applyPolicyChange = async () => { throw Error('unexpected_failure'); };
    h.editor.begin();
    h.editor.selectMode('all');
    await h.editor.exit();
    assert.equal(h.editor.isEditing(), false);
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0], /未生效/);
    assert.equal(h.views.at(-1).mode, 'profile');
    h.session.dispose();
  }
  // A row already identifies the item. Never repeat a rejected value in feedback.
  for (const mode of ['only', 'except']) {
    const h = appProxyHarness();
    h.editor.begin();
    h.editor.selectMode(mode);
    const invalid = 'https://example.invalid/private-input';
    const message = h.editor.addManual(` ${first},\n${first}; ${invalid} ${second}`);
    assert.equal(message, contract.tr('invalid_bundle'));
    assert.ok(!message.includes(invalid) && !message.includes('{0}'));
    assert.deepEqual(h.views.at(-1).bundles, []);
    assert.deepEqual(h.alerts, []);
    h.editor.dispose();
    h.session.dispose();
  }
  // Storage failure is reported independently of session admission. No partial batch at the limit.
  {
    let fail = true;
    const h = appProxyHarness({ write: async () => { if (fail) throw Error('disk_full'); } });
    h.editor.begin();
    h.editor.selectMode('except');
    const full = Array.from({length: contract.MAX_APP_BUNDLES}, (_, i) => 'org.example.item' + i);
    assert.equal(h.preview([...full, full[0], first]).errorIndex, full.length + 1);
    assert.match(h.editor.addManual([...full, first].join(' ')), /256/);
    assert.deepEqual(h.views.at(-1).bundles, []);
    assert.equal(h.editor.addManual(full.join('\n')), '');
    assert.match(h.editor.addManual(first), /256/);
    assert.equal(h.editor.addManual(full[0]), '');
    assert.deepEqual(h.views.at(-1).bundles, full);
    await tick();
    assert.equal(h.failures(), 1);
    assert.equal(h.onDisk(), undefined);
    await h.editor.exit();
    await tick();
    assert.equal(h.session.currentPolicy().appProxyMode, 'except');
    assert.equal(h.failures(), 2);
    assert.equal(h.onDisk(), undefined);
    fail = false;
    h.editor.begin();
    h.editor.remove(full[0]);
    await h.editor.exit();
    await tick();
    assert.deepEqual(h.onDisk().policy.appProxyBundles, full.slice(1));
    assert.deepEqual(h.onDisk().appProxyBypassBundles, full.slice(1));
    h.session.dispose();
  }
  // Self-bundle rules: only caps at 255 others (auto-including self), except rejects self and caps at 256.
  for (const selfBundle of ['com.shpirt.proxypane', 'org.custom.signed.app']) {
    const h = appProxyHarness({ selfBundle });
    h.editor.begin();
    h.editor.selectMode('except');
    assert.equal(h.editor.addManual(`${first} ${selfBundle}`), contract.tr('bundle_self_excluded'));
    assert.deepEqual(h.views.at(-1).bundles, [], 'atomic reject on self in except batch');
    h.editor.toggle([selfBundle]);
    assert.equal(h.alerts.at(-1), contract.tr('bundle_self_excluded'));
    assert.deepEqual(h.views.at(-1).bundles, []);

    h.editor.selectMode('only');
    assert.equal(h.editor.addManual(`${first} ${selfBundle}`), contract.tr('bundle_self_included'));
    assert.deepEqual(h.views.at(-1).bundles, [], 'atomic reject on self in only batch');
    const maxOnly = Array.from({ length: contract.MAX_ONLY_OTHER_APPS }, (_, i) => `org.example.only${i}`);
    assert.equal(h.editor.addManual(maxOnly.join(' ')), '');
    assert.match(h.editor.addManual(first), /255/);
    h.editor.toggle([first]);
    assert.match(h.alerts.at(-1), /255/);
    assert.equal(h.views.at(-1).bundles.length, contract.MAX_ONLY_OTHER_APPS);
    await h.editor.exit();
    h.session.dispose();
  }
  // Legacy bypass list containing self can still be viewed and removed without silently rewriting,
  // and still counts toward the 256-entry cap so it can never overflow to 257.
  {
    const selfBundle = 'org.custom.signed.app';
    const others255 = Array.from({ length: contract.MAX_ONLY_OTHER_APPS }, (_, i) => `org.example.leg${i}`);
    const h = appProxyHarness({ selfBundle });
    h.store.updateAppProxyLists([selfBundle, ...others255], [selfBundle]);
    await tick();
    h.editor.begin();
    h.editor.selectMode('except');
    assert.equal(h.views.at(-1).bundles.length, contract.MAX_APP_BUNDLES);
    assert.match(h.editor.addManual(first), /256/);
    h.editor.toggle([first]);
    assert.match(h.alerts.at(-1), /256/);
    assert.equal(h.views.at(-1).bundles.length, contract.MAX_APP_BUNDLES);
    h.editor.remove(selfBundle);
    assert.equal(h.views.at(-1).bundles.length, contract.MAX_ONLY_OTHER_APPS);
    h.editor.selectMode('only');
    assert.deepEqual(h.views.at(-1).bundles, [selfBundle]);
    await h.editor.exit();
    h.session.dispose();
  }
  // Exit surfaces localized self-bundle refusal instead of generic app_rules_failed.
  {
    const h = appProxyHarness({ validateError: 'unsupported:apps.self_excluded' });
    h.editor.begin();
    h.editor.selectMode('except');
    h.editor.toggle([first]);
    await h.editor.exit();
    await tick();
    assert.deepEqual(h.alerts, [contract.tr('error_apps_self_excluded')]);
    assert.equal(h.session.snapshot().userErrorText, '');
    h.session.dispose();
  }
  {
    const h = appProxyHarness();
    await h.session.connectVpn();
    h.setSelectedRef('prof-a:r2');
    h.session.setSelectedProfile('prof-a', makeRouting());
    assert.equal(h.editor.begin(), true);
    h.editor.selectMode('all');
    await h.editor.exit();
    assert.deepEqual(h.alerts, [contract.tr('error_profile_apply_required')]);
    assert.equal(h.session.currentPolicy().appProxyMode, 'profile');
    h.session.dispose();
  }
  {
    let finish;
    const h = appProxyHarness({ validate: () => new Promise(resolve => { finish = resolve; }) });
    h.editor.begin();
    h.editor.selectMode('all');
    const pending = h.editor.exit();
    h.editor.dispose();
    h.session.dispose();
    const published = h.views.length;
    finish('');
    await pending;
    assert.equal(h.views.length, published);
    assert.equal(h.onDisk(), undefined);
    assert.equal(h.editor.begin(), false);
  }
}

async function main() {
  // A mixed final group needs explicit consent even if there is just one proxy.
  // The global route already points at it. No selector exists to write.
  {
    const h = setupHarness({ authoritativeStart: true, validateError: 'store_error' });
    const routing = makeRouting('');
    routing.globalCandidates = ['jp-01'];
    routing.defaultGlobalOutbound = '';
    h.session.setSelectedProfile('prof-a', routing);
    await h.session.connectVpn();
    h.calls.length = 0;
    await h.session.selectGlobalOutbound('jp-01');
    assert.deepEqual(h.calls.filter(([name]) =>
      ['validateProfilePolicy', 'selectNode', 'setMode', 'reload', 'stop', 'start'].includes(name))
      .map(call => call[0]), ['setMode'], 'a fixed global route requires only a mode write');
    assert.equal(h.session.snapshot().routingMode, 'global');
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    // Reattaching to a fixed route returns mode only. The Extension has no selector write to observe.
    h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', h.session.getOperationId()),
      profileRef: 'prof-a:r1', policy: { ...h.session.currentPolicy(), globalOutbound: '' } });
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    h.client.reloadResult = 'unchanged';
    await h.session.changeDnsStrategy('prefer_ipv4');
    assert.equal(h.session.snapshot().dnsStrategy, 'prefer_ipv4');
    h.session.dispose();
    h.nodesCtrl.dispose();
  }
  for (const name of ['group', 'member']) {
    const invalid = 'x'.repeat(257);
    const routing = makeRouting(name === 'group' ? invalid : 'Proxy');
    const chosen = name === 'member' ? invalid : 'jp-01';
    if (name === 'member') routing.globalCandidates.push(invalid);
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', routing);
    await h.session.connectVpn();
    h.calls.length = 0;
    await h.session.selectGlobalOutbound(chosen);
    assert.equal(h.calls.some(([op]) => ['setMode', 'selectNode', 'reload', 'stop'].includes(op)), false);
    assert.equal(h.session.snapshot().userErrorText, '');
    assert.equal(h.toasts.length, 1);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    h.setSelectedRef('prof-a:r2');
    h.client.reloadResult = 'rebuild';
    h.client.stopResult = { ended: true, snapshot: makeSnapshot('ending', 'Failed', 'op-1', 'cleanup_failed') };
    assert.equal(await h.session.applyProfileRevision('prof-a:r2'), 'unconfirmed');
    assert.equal(h.calls.filter(([op]) => op === 'start').length, 1);
    h.session.dispose();
  }

  {
    const h = setupHarness({ authoritativeStart: true });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await h.session.selectGlobalOutbound('jp-01');
    const target = makeRouting('', false);
    target.defaultGlobalOutbound = 'x'.repeat(257);
    target.globalCandidates = [target.defaultGlobalOutbound];
    h.setSelectedRef('prof-b:r2');
    h.session.setSelectedProfile('prof-b', target);
    h.calls.length = 0;
    assert.equal(await h.session.applyProfileRevision('prof-b:r2'), 'disconnected');
    assert.deepEqual(h.calls.filter(([op]) => ['stop', 'reload', 'start'].includes(op)).map(c => c[0]), ['stop']);
    h.session.dispose();
  }
  // Connected and a replacement can arrive in the same read before the awaiting UI resumes.
  {
    const h = setupHarness({ authoritativeStart: true });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    h.setSelectedRef('prof-b:r1');
    h.session.setSelectedProfile('prof-b', makeRouting());
    h.client.reloadResult = 'rebuild';
    h.client.start = async (op, ref) => {
      h.client.connected = true;
      h.client.connectionStatus = 'connected';
      h.session.observeStatus('connected');
      h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', op), profileRef: ref });
      h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'new-op'), profileRef: 'prof-c:r1' });
      return { ...makeSnapshot('session', 'Starting', op), profileRef: ref };
    };
    assert.equal(await h.session.applyProfileRevision('prof-b:r1'), 'unconfirmed');
    assert.equal(h.session.getOperationId(), 'new-op');
    assert.equal(h.session.getRunningProfileRef(), 'prof-c:r1');
    assert.deepEqual(h.persistedPolicies, []);
    h.session.dispose();
  }
  // The rebuild must address only its original operation and leave a replacement usable.
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    const captured = { epoch: h.client.epoch, operationId: h.session.getOperationId() };
    const stops = [];
    h.client.stop = async (_endpoint, _revision, identity) => {
      stops.push(identity);
      h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'other'), profileRef: 'prof-a:r1' });
      throw new Error('stale_operation');
    };
    h.setSelectedRef('prof-a:r2');
    h.client.reloadResult = 'rebuild';
    assert.equal(await h.session.reloadSelectedProfile(), false);
    assert.deepEqual(stops, [captured]); // rejects: automatic stop loses original owner
    await h.session.changeRoutingMode('direct');
    assert.equal(h.calls.filter(([name]) => name === 'setMode').length, 1);
    assert.equal(h.calls.filter(([name]) => name === 'start').length, 1);
    h.session.dispose();
  }

  // A second stop supersedes the restart, even if it joins the first stop RPC.
  const flush = () => new Promise(resolve => setImmediate(resolve));
  for (const path of ['manual', 'no-reload', 'rebuild']) {
    for (const phase of ['stopping', 'settling', 'uninterrupted']) {
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const h = setupHarness({ delay: () => phase === 'settling' ? gate : Promise.resolve() });
      h.session.setSelectedProfile('prof-a', makeRouting());
      assert.equal(await h.session.connectVpn(), true);
      if (path === 'manual' || path === 'no-reload') h.client.reload = undefined;
      else h.client.reloadResult = 'rebuild';
      const stop = h.client.stop;
      h.client.stop = async (...args) => {
        const result = await stop(...args);
        if (phase === 'stopping') await gate;
        return result;
      };
      if (path === 'manual') h.session.runReconnect();
      else h.session.runReloadSelectedProfile();
      await flush();
      if (path === 'no-reload') {
        assert.equal(h.calls.some(([name]) => name === 'stop'), false);
        assert.equal(h.session.isSessionConnected(), true);
        h.session.dispose();
        continue;
      }
      assert.ok(h.calls.some(([name]) => name === 'stop'));
      if (phase !== 'uninterrupted') h.session.runDisconnect();
      await flush();
      release();
      await flush();
      const count = name => h.calls.filter(([key]) => key === name).length;
      assert.equal(count('start'), phase === 'uninterrupted' ? 2 : 1, path + ' ' + phase);
      if (phase === 'stopping') assert.equal(count('stop'), 1);
      assert.equal(h.session.snapshot().connectBusy, false);
      assert.equal(h.session.snapshot().stopBusy, false);
      h.session.dispose();
    }
  }
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    let rejectRetry;
    h.client.connectWithRetry = () => new Promise((_, reject) => { rejectRetry = reject; });
    h.client.cancelConnectRetry = () => rejectRetry(new Error('no service: denied'));
    h.session.runConnect();
    await flush();
    assert.ok(rejectRetry);
    h.session.handleAuthResult(1, false);
    await flush();
    assert.equal(h.session.snapshot().connectBusy, false);
    assert.equal(h.session.snapshot().homeErrorKind, 'auth_denied');
    assert.match(h.session.snapshot().userErrorText, /VPN 权限/);
    h.client.connectWithRetry = async () => {};
    h.session.runConnect();
    await flush();
    h.session.handleAuthResult(1, false);
    assert.equal(h.session.isSessionConnected(), true);
    h.session.dispose();
  }
  for (const phase of ['extension', 'retry', 'subscribe']) {
    const h = setupHarness({
      startVpnExtension: async (attempt, session) => {
        if (phase === 'extension') session.handleAuthResult(attempt, false);
      }
    });
    h.session.setSelectedProfile('prof-a', makeRouting());
    const deny = async () => h.session.handleAuthResult(1, false);
    if (phase === 'retry') h.client.connectWithRetry = deny;
    if (phase === 'subscribe') h.client.subscribe = deny;
    assert.equal(await h.session.connectVpn(), false, phase);
    assert.equal(h.session.snapshot().homeErrorKind, 'auth_denied');
    assert.ok(!h.calls.some(c => ['stop', 'start'].includes(c[0])), phase);
    if (phase === 'extension') assert.ok(!h.calls.some(c => c[0] === 'connectWithRetry'));
    h.session.dispose();
  }
  // Busy reads must be superseded by one fresh read, including replay and hot reload.
  for (const scenario of ['global', 'replay', 'reload', 'probe', 'disconnect']) {
    const h = setupHarness(scenario === 'replay' ? { savedSelections: { 'prof-a': { Proxy: 'jp-01' } } } : {});
    const nodes = h.nodesCtrl;
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let reads = 0;
    h.client.listGroups = async () => {
      const page = structuredClone(h.client.groupsPages[0]);
      if (++reads === 1 && scenario !== 'probe') await gate;
      return page;
    };
    if (scenario === 'probe') {
      h.client.probeNodes = async () => {
        await gate;
        return { results: [{ id: 'jp-01', ok: true, delayMs: 12, errorCode: '' }], busy: false };
      };
      nodes.runProbeGroup(h.client.groupsPages[0].groups[0], 'https://example.org/');
    } else nodes.runLoadGroups();
    if (scenario === 'global') {
      await h.session.selectGlobalOutbound('jp-01');
    } else if (scenario === 'replay') {
      await nodes.replaySavedSelections(h.session.getOperationId(), 'prof-a', 'prof-a:r1', h.client.epoch, '');
    } else if (scenario === 'disconnect') {
      nodes.runLoadGroups();
      await h.session.disconnectVpn();
    } else {
      h.setSelectedRef('prof-a:r2');
      h.client.groupsPages[0].groups[0].id = 'Replacement';
      assert.equal(await h.session.reloadSelectedProfile(), true);
    }
    release();
    await flush();
    const state = nodes.snapshot();
    assert.equal(state.runtimeGroupsState, scenario === 'disconnect' ? 'idle' : 'loaded', scenario);
    assert.equal(reads, ({ global: 2, replay: 3, reload: 2, probe: 1, disconnect: 1 })[scenario], scenario);
    if (scenario === 'global' || scenario === 'replay') {
      assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
      assert.equal(state.nodeGroups[0].selected, 'jp-01');
    } else if (scenario !== 'disconnect') {
      assert.equal(state.nodeGroups[0].id, 'Replacement');
      assert.equal(state.nodeLatencyMap['jp-01'], undefined);
    }
    h.session.dispose();
  }
  await testAppProxyEditor(); // rejects: editor accepts self manual
  // A policy reload replaces the service operation, but still belongs to the same connection attempt.
  for (const fails of [false, true]) {
    const events = [];
    const h = setupHarness({ onProcessEvent: (a, kind) => events.push([a, kind]) });
    h.session.setSelectedProfile('prof-a', makeRouting());
    assert.equal(await h.session.connectVpn(), true);
    if (fails) h.client.reloadError = new Error('reload_failed');
    await h.session.applyPolicyChange({ routingMode: 'rule', dnsStrategy: 'prefer_ipv4', globalOutbound: '' }, 'dns');
    const op = h.calls.find(([name]) => name === 'reload')[1];
    assert.equal(op, 'op-2');
    h.session.observeServiceEnded(true, makeSnapshot('session', 'Connected', fails ? 'op-1' : op));
    assert.deepEqual(events.at(-1), [1, 'interrupted']);
    assert.deepEqual(events.slice(-3), [[1, 'reload'], [1, fails ? 'reload_failed' : 'reloaded'], [1, 'interrupted']]);
    h.session.dispose();
  }
  // An unsuccessful revision change leaves hot controls bound to the running body.
  for (const ref of ['prof-a:r2', 'prof-b:r1']) {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    h.setSelectedRef(ref);
    h.session.setSelectedProfile(ref.split(':')[0], makeRouting('Other'));
    await h.session.selectGlobalOutbound('jp-01');
    await h.session.changeDnsStrategy('prefer_ipv4');
    assert.ok(h.calls.some(c => c[0] === 'setMode'));
    assert.ok(!h.calls.some(c => ['validateProfilePolicy', 'reload', 'stop'].includes(c[0])));
    h.session.dispose();
  }
  // Equal node and selector tags do not establish identity across profiles.
  for (const scenario of ['reload', 'fallback', 'disconnect', 'ended', 'unsaved', 'invalid',
    'internal', 'ambiguous', 'same', 'renamed', 'removed', 'rebound']) {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await h.session.applyPolicyChange({ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'jp-01' }, 'mode');
    const id = ['same', 'renamed', 'removed', 'rebound'].includes(scenario) ? 'prof-a' : 'prof-b';
    h.setSelectedRef(id + ':r2');
    const internal = ['internal', 'ambiguous', 'rebound'].includes(scenario);
    const target = makeRouting(scenario === 'renamed' ? 'Other' : 'Proxy', internal);
    if (scenario === 'removed') target.globalCandidates = ['hk-01'];
    if (scenario === 'ambiguous') target.defaultGlobalOutbound = '';
    const saved = scenario === 'unsaved' ? '' : scenario === 'invalid' ? 'missing' : 'hk-01';
    h.session.setSelectedProfile(id, target, saved);
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    if (scenario === 'fallback') h.client.reloadResult = 'rebuild';
    if (scenario === 'disconnect' || scenario === 'ended') {
      if (scenario === 'disconnect') await h.session.disconnectVpn();
      else {
        h.client.connected = false;
        h.session.observeServiceEnded(true);
      }
      await h.session.connectVpn();
    } else {
      assert.equal(await h.session.reloadSelectedProfile(), true, scenario);
    }
    const last = h.calls.filter(c => ['reload', 'start'].includes(c[0])).at(-1);
    assert.equal(last[0], ['fallback', 'disconnect', 'ended'].includes(scenario) ? 'start' : 'reload', scenario);
    assert.equal(last[2], id + ':r2', scenario);
    assert.equal(last[3].routingMode, scenario === 'ambiguous' ? 'rule' : 'global', scenario);
    const expected = ['unsaved', 'invalid', 'ambiguous'].includes(scenario) ? '' : scenario === 'same' ? 'jp-01' : 'hk-01';
    assert.equal(last[3].globalOutbound, expected, scenario); // rejects: profile switch inherits previous outbound
    h.session.dispose();
  }

  // Profile feedback is scoped to the selected target and survives only its own fallback stop.
  for (const path of ['reload', 'restart', 'failed', 'cancel', 'refresh', 'restartFailed']) {
    const phases = [];
    const h = setupHarness({ onStateChange: state => {
      if (state.profileSwitch) {
        assert.equal(state.profileSwitch.id, path === 'refresh' ? 'prof-a' : 'prof-b');
        phases.push(state.profileSwitch.phase);
      }
    } });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    const id = path === 'refresh' ? 'prof-a' : 'prof-b';
    h.setSelectedRef(id + ':r2');
    h.session.setSelectedProfile(id, makeRouting());
    if (path.startsWith('restart')) h.client.reloadResult = 'rebuild';
    if (path === 'restartFailed') h.client.start = async () => makeSnapshot('ending', 'Idle', 'bad');
    if (path === 'failed') h.client.reloadError = new Error('core_error');
    if (path === 'cancel') h.client.reload = async () => {
      await h.session.disconnectVpn();
      throw new Error('reload_unsupported');
    };
    const ok = await h.session.reloadSelectedProfile();
    assert.equal(ok, ['reload', 'restart', 'refresh'].includes(path), path);
    assert.equal(phases.includes('switching'), true, path);
    assert.equal(phases.includes('reconnecting'), path.startsWith('restart'), path);
    if (path === 'failed' || path === 'restartFailed') {
      assert.deepEqual(h.session.snapshot().profileSwitch, { id: 'prof-b', phase: 'failed' });
      h.session.setSelectedProfile('prof-c', makeRouting());
    }
    assert.equal(h.session.snapshot().profileSwitch, undefined, path);
    h.session.dispose();
  }

  // Start admission alone cannot dismiss the reconnect cue. Only the matching operation can finish it.
  for (const finalState of ['Revised', 'Connected', 'Failed']) {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    h.setSelectedRef('prof-b:r2');
    h.session.setSelectedProfile('prof-b', makeRouting());
    h.client.reloadResult = 'rebuild';
    let operation;
    h.client.start = async (op, ref) => {
      operation = op;
      const starting = { ...makeSnapshot('session', 'Starting', op), profileRef: ref };
      h.session.observeStatus('connected');
      h.session.observeSnapshot(starting);
      return starting;
    };
    const completion = h.session.applyProfileRevision('prof-b:r2');
    await flush();
    assert.equal(h.session.isSessionConnected(), false);
    if (finalState === 'Revised') {
      // A subscription can advance while the old revision is still starting.
      h.setSelectedRef('prof-b:r3');
      h.session.setSelectedProfile('prof-b', makeRouting());
      assert.equal(h.session.snapshot().profileSwitch, undefined);
      h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', operation), profileRef: 'prof-b:r2' });
      assert.equal(h.session.snapshot().profileSwitch, undefined);
      assert.equal(h.session.getRunningProfileRef(), 'prof-b:r2');
      assert.equal(await completion, 'unconfirmed');
      h.session.dispose();
      continue;
    }
    h.session.setSelectedProfile('prof-b', makeRouting());
    h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'stale'), profileRef: 'prof-b:r2' });
    h.session.observeSnapshot(makeSnapshot('session', 'Failed', 'stale', 'core_error'));
    assert.equal(h.session.snapshot().profileSwitch.phase, 'reconnecting');
    h.session.observeSnapshot({ ...makeSnapshot('session', finalState, operation,
      finalState === 'Failed' ? 'core_error' : 'none'), profileRef: 'prof-b:r2' });
    assert.equal(await completion, finalState === 'Connected' ? 'applied' : 'unconfirmed');
    assert.equal(h.session.snapshot().profileSwitch?.phase, finalState === 'Failed' ? 'failed' : undefined);
    h.session.dispose();
  }

  // A changed selection during the reconnect delay invalidates the prepared policy.
  {
    const h = setupHarness({ delay: async () => {
      h.setSelectedRef('prof-c:r1');
      h.session.setSelectedProfile('prof-c', makeRouting());
    } });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    h.setSelectedRef('prof-b:r1');
    h.session.setSelectedProfile('prof-b', makeRouting(), 'jp-01');
    h.client.reloadResult = 'rebuild';
    assert.equal(await h.session.reloadSelectedProfile(), false);
    assert.equal(h.session.snapshot().profileSwitch, undefined);
    assert.equal(h.calls.filter(c => c[0] === 'start').length, 1);
    h.session.dispose();
  }

  // Re-selecting the revision still running clears the failed handoff, with no second RPC.
  {
    const h = setupHarness({ authoritativeStart: true });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    h.setSelectedRef('prof-b:r1');
    h.session.setSelectedProfile('prof-b', makeRouting());
    h.client.reloadError = new Error('busy');
    assert.equal(await h.session.applyProfileRevision('prof-b:r1'), 'unconfirmed');
    assert.equal(h.session.snapshot().userErrorText, '', 'a rejected handoff is not a VPN failure');
    assert.equal(h.session.snapshot().profileSwitch.phase, 'failed');
    h.setSelectedRef('prof-a:r1');
    h.session.setSelectedProfile('prof-a', makeRouting());
    assert.equal(await h.session.applyProfileRevision('prof-a:r1'), 'applied');
    assert.equal(h.session.snapshot().profileSwitch, undefined);
    assert.equal(h.session.snapshot().userErrorText, '');
    assert.equal(h.calls.filter(c => c[0] === 'reload').length, 1);
    h.session.dispose();
  }

  // A failed refresh belongs to the exact revision, even when the card ID never changes.
  {
    const h = setupHarness({ authoritativeStart: true });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    h.setSelectedRef('prof-a:r2');
    h.session.setSelectedProfile('prof-a', makeRouting());
    h.client.reloadError = new Error('busy');
    assert.equal(await h.session.applyProfileRevision('prof-a:r2'), 'unconfirmed');
    const failed = h.session.snapshot().profileSwitch;
    assert.deepEqual(failed, { id: 'prof-a', phase: 'failed' });
    h.session.observeSnapshot(h.session.getLastSnapshot());
    assert.equal(h.session.snapshot().profileSwitch, failed);
    h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'next'), profileRef: 'prof-a:r2' });
    assert.equal(h.session.snapshot().profileSwitch, undefined);
    h.session.dispose();
  }

  // Policy edits never activate a pending profile revision. Only its handoff may do that.
  for (const trigger of ['dns', 'apps']) {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting('old'));
    await h.session.connectVpn();
    await h.session.selectGlobalOutbound('jp-01');
    h.setSelectedRef('prof-a:r2');
    const updated = makeRouting(trigger === 'dns' ? 'old' : 'new');
    if (trigger === 'dns') updated.globalCandidates = ['hk-01'];
    h.session.setSelectedProfile('prof-a', updated, 'hk-01');
    if (trigger === 'dns') await h.session.changeDnsStrategy('prefer_ipv4');
    else await h.session.applyPolicyChange({ ...h.session.currentPolicy(), appProxyMode: 'all' }, 'apps');
    assert.ok(!h.calls.some(c => ['reload', 'stop'].includes(c[0])));
    assert.equal(h.session.snapshot().userErrorText, '');
    assert.deepEqual(h.toasts, [contract.tr('error_profile_apply_required')]);
    assert.equal(await h.session.applyProfileRevision('prof-a:r2'), 'applied');
    assert.equal(h.session.snapshot().userErrorText, '');
    const call = h.calls.filter(c => ['reload', 'start'].includes(c[0])).at(-1);
    assert.equal(call[2], 'prof-a:r2');
    assert.equal(call[3].globalOutbound, 'hk-01', trigger);
    h.session.dispose();
  }

  // The same profile id can have a different selector in a newer revision.
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting('old'));
    await h.session.connectVpn();
    h.setSelectedRef('prof-a:r2');
    h.session.setSelectedProfile('prof-a', makeRouting('new'));
    h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'op-1'), profileRef: 'prof-a:r1' });
    assert.equal(h.session.activeProfileRouting().globalSelectorTag, 'old');
    h.session.dispose();
  }

  // The socket may reconnect before profile storage loads, including an older revision.
  for (const mode of ['selected', 'older', 'changed', 'failed', 'live']) {
    let release;
    const reads = [];
    const h = setupHarness({
      savedSelections: { 'prof-a': { Proxy: 'jp-01' } },
      loadProfileRouting: ref => {
        reads.push(ref);
        return new Promise(resolve => { release = resolve; });
      }
    });
    const s = h.session;
    h.client.connected = true;
    h.client.connectionStatus = 'connected';
    s.observeStatus('connected');
    const snap = { ...makeSnapshot('session', 'Connected', 'op-attach'), profileRef: 'prof-a:r1' };
    s.observeSnapshot(snap);
    s.observeSnapshot(snap);
    h.nodesCtrl.runLoadGroups();
    await flush();
    assert.deepEqual(reads, ['prof-a:r1']);
    assert.equal(h.nodesCtrl.snapshot().nodeGroups.length, 0);
    assert.ok(!h.calls.some(c => c[0] === 'selectNode'));
    if (mode === 'selected') s.setSelectedProfile('prof-a', makeRouting('Proxy', true));
    else {
      h.setSelectedRef('prof-a:r2');
      s.setSelectedProfile('prof-a', makeRouting('Latest'));
    }
    if (mode === 'changed') s.observeSnapshot({ ...snap, profileRef: 'prof-a:r2' });
    release(mode === 'failed' ? undefined : makeRouting('Proxy', mode !== 'live'));
    await flush();
    if (mode === 'changed') assert.equal(s.activeProfileRouting().globalSelectorTag, 'Latest');
    else if (mode === 'failed') {
      assert.equal(s.activeProfileRouting(), undefined);
      assert.equal(s.snapshot().userErrorText, '', 'the nodes page already owns the routing read error');
      assert.equal(h.nodesCtrl.snapshot().runtimeGroupsState, 'error');
      h.nodesCtrl.runLoadGroups();
      h.nodesCtrl.runLoadGroups();
      assert.deepEqual(reads, ['prof-a:r1', 'prof-a:r1']);
      assert.equal(h.nodesCtrl.snapshot().runtimeGroupsState, 'loading');
      release(makeRouting('Proxy', true));
      await flush();
      assert.equal(h.nodesCtrl.snapshot().runtimeGroupsState, 'loaded');
      assert.equal(h.nodesCtrl.snapshot().nodeGroups.length, 0);
      assert.equal(s.snapshot().userErrorText, '');
    } else {
      assert.equal(s.activeProfileRouting().globalSelectorTag, 'Proxy');
      assert.equal(h.nodesCtrl.snapshot().nodeGroups.length, mode === 'live' ? 1 : 0);
      assert.ok(!h.calls.some(c => c[0] === 'selectNode'));
    }
    s.dispose();
  }

  // On reattach only the running revision can supply routing, even for the same profile id.
  {
    const revisions = new Map([['prof-a:r1', makeRouting('running')]]);
    const h = setupHarness({ resolveProfileRouting: (_id, ref) => revisions.get(ref) });
    h.setSelectedRef('prof-a:r3');
    h.session.setSelectedProfile('prof-a', makeRouting('latest'));
    h.client.connected = true;
    h.client.connectionStatus = 'connected';
    h.session.observeStatus('connected');
    const attached = makeSnapshot('session', 'Connected', 'op-attach');
    h.session.observeSnapshot({ ...attached, profileRef: 'prof-a:r1' });
    assert.equal(h.session.activeProfileRouting().globalSelectorTag, 'running');
    h.session.observeSnapshot({ ...attached, profileRef: 'prof-a:r2' });
    assert.equal(h.session.activeProfileRouting(), undefined);
    h.session.observeSnapshot({ ...attached, profileRef: 'prof-a:r3' });
    assert.equal(h.session.activeProfileRouting().globalSelectorTag, 'latest');
    h.session.dispose();
  }

  // A change of preference with identical effective DNS or VPN scope keeps the running op.
  for (const delta of [{ dnsStrategy: 'ipv4_only' }, { appProxyMode: 'all' }]) {
    const h = setupHarness({ authoritativeStart: true });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    h.client.reloadResult = 'unchanged';
    const next = { ...h.session.currentPolicy(), ...delta };
    await h.session.applyPolicyChange(next, 'dnsStrategy' in delta ? 'dns' : 'apps');
    assert.equal(h.session.getOperationId(), 'op-1');
    assert.deepEqual(h.session.currentPolicy(), next);
    assert.deepEqual(h.persistedPolicies, [next]);
    assert.ok(!h.calls.some(c => ['stop', 'validateProfilePolicy'].includes(c[0])));
    h.session.dispose();
  }

  // An in-flight policy reload applies the requested revision even if selection changes.
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting('A'));
    await h.session.connectVpn();
    h.client.reload = async (op, ref) => {
      h.setSelectedRef('prof-b:r1');
      h.session.setSelectedProfile('prof-b', makeRouting('B'));
      const snapshot = { ...makeSnapshot('session', 'Connected', op), profileRef: ref };
      h.session.observeSnapshot(snapshot);
      return snapshot;
    };
    await h.session.applyPolicyChange({ routingMode: 'rule', dnsStrategy: 'prefer_ipv4', globalOutbound: '' }, 'dns');
    assert.equal(h.session.getSelectedProfileId(), 'prof-b');
    assert.equal(h.session.getRunningProfileRef(), 'prof-a:r1');
    assert.equal(h.session.getRunningProfileId(), 'prof-a');
    assert.equal(h.session.activeProfileRouting().globalSelectorTag, 'A');
    h.session.dispose();
  }

  // Even successful replies belong to the session in which the switch began.
  for (const stage of ['selectNode', 'setMode', 'fallback', 'newSession']) {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    const before = h.persistedPolicies.length;
    let modes = 0;
    let selections = 0;
    h.client.selectNode = async () => {
      selections++;
      if (stage === 'selectNode') await h.session.disconnectVpn();
    };
    h.client.setMode = async () => {
      modes++;
      await h.session.disconnectVpn();
      if (stage === 'fallback') throw new Error('mode_unavailable');
      if (stage === 'newSession') await h.session.connectVpn();
    };
    await h.session.applyPolicyChange({ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'jp-01' }, 'mode');
    assert.equal(selections, 1, stage);
    assert.equal(modes, stage === 'selectNode' ? 0 : 1, stage); // rejects: mode sent after stop
    assert.equal(h.session.snapshot().routingMode, 'rule', stage);
    assert.equal(h.persistedPolicies.length, before, stage);
    assert.equal(h.persistedNodes.length, 0, stage);
    assert.ok(!h.logs.some(l => l.includes('policy.hot_switched')), stage);
    h.session.dispose();
  }

  // A rejected contender never owns the shared group or the busy flag.
  for (const replaced of [false, true]) {
    const gate = Promise.withResolvers();
    const h = setupHarness({ authoritativeStart: true, onSelectNode: () => gate.promise });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const group = h.session.activeProfileRouting().globalSelectorTag;
    const owner = h.session.selectGlobalOutbound('jp-01');
    await flush();
    assert.equal(h.calls.filter(c => c[0] === 'selectNode').length, 1);
    await h.session.changeRoutingMode('direct');
    assert.equal(await h.session.reloadSelectedProfile(), false);
    assert.equal(h.session.snapshot().switchingPolicy, true);
    assert.equal(h.session.isGlobalSelectionBusy(group), true);
    if (replaced) h.client.epoch = 'new-service';
    gate.resolve();
    await owner;
    assert.equal(h.calls.filter(c => c[0] === 'setMode').length, Number(!replaced));
    assert.equal(h.persistedPolicies.length, Number(!replaced));
    assert.equal(h.session.snapshot().switchingPolicy, false);
    assert.equal(h.session.isGlobalSelectionBusy(group), false);
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // Neither a refused edit nor its successful retry owns the last VPN failure.
  {
    let refusal = 'private_user_input';
    const h = setupHarness({ validate: async () => refusal });
    h.session.setSelectedProfile('prof-a', makeRouting());
    h.session.observeServiceEnded(true, makeSnapshot('ending', 'Failed', 'old', 'start_failed'));
    assert.equal(h.session.snapshot().userErrorText, contract.tr('error_core_start'));
    await h.session.changeDnsStrategy('prefer_ipv4');
    assert.equal(h.session.snapshot().dnsStrategy, 'profile');
    assert.equal(h.session.snapshot().userErrorText, contract.tr('error_core_start'));
    assert.deepEqual(h.toasts, [contract.tr('could_not_apply_dns_policy')]);
    assert.ok(!h.logs.join(' ').includes(refusal));
    refusal = '';
    await h.session.changeDnsStrategy('prefer_ipv4');
    assert.equal(h.session.snapshot().dnsStrategy, 'prefer_ipv4');
    assert.equal(h.session.snapshot().userErrorText, contract.tr('error_core_start'));
    assert.equal(h.toasts.length, 1);
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // Even a rejected validation promise must respect a later revision of the same profile.
  {
    const gate = Promise.withResolvers();
    const h = setupHarness({ validate: () => gate.promise });
    h.session.setSelectedProfile('prof-a', makeRouting());
    const pending = h.session.changeDnsStrategy('prefer_ipv4');
    h.setSelectedRef('prof-a:r2');
    gate.reject(new Error('private_user_input'));
    await pending;
    assert.deepEqual(h.toasts, []);
    assert.equal(h.session.snapshot().userErrorText, '');
    assert.equal(h.persistedPolicies.length, 0);
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // Hot failures cannot trigger a read, configuration replacement or restart.
  for (const hotError of ['mode_not_found', 'group_not_found', 'reload_unsupported', 'mode_unavailable']) {
    const h = setupHarness({ authoritativeStart: true });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    h.calls.length = 0;
    h.client.setModeError = new Error(hotError);
    await h.session.changeRoutingMode('direct');
    const actions = h.calls.map(c => c[0]).filter(c => ['validateProfilePolicy', 'setMode', 'reload', 'stop', 'start'].includes(c));
    assert.deepEqual(actions, ['setMode'], hotError);
    assert.equal(h.session.snapshot().userErrorText, '');
    assert.equal(h.toasts.length, 1, hotError);
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // On timeout or EOF the client publishes syncing before the pending write rejects.
  for (const path of ['dns', 'apps', 'mode', 'member', 'partial', 'replaced', 'stop', 'newRef']) {
    const h = setupHarness({ authoritativeStart: true });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const before = h.session.currentPolicy();
    let writes = 0;
    const loseReply = async () => {
      writes++;
      if (path === 'replaced') {
        h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'other'), profileRef: 'prof-a:r1' });
      }
      if (path === 'newRef') h.setSelectedRef('prof-a:r2');
      if (path === 'stop') h.session.runDisconnect();
      h.client.connected = false;
      h.client.connectionStatus = 'syncing';
      h.session.observeStatus('syncing');
      throw new Error('server closed; state unknown');
    };
    h.client.reload = loseReply;
    h.client.setMode = loseReply;
    if (path === 'member') h.client.selectNode = loseReply;
    if (path === 'apps') {
      await h.session.applyPolicyChange({ ...before, appProxyMode: 'all' }, 'apps');
    } else if (path === 'mode' || path === 'stop') {
      await h.session.changeRoutingMode('direct');
    } else if (path === 'partial' || path === 'member') {
      await h.session.selectGlobalOutbound('jp-01');
    } else {
      await h.session.changeDnsStrategy('prefer_ipv4');
    }
    await flush();
    const stale = ['replaced', 'stop', 'newRef'].includes(path);
    const key = path === 'partial' ? 'outbound_changed_mode_unconfirmed' : 'policy_unconfirmed';
    assert.equal(writes, 1, path);
    assert.equal(h.calls.filter(([method]) => method === 'selectNode').length, Number(path === 'partial'), path);
    assert.deepEqual(h.toasts, stale ? [] : [contract.tr(key)], path);
    assert.equal(h.session.snapshot().userErrorText, '', path);
    assert.deepEqual(h.session.currentPolicy(), before, path);
    assert.deepEqual(h.persistedPolicies, [], path);
    assert.deepEqual(h.persistedNodes, [], path);
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // ControlSessionClient rejects malformed acknowledgements before returning the snapshot.
  for (const target of ['dns', 'apps', 'mode', 'outbound']) {
    const h = setupHarness({ authoritativeStart: true });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const invalid = new Error('invalid_response');
    if (target === 'mode') {
      h.client.setModeError = invalid;
      await h.session.changeRoutingMode('direct');
    } else if (target === 'outbound') {
      h.client.selectNodeError = invalid;
      await h.session.selectGlobalOutbound('jp-01');
    } else {
      h.client.reloadError = invalid;
      if (target === 'dns') await h.session.changeDnsStrategy('prefer_ipv4');
      else await h.session.applyPolicyChange({ ...h.session.currentPolicy(), appProxyMode: 'all' }, 'apps');
    }
    assert.deepEqual(h.toasts, [contract.tr('policy_unconfirmed')], target);
    assert.equal(h.session.snapshot().userErrorText, '');
    assert.deepEqual(h.persistedPolicies, []);
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // A shared exit is one user action even when both the mode and the member need saving.
  for (const path of ['mode', 'invalid', 'online', 'offline']) {
    const groups = Object.fromEntries(Array.from({ length: contract.MAX_PREF_GROUPS_PER_PROFILE }, (_, i) => ['old-' + i, 'a']));
    const disk = { ...contract.defaultSessionPreferences(), nodeSelections: { 'prof-a': groups } };
    let generic = 0;
    const store = new contract.SessionPreferencesStore({
      read: async () => JSON.stringify(disk),
      write: async () => { throw Error('disk full'); }
    }, () => generic++);
    await store.load();
    const h = setupHarness({
      authoritativeStart: true,
      persistPolicy: (policy, feedback) => store.updatePolicy(policy, feedback),
      persistNodeSelection: (id, group, node) => store.setNodeSelection(id, group, node, 'caller')
    });
    h.session.setSelectedProfile('prof-a', makeRouting());
    if (path !== 'offline') await h.session.connectVpn();
    await flush();
    generic = 0;
    if (path === 'mode' || path === 'invalid') h.client.setModeError = Error(path === 'mode' ? 'core_error' : 'invalid_response');
    await h.session.selectGlobalOutbound('jp-01');
    await flush();
    const key = path === 'mode' ? 'outbound_unsaved_mode_failed' :
      path === 'invalid' ? 'outbound_unsaved_mode_unconfirmed' : 'settings_save_failed';
    assert.deepEqual(h.toasts, [contract.tr(key)], path);
    assert.equal(generic, 0, path);
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // Both preferences can finish saving after the original edit has lost its owner.
  for (const path of ['stop', 'replacement', 'epoch', 'picker', 'offline-ref', 'offline-start', 'offline', 'online']) {
    let finish;
    const h = setupHarness({
      authoritativeStart: true,
      persistNodeSelection: async () => { throw Error('disk full'); },
      persistPolicy: async (_, feedback) => {
        if (feedback === 'caller') return new Promise(resolve => { finish = resolve; });
      }
    });
    h.session.setSelectedProfile('prof-a', makeRouting());
    if (!path.startsWith('offline')) await h.session.connectVpn();
    await flush();
    await h.session.selectGlobalOutbound('jp-01');
    await flush();
    assert.deepEqual(h.toasts, [], path);
    if (path === 'stop') h.session.runDisconnect();
    if (path === 'replacement') {
      h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'other'), profileRef: 'prof-a:r1' });
    }
    if (path === 'epoch') h.client.epoch = 'other';
    if (path === 'picker' || path === 'offline-ref') h.setSelectedRef('prof-a:r2');
    if (path === 'offline-start') await h.session.connectVpn();
    finish(false);
    await flush();
    const current = ['online', 'picker', 'offline'].includes(path);
    assert.deepEqual(h.toasts, current ? [contract.tr('settings_save_failed')] : [], path);
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // A failed mode RPC cannot roll back a member the service has already accepted.
  for (const failure of ['mode', 'invalid', 'refresh']) {
    const h = setupHarness({ authoritativeStart: true });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const list = h.client.listGroups;
    h.client.listGroups = async (...args) => structuredClone(await list(...args));
    await h.nodesCtrl.loadGroups();
    if (failure === 'refresh') h.client.listGroups = async () => { throw new Error('core_error'); };
    h.client.setModeError = new Error(failure === 'invalid' ? 'invalid_response' : 'core_error');
    await h.session.selectGlobalOutbound('jp-01');
    await flush();
    assert.equal(h.session.snapshot().routingMode, 'rule');
    assert.equal(h.persistedPolicies.length, 0);
    assert.deepEqual(h.persistedNodes, [{ pId: 'prof-a', gId: 'Proxy', nId: 'jp-01' }]);
    assert.equal(h.session.snapshot().userErrorText, '');
    const key = failure === 'invalid' ? 'outbound_changed_mode_unconfirmed' : 'outbound_changed_mode_failed';
    assert.deepEqual(h.toasts, [contract.tr(key)], failure);
    if (failure === 'refresh') {
      assert.equal(h.nodesCtrl.snapshot().runtimeGroupsState, 'error');
      assert.equal(h.nodesCtrl.snapshot().nodeGroups[0].selected, 'jp-01');
      assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
      h.client.listGroups = list;
      h.nodesCtrl.runLoadGroups();
      await flush();
      assert.equal(h.nodesCtrl.snapshot().runtimeGroupsState, 'loaded');
      assert.equal(h.toasts.length, 1);
    }
    assert.equal(h.nodesCtrl.snapshot().nodeGroups[0].selected, 'jp-01');
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    h.client.setModeError = null;
    await h.session.selectGlobalOutbound('jp-01');
    assert.equal(h.session.snapshot().routingMode, 'global');
    assert.equal(h.calls.filter(c => c[0] === 'selectNode').length, 1);
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // Match the two entry points against the same reply and event orders.
  for (const source of ['profile', 'policy']) {
    for (const scenario of ['operationFallback', 'reply', 'event', 'picker', 'epoch', 'revision', 'operation', 'wrongOp',
      'wrongRef', 'wrongState', 'wrongError', 'wrongPhase', 'epochFallback', 'pickerFallback', 'pickerInvalid', 'lateError']) {
      const events = [];
      const h = setupHarness({ authoritativeStart: true, onProcessEvent: (_, kind) => events.push(kind) });
      h.session.setSelectedProfile('prof-a', makeRouting());
      assert.equal(await h.session.connectVpn(), true);
      const targetRef = source === 'profile' ? 'prof-a:r2' : 'prof-a:r1';
      h.setSelectedRef(targetRef);
      h.session.setSelectedProfile('prof-a', makeRouting('Updated'));
      events.length = 0;
      const original = h.session.getOperationId();
      h.client.reload = async (op, ref) => {
        assert.equal(ref, targetRef);
        const reply = { ...makeSnapshot('session', 'Connected', op), profileRef: ref };
        if (scenario.startsWith('picker')) {
          h.setSelectedRef('prof-b:r1');
          h.session.setSelectedProfile('prof-b', makeRouting('Other'));
        }
        if (scenario === 'event' || scenario === 'picker') h.session.observeSnapshot(reply);
        if (scenario.startsWith('epoch')) h.client.epoch = 'replacement';
        if (scenario.startsWith('operation') || scenario === 'lateError') {
          h.session.observeSnapshot({ ...reply, session: { ...reply.session, operationId: 'replacement' }, profileRef: 'prof-a:r1' });
        }
        if (scenario === 'revision') {
          h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', original), profileRef: 'prof-a:r3' });
        }
        if (scenario.endsWith('Fallback')) return 'rebuild';
        if (scenario === 'lateError') throw new Error('core_error');
        if (scenario === 'wrongState') reply.session.state = 'Starting';
        if (scenario === 'wrongError') reply.session.error = 'core_error';
        if (scenario === 'wrongPhase') reply.phase = 'ending';
        if (scenario === 'wrongOp' || scenario === 'pickerInvalid') reply.session.operationId = 'wrong';
        if (scenario === 'wrongRef') reply.profileRef = 'prof-a:r7';
        return reply;
      };
      const ok = ['reply', 'event', 'picker'].includes(scenario);
      const result = source === 'profile' ? await h.session.reloadSelectedProfile() :
        await h.session.changeDnsStrategy('prefer_ipv4');
      const label = source + '/' + scenario;
      assert.equal(h.calls.some(c => c[0] === 'stop'), false, label);
      assert.equal(h.persistedPolicies.length, Number(ok), label); // rejects: reload trusts replaced session
      if (source === 'profile') assert.equal(result, ok, label);
      assert.equal(h.session.getRunningProfileRef(), ok ? targetRef : scenario === 'revision' ? 'prof-a:r3' : 'prof-a:r1', label);
      const expectedEvents = ok ? ['reload', 'reloaded'] :
        scenario.startsWith('wrong') || scenario === 'pickerInvalid' ? ['reload', 'reload_failed'] : ['reload'];
      assert.deepEqual(events, expectedEvents, label); // rejects: late rejection triggers reconnect
      assert.equal(h.session.snapshot().userErrorText, '', label);
      assert.deepEqual(h.toasts, source !== 'profile' && scenario.startsWith('wrong') ?
        [contract.tr('policy_unconfirmed')] : [], label);
      h.nodesCtrl.dispose();
      h.session.dispose();
    }
  }

  // A late reply cannot turn a stopped attempt back into a connected one.
  for (const [source, lateError] of [['policy', ''], ['profile', ''], ['policy', 'tunnel_plan_changed'],
    ['profile', 'reload_unsupported'], ['policy', 'core_error'], ['profile', 'core_error']]) {
    const events = [];
    const h = setupHarness({ onProcessEvent: (a, kind) => events.push([a, kind]) });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    h.client.reload = async op => {
      assert.equal(await h.session.disconnectVpn(), true);
      if (lateError) throw new Error(lateError);
      return makeSnapshot('session', 'Connected', op);
    };
    if (source === 'profile') {
      assert.equal(await h.session.reloadSelectedProfile(), false);
    } else {
      await h.session.applyPolicyChange({ routingMode: 'rule', dnsStrategy: 'prefer_ipv4', globalOutbound: '' }, 'dns');
    }
    assert.equal(h.calls.filter(c => c[0] === 'start').length, 1);
    assert.deepEqual(events.slice(-3), [[1, 'reload'], [1, 'stop'], [1, 'stopped']]);
    assert.equal(h.session.snapshot().runningProfileId, '');
    assert.equal(h.session.snapshot().dnsStrategy, 'profile');
    h.session.dispose();
  }
  {
    const events = [];
    const h = setupHarness({
      onProcessEvent: (a, kind) => events.push([a, kind]),
      startVpnExtension: async (a, session) => {
        session.handleAuthResult(a, a !== 1);
        if (a === 1) throw new Error('synthetic');
      }
    });
    h.session.setSelectedProfile('prof-a', makeRouting());
    assert.equal(await h.session.connectVpn(), false);
    assert.equal(await h.session.connectVpn(), true);
    const retry = events.at(-1)[0];
    assert.notEqual(retry, 1);
    assert.deepEqual(events.filter(([a]) => a === 1).map(e => e[1]), ['requested', 'extension_requested', 'denied']);
    h.session.handleAuthResult(1, false);
    h.session.handleAuthResult(1, true);
    assert.equal(h.calls.some(([name]) => name === 'stop'), false);
    assert.equal(h.session.snapshot().homeErrorKind, '');
    h.session.observeStatus('syncing');
    h.session.observeStatus('connected');
    assert.equal(await h.session.reloadSelectedProfile(), true);
    h.session.observeServiceEnded(true, makeSnapshot('session', 'Connected', 'obsolete'));
    assert.deepEqual(events.at(-1), [0, 'interrupted']);
    h.session.observeServiceEnded(true, makeSnapshot('session', 'Connected', 'op-2'));
    assert.deepEqual(events.filter(([a]) => a === retry).map(e => e[1]), ['requested', 'extension_requested',
      'granted', 'channel', 'starting', 'connected', 'lost', 'restored', 'reload', 'reloaded', 'interrupted']);
    h.session.dispose();
  }
  {
    const events = [];
    const h = setupHarness({ onProcessEvent: (a, kind) => events.push([a, kind]) });
    h.client.start = async op => makeSnapshot('session', 'Starting', op);
    assert.equal(await h.session.connectVpn(), true);
    h.session.observeSnapshot(makeSnapshot('session', 'Connected', 'wrong'));
    assert.deepEqual(events.at(-1), [1, 'starting']);
    h.session.observeSnapshot(makeSnapshot('session', 'Connected', 'op-1'));
    h.client.stopResult = { ended: false };
    assert.equal(await h.session.disconnectVpn(), false);
    h.client.stopResult = { ended: true };
    assert.equal(await h.session.disconnectVpn(), true);
    assert.deepEqual(events.slice(-5).map(e => e[1]), ['connected', 'stop', 'unconfirmed', 'stop', 'stopped']);
    h.session.dispose();
  }
  {
    const events = [];
    const h = setupHarness({
      onProcessEvent: (a, kind) => events.push([a, kind]),
      startVpnExtension: async (a, session) => { await session.disconnectVpn(); }
    });
    assert.equal(await h.session.connectVpn(), false);
    h.session.handleAuthResult(1, false);
    assert.deepEqual(events.slice(-2), [[1, 'cancel'], [1, 'cancelled']]);
    h.session.dispose();
  }
  {
    const h = setupHarness({
      startVpnExtension: async (a, session) => { await session.disconnectVpn(); }
    });
    await h.session.connectVpn();
    const before = h.calls.filter(([name]) => name === 'stop').length;
    h.session.handleAuthResult(1, true);
    assert.equal(h.calls.filter(([name]) => name === 'stop').length, before + 1);
    h.session.dispose();
  }

  // 1. R3 + R4 full chain: connect A -> select B -> online node selection persists to A only -> reconnect switches to B
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    assert.equal(await h.session.connectVpn(), true);
    assert.equal(h.session.snapshot().runningProfileId, 'prof-a');

    // Select prof-b while prof-a stays running.
    h.session.setSelectedProfile('prof-b', makeRouting());
    h.setSelectedRef('prof-b:r1');
    assert.equal(h.session.snapshot().selectedProfileId, 'prof-b');
    assert.equal(h.session.snapshot().runningProfileId, 'prof-a');

    // Online node selection on Proxy group persists to prof-a (running), NOT prof-b (selected).
    assert.equal(h.nodesCtrl.snapshot().memberTypeMap.Proxy, 'selector');
    assert.equal(h.nodesCtrl.snapshot().memberTypeMap['jp-01'], 'vless');
    await h.nodesCtrl.selectNode('Proxy', 'jp-01');
    assert.deepEqual(h.persistedNodes, [{ pId: 'prof-a', gId: 'Proxy', nId: 'jp-01' }]);
    assert.equal(h.nodesCtrl.snapshot().nodeGroups[0].selected, 'jp-01');
    assert.deepEqual(h.toasts, []);

    // Reconnect button reloads prof-b in-session when reload is supported.
    h.session.runReconnect();
    await new Promise((r) => setTimeout(r, 20));
    const reloadIdx = h.calls.findIndex((c) => c[0] === 'reload' && c[2] === 'prof-b:r1');
    assert.ok(reloadIdx >= 0);
    assert.equal(h.calls.filter((c) => c[0] === 'stop').length, 0);
    assert.equal(h.session.snapshot().runningProfileId, 'prof-b');
    assert.equal(h.session.snapshot().connectBusy, false);
  }

  // 2. R4 mid-flight identity change skips persistence
  {
    let h;
    h = setupHarness({
      onSelectNode: async () => {
        h.session.observeServiceEnded(false, makeSnapshot('ending', 'Idle', 'op-1'));
      }
    });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await h.nodesCtrl.selectNode('Proxy', 'jp-01');
    assert.equal(h.persistedNodes.length, 0);
  }

  // Explicit choices supersede a saved member. Settings edits preserve it.
  for (const source of ['home', 'nodes', 'settings']) {
    const stages = source === 'settings' ? ['read', 'write'] : ['read', 'write', 'failed', 'stop', 'revision', 'reload'];
    for (const stage of stages) {
      if (source === 'home' && stage === 'reload') continue;
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const h = setupHarness({
        authoritativeStart: true, savedSelections: { 'prof-a': { Proxy: 'jp-01', Media: 'jp-01' } },
        onSelectNode: async (group, member) => {
          if (stage !== 'read' && group === 'Proxy' && member === 'jp-01') {
            await gate;
            if (stage === 'failed') throw new Error('core_error');
          }
        }
      });
      const group = h.client.groupsPages[0].groups[0];
      h.client.groupsPages[0].groups.push({ ...group, id: 'Media' });
      const list = h.client.listGroups;
      let reads = 0;
      h.client.listGroups = async (...args) => {
        const page = structuredClone(await list(...args));
        if (++reads === 2 && stage === 'read') await gate;
        return page;
      };
      h.session.setSelectedProfile('prof-a', makeRouting());
      await h.session.connectVpn();
      await flush();
      assert.equal(reads, 2);
      if (source === 'settings') {
        h.client.reloadResult = 'unchanged';
        const change = h.session.applyPolicyChange({ ...h.session.currentPolicy(), appProxyMode: 'all' }, 'apps');
        await flush();
        assert.equal(h.calls.some(c => c[0] === 'reload'), false, stage);
        h.nodesCtrl.runSelectNode('Proxy', 'hk-01');
        assert.equal(h.toasts.at(-1), contract.tr('node_operation_pending'));
        release();
        await change;
        assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
        assert.equal(h.persistedPolicies[0].appProxyMode, 'all');
        assert.equal(h.session.isGlobalSelectionBusy('Proxy'), false);
        h.session.dispose();
        h.nodesCtrl.dispose();
        continue;
      }
      const user = source === 'home' ? h.session.selectGlobalOutbound('hk-01') :
        h.nodesCtrl.runSelectNode('Proxy', 'hk-01');
      await flush();
      const writes = () => h.calls.filter(c => c[0] === 'selectNode' && c[1] === 'Proxy').map(c => c[2]);
      if (stage !== 'read') {
        const sent = h.calls.filter(c => c[0] === 'selectNode' || c[0] === 'setMode');
        assert.deepEqual(sent, [['selectNode', 'Proxy', 'jp-01']]); // rejects: user races replay in flight
      }
      const pendingReload = Promise.withResolvers();
      let reload;
      if (stage === 'reload') {
        h.client.reload = () => {
          h.calls.push(['reload']);
          return pendingReload.promise;
        };
        reload = h.session.reloadSelectedProfile();
        await flush();
        assert.equal(h.session.isGlobalSelectionBusy('Proxy'), true);
        assert.equal(h.calls.some(c => c[0] === 'reload'), false);
      }
      if (stage === 'stop') assert.equal(await h.session.disconnectVpn(), true);
      if (stage === 'revision') {
        h.setSelectedRef('prof-a:r2');
        h.client.groupsPages = structuredClone(h.client.groupsPages);
        h.session.observeSnapshot({
          ...makeSnapshot('session', 'Connected', h.session.getOperationId()), profileRef: 'prof-a:r2'
        });
      }
      release();
      await user;
      await flush();
      assert.equal(h.session.isGlobalSelectionBusy('Proxy'), false);
      assert.equal(h.nodesCtrl.snapshot().nodesBusy, false);
      if (stage === 'reload') {
        assert.equal(h.session.canSelectNode(), false);
        assert.equal(h.calls.some(c => c[0] === 'reload'), true);
        assert.deepEqual(h.persistedNodes.map(node => node.nId), ['hk-01']);
        pendingReload.reject(new Error('rejected'));
        assert.equal(await reload, false);
      }
      if (stage === 'stop' || stage === 'revision') {
        assert.deepEqual(writes(), ['jp-01'], source + '/' + stage);
        assert.deepEqual(h.persistedNodes, []);
        assert.deepEqual(h.persistedPolicies, []);
        h.nodesCtrl.dispose();
        h.session.dispose();
        continue;
      }
      assert.equal(group.selected, 'hk-01', source + '/' + stage); // rejects: replay overwrites a newer choice
      assert.equal(h.session.snapshot().globalOutbound, 'hk-01');
      assert.equal(h.nodesCtrl.snapshot().nodeGroups[0].selected, 'hk-01');
      assert.equal(h.client.groupsPages[0].groups[1].selected, 'jp-01', 'independent groups still replay');
      const expectedWrites = stage === 'read' ? [] : ['jp-01'];
      if (stage === 'write' || source === 'nodes') expectedWrites.push('hk-01');
      assert.deepEqual(writes(), expectedWrites);
      h.nodesCtrl.dispose();
      h.session.dispose();
    }
  }

  // The adapter declares write capability independently of its type label.
  for (const selectable of [false, true]) {
    const h = setupHarness({ authoritativeStart: true, savedSelections: { 'prof-a': { Proxy: 'jp-01' } } });
    const group = h.client.groupsPages[0].groups[0];
    group.selectable = selectable;
    group.type = selectable ? 'manual' : 'selector';
    const caps = makeRouting();
    const saved = { Proxy: 'jp-01' };
    const preselection = contract.savedSharedMember(caps, [group], saved);
    assert.equal(preselection, selectable ? 'jp-01' : '');
    assert.equal(contract.savedSharedMember(makeRouting('Proxy', true), [group], saved), '');
    h.session.setSelectedProfile('prof-a', caps, preselection);
    h.nodesCtrl.projectOfflineGroups([group], caps, saved);
    const expected = selectable ? 'jp-01' : 'hk-01';
    assert.equal(h.nodesCtrl.snapshot().offlineNodeGroups[0].selected, expected);
    await h.session.connectVpn();
    await flush();
    assert.equal(group.selected, expected);
    assert.equal(h.session.snapshot().globalOutbound, expected);
    assert.equal(h.calls.filter(c => c[0] === 'selectNode').length, Number(selectable));
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // The initial list predates Proxy's write, even while Media is still pending.
  {
    let releaseRead, releaseMedia;
    const read = new Promise(resolve => { releaseRead = resolve; });
    const media = new Promise(resolve => { releaseMedia = resolve; });
    const h = setupHarness({
      authoritativeStart: true, savedSelections: { 'prof-a': { Proxy: 'jp-01', Media: 'jp-01' } },
      onSelectNode: async group => { if (group === 'Media') await media; }
    });
    const groups = h.client.groupsPages[0].groups;
    groups.push({ ...groups[0], id: 'Media' });
    let reads = 0;
    const list = h.client.listGroups;
    h.client.listGroups = async (...args) => {
      const page = structuredClone(await list(...args));
      if (++reads === 1) await read;
      return page;
    };
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    releaseRead();
    await flush();
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01'); // rejects: stale read during replay
    await h.session.selectGlobalOutbound('hk-01');
    releaseMedia();
    await flush();
    assert.equal(groups[0].selected, 'hk-01');
    assert.equal(h.session.snapshot().globalOutbound, 'hk-01');
    assert.equal(h.nodesCtrl.snapshot().nodeGroups[1].selected, 'jp-01');
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // A previous session's revision cannot authorize replay on a partial replacement.
  {
    const h = setupHarness({ savedSelections: { 'prof-a': { Media: 'jp-01' } } });
    const groups = h.client.groupsPages[0].groups;
    groups.push({ ...groups[0], id: 'Media' });
    h.session.setSelectedProfile('prof-a', makeRouting());
    h.client.connected = true;
    h.session.observeStatus('connected');
    h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'old'), profileRef: 'prof-a:r1' });
    await flush();
    assert.equal(groups[1].selected, 'jp-01');
    groups[1].selected = 'hk-01';
    h.calls.length = 0;
    const next = makeSnapshot('session', 'Connected', 'new');
    h.session.observeSnapshot(next);
    await flush();
    assert.equal(groups[1].selected, 'hk-01'); // rejects: replay uses previous revision
    h.setSelectedRef('prof-a:r2');
    h.session.observeSnapshot({ ...next, profileRef: 'prof-a:r2' });
    await flush();
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode'), [['selectNode', 'Media', 'jp-01']]);
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // A partial attachment cannot consume the one replay for this operation.
  for (const mode of ['rule', 'direct', 'global']) {
    const h = setupHarness({ savedSelections: { 'prof-a': { Proxy: 'jp-01', Media: 'jp-01' } } });
    const groups = h.client.groupsPages[0].groups;
    groups.push({ ...groups[0], id: 'Media' });
    h.session.setSelectedProfile('prof-a', makeRouting());
    h.client.connected = true;
    h.session.observeStatus('connected');
    const snap = makeSnapshot('session', 'Connected', 'attached');
    h.session.observeSnapshot(snap);
    await flush();
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode'), []);
    const complete = { ...snap, profileRef: 'prof-a:r1',
      policy: { routingMode: mode, globalOutbound: '', dnsStrategy: 'profile' } };
    h.session.observeSnapshot(complete);
    await flush();
    h.session.observeSnapshot(complete);
    await flush();
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode'), [['selectNode', 'Media', 'jp-01']], mode);
    assert.equal(h.session.snapshot().globalOutbound, 'hk-01');
    h.nodesCtrl.dispose();
    h.session.dispose();
  }

  // A proactive reload owns the new selection even if the UI originally attached.
  for (const attached of [false, true]) {
    for (const mode of ['rule', 'direct', 'global']) {
      for (const early of [false, true]) {
        const h = setupHarness({ authoritativeStart: true, savedSelections: { 'prof-b': { Proxy: 'jp-01' } } });
        const s = h.session;
        const policy = { routingMode: mode, dnsStrategy: 'profile', globalOutbound: mode === 'global' ? 'hk-01' : '' };
        s.applyLoadedPolicy(policy);
        s.setSelectedProfile('prof-a', makeRouting(), 'hk-01');
        if (attached) {
          h.client.connected = true;
          h.client.connectionStatus = 'connected';
          s.observeStatus('connected');
          s.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'prior'), profileRef: 'prof-a:r1', policy });
        } else {
          assert.equal(await s.connectVpn(), true);
        }
        h.setSelectedRef('prof-b:r1');
        s.setSelectedProfile('prof-b', makeRouting(), 'jp-01');
        let updated;
        h.client.reload = async (op, ref, next) => {
          updated = { ...makeSnapshot('session', 'Connected', op), profileRef: ref, policy: next };
          if (early) s.observeSnapshot(updated);
          return updated;
        };
        assert.equal(await s.reloadSelectedProfile(), true);
        s.observeSnapshot(updated);
        s.observeSnapshot(updated);
        await new Promise(resolve => setImmediate(resolve));
        const writes = h.calls.filter(c => c[0] === 'selectNode');
        assert.deepEqual(writes, mode === 'global' ? [] : [['selectNode', 'Proxy', 'jp-01']], // rejects: skip local reload replay
          JSON.stringify({ attached, mode, early }));
        s.dispose();
        h.nodesCtrl.dispose();
      }
    }
  }

  // A real selector owns its selection, even when the attached policy has no outbound.
  {
    const h = setupHarness({ savedSelections: { 'prof-a': { renamed: 'hk-01' } } });
    const group = h.client.groupsPages[0].groups[0];
    group.id = 'renamed';
    group.selected = 'jp-01';
    h.session.setSelectedProfile('prof-a', makeRouting(group.id));
    h.client.connected = true;
    h.session.observeStatus('connected');
    const snap = {
      ...makeSnapshot('session', 'Connected', 'op-native'),
      profileRef: 'prof-a:r1',
      policy: { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' }
    };
    h.session.observeSnapshot(snap);
    await new Promise(r => setImmediate(r));
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    h.session.observeSnapshot(snap);
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    await h.session.applyPolicyChange({ ...snap.policy, routingMode: 'rule' }, 'mode');
    await h.session.applyPolicyChange(snap.policy, 'mode');
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode'), []);
    await h.session.applyPolicyChange({ ...snap.policy, globalOutbound: 'hk-01' }, 'mode');
    assert.equal(h.session.snapshot().globalOutbound, 'hk-01');
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode'), [['selectNode', 'renamed', 'hk-01']]);
    await h.nodesCtrl.selectNode('renamed', 'jp-01');
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    h.session.observeSnapshot(snap);
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
  }

  // Stop wins even when validation or an IPC reply is outstanding.
  for (const stage of ['selectNode', 'setMode']) {
    let release;
    const hold = () => new Promise(resolve => { release = resolve; });
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    h.client[stage] = hold;
    const pending = h.session.selectGlobalOutbound('jp-01');
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(release, stage);
    assert.equal(h.session.snapshot().switchingPolicy, true, stage);
    assert.equal(h.session.canStopUi(), true, 'H02 stop unavailable during ' + stage);
    h.session.runDisconnect();
    h.session.runDisconnect();
    assert.equal(h.calls.filter(c => c[0] === 'stop').length, 1);
    release('');
    await pending;
    assert.equal(h.session.snapshot().routingMode, 'rule');
    assert.equal(h.session.snapshot().switchingPolicy, false);
    assert.equal(h.session.isSessionConnected(), false);
    assert.equal(h.calls.filter(c => c[0] === 'stop').length, 1, stage);
    assert.equal(h.persistedNodes.length, 0, stage);
    assert.equal(h.persistedPolicies.length, 0);
    assert.equal(h.calls.filter(c => c[0] === 'start').length, 1);
    h.session.dispose();
  }

  // Hot switches and offline edits lock commands, but must not dim unrelated controls.
  for (const connected of [false, true]) {
    let release;
    const h = setupHarness({ validate: () => new Promise(resolve => { release = resolve; }) });
    const s = h.session;
    s.setSelectedProfile('prof-a', makeRouting('Proxy', false));
    if (connected) {
      await s.connectVpn();
      h.client.setMode = () => new Promise(resolve => { release = resolve; });
    }
    const pending = s.applyPolicyChange({ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' }, 'mode');
    assert.equal(s.snapshot().switchingPolicy, true);
    assert.equal(s.snapshot().policyRestarting, false);
    assert.equal(s.canStartUi(true, true), false);
    assert.equal(s.canStopUi(), connected);
    assert.equal(s.showStartEnabled(true, true), !connected);
    await s.applyPolicyChange({ routingMode: 'direct', dnsStrategy: 'profile', globalOutbound: '' }, 'mode');
    release('');
    await pending;
    assert.equal(s.snapshot().routingMode, 'global');
    assert.equal(s.snapshot().switchingPolicy, false);
    assert.equal(s.canStartUi(true, true), !connected);
    assert.equal(s.canStopUi(), connected);
    h.session.dispose();
  }

  // Only the app-owned selector needs its static default reasserted on mode entry.
  for (const tag of ['Proxy', '__pp_global__', '']) {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting(tag, tag === '__pp_global__'));
    await h.session.connectVpn();
    const before = h.calls.length;
    await h.session.changeRoutingMode('global');
    const actions = h.calls.slice(before).filter(c => ['selectNode', 'setMode'].includes(c[0]));
    assert.deepEqual(actions, tag === '__pp_global__' ? [['selectNode', tag, 'hk-01'], ['setMode', 'global']] : [['setMode', 'global']]);
  }

  // Reapplying global mode must compare the dedicated selector with its confirmed member.
  {
    const h = setupHarness({ authoritativeStart: true });
    h.session.setSelectedProfile('prof-a', makeRouting('Private', true));
    await h.session.connectVpn();
    await h.session.selectGlobalOutbound('jp-01');
    await h.session.changeRoutingMode('global');
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode'), [['selectNode', 'Private', 'jp-01']]);
    h.session.dispose();
  }

  // 3. Hot-switch rule -> global without VPN restart, and no fallback on mode_unavailable
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    const stopsBefore = h.calls.filter((c) => c[0] === 'stop').length;

    await h.session.applyPolicyChange({ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'jp-01' }, 'mode');
    assert.equal(h.calls.filter((c) => c[0] === 'stop').length, stopsBefore);
    assert.equal(h.session.snapshot().routingMode, 'global');
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    assert.equal(h.persistedPolicies.length, 1);

    h.client.setModeError = new Error('mode_unavailable');
    await h.session.changeRoutingMode('direct');
    assert.equal(h.calls.filter((c) => c[0] === 'stop').length, stopsBefore);
    assert.equal(h.calls.filter((c) => c[0] === 'reload').length, 0);
    assert.equal(h.session.snapshot().routingMode, 'global');
    h.client.reloadError = null;
  }

  // 4. A closed socket leaves stop unconfirmed. Only another user action may send it again.
  {
    const h = setupHarness({
      startVpnExtension: async () => {
        const err = new Error('conflict');
        err.code = 2203002;
        throw err;
      }
    });
    h.session.setSelectedProfile('prof-a', makeRouting());
    assert.equal(await h.session.connectVpn(), false);
    assert.equal(h.session.snapshot().homeErrorKind, 'vpn_conflict');

    h.client.stopErrors = [new Error('server closed')];
    assert.equal(await h.session.disconnectVpn(), false);
    assert.equal(h.calls.filter((c) => c[0] === 'stop').length, 1);
    assert.equal(await h.session.disconnectVpn(), true);
    assert.equal(h.calls.filter((c) => c[0] === 'stop').length, 2);

    h.session.observeServiceEnded(true, makeSnapshot('ending', 'Idle', 'op-1', 'core_crash', 'crash'));
    // stopRequestedByUser was true from disconnectVpn, so abnormal flag is suppressed after user stop.
    assert.equal(h.unexpectedLogs.length, 0);
  }

  // The selected revision moves before the asynchronous body read replaces the tiles.
  for (const ref of ['prof-b:r1', 'prof-a:r2']) {
    const h = setupHarness();
    const groups = h.client.groupsPages[0].groups;
    h.session.setSelectedProfile('prof-a', makeRouting());
    h.nodesCtrl.projectOfflineGroups(groups, makeRouting(), {});
    h.setSelectedRef(ref);
    const id = ref.split(':')[0];
    h.session.setSelectedProfile(id, makeRouting());
    h.nodesCtrl.runSelectNode('Proxy', 'jp-01');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(h.persistedNodes, []);
    assert.equal(h.nodesCtrl.snapshot().offlineNodeGroups[0].selected, groups[0].selected);
    h.nodesCtrl.projectOfflineGroups(groups, makeRouting(), {});
    await h.nodesCtrl.selectNode('Proxy', 'jp-01');
    assert.deepEqual(h.persistedNodes, [{ pId: id, gId: 'Proxy', nId: 'jp-01' }]);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // 5. UiNodesController offline pre-selection, probe filtering of block/dns, and cancelProbe
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    h.nodesCtrl.projectOfflineGroups(h.client.groupsPages[0].groups, makeRouting(), {});
    assert.equal(h.nodesCtrl.snapshot().memberTypeMap.Proxy, 'selector');
    assert.equal(h.nodesCtrl.snapshot().memberTypeMap['jp-01'], 'vless');
    await h.nodesCtrl.selectNode('Proxy', 'jp-01');
    assert.deepEqual(h.persistedNodes, [{ pId: 'prof-a', gId: 'Proxy', nId: 'jp-01' }]);
    assert.equal(h.nodesCtrl.snapshot().offlineNodeGroups[0].selected, 'jp-01');
    assert.deepEqual(h.toasts, []);

    await h.session.connectVpn();
    await h.nodesCtrl.probeGroup(h.client.groupsPages[0].groups[0], 'https://www.gstatic.com/generate_204');
    assert.equal(h.nodesCtrl.snapshot().nodeLatencyMap['block-out'].status, 'unsupported');
    assert.equal(h.nodesCtrl.snapshot().nodeLatencyMap['hk-01'].status, 'ok');
    assert.deepEqual(h.toasts, []);
  }

  // A read failure is inline. A successful empty response clears it, including on first load.
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    h.client.listGroups = async () => { throw Error('private-read-detail'); };
    await h.session.connectVpn();
    await flush();
    const nodes = h.nodesCtrl;
    assert.equal(nodes.snapshot().runtimeGroupsState, 'error');
    assert.deepEqual(nodes.snapshot().nodeGroups, []);
    h.client.listGroups = async () => ({ groups: [], hasMore: false, nextOffset: 0 });
    nodes.runLoadGroups();
    await flush();
    assert.equal(nodes.snapshot().runtimeGroupsState, 'loaded');
    assert.deepEqual(nodes.snapshot().nodeGroups, []);
    assert.deepEqual(h.toasts, []);
    h.session.dispose();
    nodes.dispose();
  }

  // A confirmed write outside Nodes must also survive a failed refresh. A list
  // captured by an earlier probe must not restore its old selector afterwards.
  for (const source of ['home', 'replay', 'home-during-probe-read']) {
    const savedSelections = {};
    const h = setupHarness({ savedSelections });
    const nodes = h.nodesCtrl;
    h.client.listGroups = async () => {
      const page = structuredClone(h.client.groupsPages[0]);
      if (page.groups[0].selected === 'jp-01') throw Error('refresh failed');
      return page;
    };
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const before = nodes.snapshot().nodeGroups[0];
    let release;
    if (source === 'home-during-probe-read') {
      const list = h.client.listGroups;
      h.client.listGroups = async () => {
        h.client.listGroups = list;
        const page = await list();
        return new Promise(resolve => { release = () => resolve(page); });
      };
      nodes.runProbeGroup(before, 'https://example.org/');
      await flush();
      assert.equal(typeof release, 'function');
    }
    if (source === 'replay') {
      savedSelections['prof-a'] = { Proxy: 'jp-01' };
      await nodes.replaySavedSelections(h.session.getOperationId(), 'prof-a', 'prof-a:r1', h.client.epoch, '');
    } else {
      await h.session.selectGlobalOutbound('jp-01');
    }
    release?.();
    await flush();
    assert.equal(h.calls.filter(c => c[0] === 'selectNode').length, 1, source);
    assert.equal(before.selected, 'hk-01', source);
    assert.equal(nodes.snapshot().runtimeGroupsState, 'error', source);
    assert.equal(nodes.snapshot().nodeGroups[0].selected, 'jp-01', source);
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01', source);
    assert.deepEqual(h.toasts, []);
    nodes.dispose();
    h.session.dispose();
  }

  // The command and its follow-up list read have separate outcomes.
  for (const action of ['select', 'unsaved', 'probe']) {
    const h = setupHarness({ onPersistNode: async () => { if (action === 'unsaved') throw Error('write'); } });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const nodes = h.nodesCtrl;
    const before = nodes.snapshot();
    const list = h.client.listGroups;
    // Do not let the fake RPC mutate an object already published to the UI.
    h.client.groupsPages = structuredClone(h.client.groupsPages);
    h.client.listGroups = async () => { throw Error('private-read-detail'); };
    if (action === 'probe') {
      nodes.runProbeGroup(before.nodeGroups[0], 'https://example.org/');
    } else {
      nodes.runSelectNode('Proxy', 'jp-01');
    }
    await flush();
    const stale = nodes.snapshot();
    assert.equal(stale.runtimeGroupsState, 'error');
    assert.equal(before.nodeGroups[0].selected, 'hk-01');
    assert.equal(stale.nodeGroups[0].selected, action === 'probe' ? 'hk-01' : 'jp-01');
    assert.deepEqual(stale.expandedGroupIds, before.expandedGroupIds);
    if (action === 'probe') assert.equal(stale.nodeLatencyMap['hk-01'].delayMs, 38);
    const expected = action === 'unsaved' ? [contract.tr('node_not_saved')] : [];
    assert.deepEqual(h.toasts, expected);
    nodes.runLoadGroups();
    assert.equal(nodes.snapshot().nodeGroups, stale.nodeGroups);
    await flush();
    assert.equal(nodes.snapshot().nodeGroups, stale.nodeGroups);
    h.client.listGroups = list;
    nodes.runLoadGroups();
    await flush();
    assert.equal(nodes.snapshot().runtimeGroupsState, 'loaded');
    assert.deepEqual(h.toasts, expected);
    h.session.dispose();
    nodes.dispose();
  }

  {
    const h = setupHarness({ onPersistNode: async () => { throw Error('write'); } });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    h.client.listGroups = async () => {
      h.session.observeStatus('syncing');
      throw Error('disconnected');
    };
    await h.nodesCtrl.selectNode('Proxy', 'jp-01');
    assert.deepEqual(h.toasts, [contract.tr('node_not_saved')]);
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // A new probe can reach the same outlet directly or through its group.
  for (const [first, retry, code] of [['hk-01', 'Proxy', 'timeout'], ['Proxy', 'hk-01', 'probe_failed']]) {
    const h = setupHarness();
    const groups = h.client.groupsPages[0].groups;
    const [hk, jp] = groups[0].members;
    groups[0].members = [hk];
    groups.push({ ...groups[0], id: 'Other', selected: jp.id, members: [jp] });
    groups.push({ id: 'Root', type: 'selector', selectable: true, selected: 'Proxy',
      members: [{ id: 'Proxy', type: 'selector', delayMs: 42 }] });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const group = id => groups.find(item => item.selected === id);
    const visible = () => filteredNodeMembers(group(first), '', 'hide_timeout', h.nodesCtrl.snapshot().nodeLatencyMap)
      .some(member => member.id === first);
    const probe = async (id, delayMs, failure = code) => {
      h.client.probePage = { results: [{ id, ok: delayMs !== null, delayMs, errorCode: delayMs === null ? failure : '' }] };
      await h.nodesCtrl.probeGroup(group(id), 'https://example.org/');
    };
    await probe(first, null);
    assert.equal(visible(), false, 'cached delay does not erase this failure');
    await probe('jp-01', 25);
    assert.equal(visible(), false, 'another outlet cannot clear the failure');
    await probe(retry, 25);
    assert.equal(visible(), true, first);
    assert.equal(h.nodesCtrl.snapshot().nodeLatencyMap[first].delayMs, 25);
    assert.deepEqual(h.toasts, [contract.tr('probe_result', ['0', '1'])]);

    // Resolution failures and cancellation are specific to the original request.
    for (const reason of ['not_found', 'cancelled']) {
      await probe(first, null, reason);
      await probe(retry, 31);
      assert.equal(h.nodesCtrl.snapshot().nodeLatencyMap[first].errorCode, reason);
    }

    // Testing both in one round must preserve each actual measurement and the summary.
    groups.push({ ...groups[2], id: 'Both', members: [hk, ...groups[2].members] });
    await h.nodesCtrl.loadGroups();
    h.client.probePage = { results: [
      { id: first, ok: false, delayMs: null, errorCode: code },
      { id: retry, ok: true, delayMs: 31, errorCode: '' }
    ] };
    await h.nodesCtrl.probeGroup(groups[3], 'https://example.org/');
    assert.equal(visible(), false);
    assert.equal(h.nodesCtrl.snapshot().nodeLatencyMap[retry].delayMs, 31);
    assert.equal(h.toasts.at(-1), contract.tr('probe_result', ['1', '2']));
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  for (const path of ['select', 'reload', 'concurrent']) {
    const h = setupHarness();
    const selector = (id, selected) => ({
      id, type: 'selector', selectable: true, selected, members: [{ id: selected, type: 'selector', delayMs: 42 }]
    });
    h.client.groupsPages[0].groups.push(selector('Parent', 'Proxy'), selector('Root', 'Parent'));
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const nodes = h.nodesCtrl;
    const groups = nodes.snapshot().nodeGroups;
    const timedOut = { results: [{ id: 'Parent', ok: false, delayMs: null, errorCode: 'timeout' }] };
    h.client.probePage = timedOut;
    await nodes.probeGroup(groups[2], 'https://example.org/');
    assert.equal(nodes.snapshot().nodeLatencyMap.Parent.status, 'timeout', 'same target keeps the failure');
    const next = structuredClone(groups);
    h.client.groupsPages[0].groups = next;
    next[2].members[0].delayMs = path === 'select' ? 34 : null;
    if (path === 'select') {
      await nodes.selectNode('Proxy', 'jp-01');
      assert.equal(nodes.snapshot().nodeLatencyMap.Parent.delayMs, 34);
    } else {
      next[0].selected = 'jp-01';
      if (path === 'reload') {
        nodes.runLoadGroups();
        await flush();
      } else {
        let finish;
        h.client.probeNodes = () => new Promise(resolve => { finish = resolve; });
        const probe = nodes.probeGroup(groups[2], 'https://example.org/');
        await flush();
        nodes.reflectSelection('Proxy', 'jp-01', true);
        finish(timedOut);
        await probe;
        assert.deepEqual(h.toasts, [contract.tr('probe_result', ['0', '1'])], 'no stale probe summary');
      }
      assert.equal(nodes.snapshot().nodeLatencyMap.Parent.status, 'unprobed', path);
    }
    assert.equal(nodes.snapshot().nodeLatencyMap['hk-01'].delayMs, 42);
    h.session.dispose();
    nodes.dispose();
  }

  for (const [code, key] of [['node_not_found', 'error_node_missing'], ['invalid_response', 'node_switch_unconfirmed'],
    ['private-command-detail', 'node_switch_failed']]) {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    h.client.selectNodeError = Error(code);
    h.nodesCtrl.runSelectNode('Proxy', 'jp-01');
    await flush();
    assert.deepEqual(h.toasts, [contract.tr(key)]);
    assert.deepEqual(h.persistedNodes, []);
    assert.equal(h.nodesCtrl.snapshot().nodeGroups[0].selected, 'hk-01');
    assert.equal(h.nodesCtrl.snapshot().runtimeGroupsState, 'loaded');
    h.session.dispose();
    h.nodesCtrl.dispose();
  }

  // A switch during the first batch precedes measurement of the next batch's subgroup.
  {
    const h = setupHarness();
    const members = Array.from({ length: contract.MAX_PROBE_NODES }, (_, i) => ({ id: 'node-' + i, type: 'vless', delayMs: null }));
    members.push({ id: 'Proxy', type: 'selector', delayMs: null });
    h.client.groupsPages[0].groups.push({ id: 'Parent', type: 'selector', selected: 'Proxy', selectable: true, members });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const nodes = h.nodesCtrl;
    const groups = nodes.snapshot().nodeGroups;
    h.client.groupsPages[0].groups = structuredClone(groups);
    h.client.probeNodes = async ({ nodeIds }) => {
      if (nodeIds.length === contract.MAX_PROBE_NODES) {
        h.client.groupsPages[0].groups[0].selected = 'jp-01';
        nodes.reflectSelection('Proxy', 'jp-01', true);
        return { results: nodeIds.map(id => ({ id, ok: true, delayMs: 9, errorCode: '' })) };
      }
      assert.deepEqual(nodeIds, ['Proxy']);
      return { results: [{ id: 'Proxy', ok: false, delayMs: null, errorCode: 'timeout' }] };
    };
    await nodes.probeGroup(groups[1], 'https://example.org/');
    assert.equal(nodes.snapshot().nodeLatencyMap.Proxy.status, 'timeout');
    assert.deepEqual(h.toasts, [contract.tr('probe_result', [String(members.length - 1), String(members.length)])]);
    h.session.dispose();
    nodes.dispose();
  }

  // A cached delay from the group read cannot mask a newer failed probe.
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const nodes = h.nodesCtrl;
    const group = nodes.snapshot().nodeGroups[0];
    const probe = () => nodes.runProbeGroup(group, 'https://example.org/');
    h.client.probePage = { results: [{ id: 'hk-01', ok: false, delayMs: null, errorCode: 'timeout' }] };
    probe();
    await flush();
    assert.equal(nodes.snapshot().nodeLatencyMap['hk-01'].status, 'timeout');
    assert.deepEqual(h.toasts, [contract.tr('probe_result', ['0', '1'])]);
    h.client.probePage = { results: [{ id: 'hk-01', ok: true, delayMs: 42, errorCode: '' }] };
    probe();
    await flush();
    assert.equal(nodes.snapshot().nodeLatencyMap['hk-01'].status, 'ok');
    assert.equal(h.toasts.length, 1, 'successful probe does not repeat the result toast');
    h.client.probePage = { results: [
      { id: 'hk-01', ok: true, delayMs: 42, errorCode: '' },
      { id: 'jp-01', ok: false, delayMs: null, errorCode: 'timeout' }
    ] };
    probe();
    await flush();
    assert.equal(nodes.snapshot().nodeLatencyMap['jp-01'].status, 'timeout');
    assert.equal(h.toasts.at(-1), contract.tr('probe_result', ['1', '2']));
    h.session.dispose();
    nodes.dispose();
  }

  for (const fault of ['rejected', 'cancelled', 'cancel-during-refresh']) {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const nodes = h.nodesCtrl;
    let finish;
    if (fault === 'cancel-during-refresh') {
      h.client.listGroups = () => new Promise(resolve => { finish = () => resolve(h.client.groupsPages[0]); });
    } else {
      h.client.probeNodes = () => new Promise((_, reject) => { finish = () => reject(Error('private-probe-detail')); });
    }
    nodes.runProbeGroup(nodes.snapshot().nodeGroups[0], 'https://example.org/');
    await flush();
    if (fault !== 'rejected') nodes.cancelProbe();
    finish();
    await flush();
    assert.deepEqual(h.toasts, fault === 'rejected' ? [contract.tr('probe_failed')] : []);
    assert.equal(nodes.snapshot().runtimeGroupsState, 'loaded');
    assert.equal(nodes.snapshot().nodesProbeBusy, false);
    assert.equal(nodes.snapshot().probingGroupId, '');
    h.session.dispose();
    nodes.dispose();
  }

  // Only the latest pending selection may run, and only for the original session.
  for (const scenario of ['latest', 'newEpoch', 'clear', 'disconnect', 'dispose', 'failure']) {
    let release;
    let first = true;
    const h = setupHarness({ onSelectNode: async () => {
      if (!first) return;
      first = false;
      await new Promise(resolve => { release = resolve; });
      if (scenario === 'failure') throw new Error('core_error');
    } });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    const nodes = h.nodesCtrl;
    nodes.runSelectNode('Proxy', 'jp-01');
    assert.equal(typeof release, 'function', 'N03 first write must be pending');
    nodes.runSelectNode('Proxy', 'block-out');
    nodes.runSelectNode('Proxy', 'hk-01');
    nodes.runProbeGroup(h.client.groupsPages[0].groups[0], 'https://example.org/');
    assert.equal(h.calls.some(c => c[0] === 'probeNodes'), false);
    const probeFeedback = h.toasts.at(-1);
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode').map(c => c[2]), ['jp-01']);
    if (scenario === 'disconnect') await h.session.disconnectVpn();
    if (scenario === 'newEpoch') h.client.epoch = 'epoch-2';
    if (scenario === 'clear') nodes.clearRuntime();
    if (scenario === 'dispose') nodes.dispose();
    release();
    await new Promise(resolve => setImmediate(resolve));
    const applied = h.calls.filter(c => c[0] === 'selectNode').map(c => c[2]);
    assert.deepEqual(applied, ['latest', 'failure'].includes(scenario) ? ['jp-01', 'hk-01'] : ['jp-01'],
      'N03 pending selection: ' + scenario);
    assert.equal(probeFeedback, '正在处理节点操作，请稍后再试');
    assert.equal(nodes.snapshot().nodesBusy, false);
    if (applied.length === 1) assert.deepEqual(h.persistedNodes, []);
    h.session.dispose();
  }

  // Settings edits and catalog changes preserve the queue only for its original session.
  for (const source of ['settings', 'profile']) {
    for (const scenario of ['rebuild', 'cancel', 'stopping', 'epoch', 'revision', 'dispose']) {
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      const h = setupHarness({ authoritativeStart: true, onSelectNode: () => gate });
      const routing = makeRouting();
      routing.globalCandidates.push('us-01');
      h.client.groupsPages[0].groups[0].members.push({ id: 'us-01', type: 'vless', delayMs: null });
      h.session.setSelectedProfile('prof-a', routing, 'hk-01');
      const policy = { ...h.session.currentPolicy(), routingMode: 'global', globalOutbound: 'hk-01' };
      await h.session.connectVpn(policy);
      await flush();
      h.calls.length = 0;
      h.client.reloadResult = 'rebuild';
      h.nodesCtrl.runSelectNode('Proxy', 'jp-01');
      h.nodesCtrl.runSelectNode('Proxy', 'us-01');
      let change;
      if (source === 'profile') {
        h.setSelectedRef('prof-a:r2');
        h.session.setSelectedProfile('prof-a', routing, 'hk-01');
        change = h.session.applyProfileRevision('prof-a:r2');
      } else {
        change = h.session.applyPolicyChange({ ...h.session.currentPolicy(), appProxyMode: 'all' }, 'apps');
      }
      await flush();
      h.nodesCtrl.runSelectNode('Proxy', 'hk-01');
      await h.nodesCtrl.selectNode('Proxy', 'hk-01');
      assert.deepEqual(h.calls.map(c => c[0]), ['selectNode'], scenario);
      if (scenario === 'cancel') await h.session.disconnectVpn();
      const stopping = Promise.withResolvers();
      let stop;
      if (scenario === 'stopping') {
        h.client.stop = () => stopping.promise;
        stop = h.session.disconnectVpn();
        assert.equal(h.session.snapshot().stopBusy, true);
      }
      if (scenario === 'epoch') h.client.epoch = 'new-epoch';
      if (scenario === 'revision') h.setSelectedRef('prof-a:r3');
      if (scenario === 'dispose') { h.session.dispose(); h.nodesCtrl.dispose(); }
      release();
      await change;
      await flush();
      const proceed = scenario === 'rebuild';
      const expected = { ...policy, globalOutbound: 'us-01', appProxyMode: source === 'settings' ? 'all' : 'profile' };
      assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode').map(c => c[2]),
        proceed || scenario === 'revision' ? ['jp-01', 'us-01'] : ['jp-01'], scenario);
      assert.deepEqual(h.calls.filter(c => ['reload', 'start'].includes(c[0])).map(c => c[3]),
        proceed ? [expected, expected] : [], scenario);
      assert.deepEqual(h.persistedPolicies, proceed ? [expected] : [], scenario);
      assert.equal(h.session.isGlobalSelectionBusy('Proxy'), false);
      assert.equal(h.session.snapshot().connectBusy, false);
      if (stop) {
        assert.equal(h.session.snapshot().stopBusy, true);
        stopping.resolve(h.client.stopResult);
        assert.equal(await stop, true);
      }
      h.session.dispose();
      h.nodesCtrl.dispose();
    }
  }

  // Home and Nodes can write the same profile selector. Hold the first save
  // after IPC so the older queued tap would otherwise overwrite Home.
  for (const scenario of ['latest', 'reselect', 'epoch', 'clear', 'dispose', 'offline', 'revision']) {
    let release;
    const h = setupHarness({ onPersistNode: () => {
      if (!release) return new Promise(resolve => { release = resolve; });
    } });
    const routing = makeRouting();
    routing.globalCandidates.push('us-01');
    const group = h.client.groupsPages[0].groups[0];
    group.members.push({ id: 'us-01', type: 'vless', delayMs: null });
    h.session.setSelectedProfile('prof-a', routing, 'hk-01');
    await h.session.applyPolicyChange({ ...h.session.currentPolicy(), routingMode: 'global' }, 'mode');
    const offline = ['offline', 'revision'].includes(scenario);
    if (offline) h.nodesCtrl.projectOfflineGroups([group], routing, {});
    else await h.session.connectVpn();
    h.nodesCtrl.runSelectNode('Proxy', 'jp-01');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof release, 'function');
    h.nodesCtrl.runSelectNode('Proxy', 'hk-01');
    const target = scenario === 'reselect' ? 'hk-01' : 'us-01';
    const home = h.session.selectGlobalOutbound(target);
    if (scenario === 'revision') h.setSelectedRef('prof-a:r2');
    if (scenario === 'epoch') h.client.epoch = 'epoch-2';
    if (scenario === 'clear') h.nodesCtrl.clearRuntime();
    if (scenario === 'dispose') h.session.dispose();
    await new Promise(resolve => setImmediate(resolve));
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.session.isGlobalSelectionBusy('Proxy'), false, scenario);
    await home;
    const valid = ['latest', 'reselect', 'offline'].includes(scenario);
    const expected = valid ? ['jp-01', target] : ['jp-01'];
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode').map(c => c[2]), offline ? [] : expected, scenario);
    assert.deepEqual(h.persistedNodes.map(n => n.nId), expected, scenario);
    if (valid) {
      if (!offline) assert.equal(group.selected, target);
      assert.equal(h.session.currentPolicy().globalOutbound, target);
      const snapshot = h.nodesCtrl.snapshot();
      assert.equal((offline ? snapshot.offlineNodeGroups : snapshot.nodeGroups)[0].selected, target);
    }
    h.session.dispose();
  }

  // A reverse tap receives explicit feedback instead of racing Home validation.
  {
    let release;
    const h = setupHarness({ onSelectNode: () => new Promise(resolve => { release = resolve; }) });
    h.session.setSelectedProfile('prof-a', makeRouting(), 'hk-01');
    await h.session.connectVpn();
    const home = h.session.selectGlobalOutbound('jp-01');
    await new Promise(resolve => setImmediate(resolve));
    h.nodesCtrl.runSelectNode('Proxy', 'hk-01');
    assert.equal(h.toasts.at(-1), '正在处理节点操作，请稍后再试');
    release();
    await home;
    assert.equal(h.session.isGlobalSelectionBusy('Proxy'), false);
    assert.deepEqual(h.persistedNodes.map(n => n.nId), ['jp-01']);
    h.session.dispose();
  }

  // A failed selection must remain retryable from either page, even for the same tag.
  for (const firstPage of ['home', 'nodes']) {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting(), 'hk-01');
    await h.session.applyPolicyChange({ ...h.session.currentPolicy(), routingMode: 'global' }, 'mode');
    await h.session.connectVpn();
    await h.nodesCtrl.loadGroups();
    const home = () => h.session.selectGlobalOutbound('jp-01');
    const nodes = async () => {
      h.nodesCtrl.runSelectNode('Proxy', 'jp-01');
      await new Promise(resolve => setImmediate(resolve));
    };
    h.client.selectNodeError = new Error('core_error');
    await (firstPage === 'home' ? home() : nodes());
    assert.equal(h.calls.filter(c => c[0] === 'selectNode').length, 1, firstPage);
    assert.equal(h.nodesCtrl.snapshot().nodesBusy, false, firstPage);
    assert.equal(h.session.snapshot().globalOutbound, 'hk-01', firstPage);
    assert.equal(h.nodesCtrl.snapshot().nodeGroups[0].selected, 'hk-01', firstPage);
    assert.deepEqual(h.persistedNodes, [], firstPage);
    assert.equal(h.session.isGlobalSelectionBusy('Proxy'), false, firstPage);

    h.client.selectNodeError = null;
    await (firstPage === 'home' ? nodes() : home());
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.nodesCtrl.snapshot().nodeGroups[0].selected, 'jp-01', firstPage);
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode').map(c => c[2]), ['jp-01', 'jp-01'], firstPage);
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01', firstPage);
    assert.deepEqual(h.persistedNodes, [{ pId: 'prof-a', gId: 'Proxy', nId: 'jp-01' }], firstPage);
    h.session.dispose();
  }

  // A pending offline tap cannot migrate to a new revision of the same profile.
  for (const replace of [false, true]) {
    let release;
    const h = setupHarness({ onPersistNode: () => {
      if (!release) return new Promise(resolve => { release = resolve; });
    } });
    const groups = h.client.groupsPages[0].groups;
    h.session.setSelectedProfile('prof-a', makeRouting());
    h.nodesCtrl.projectOfflineGroups(groups, makeRouting(), {});
    h.nodesCtrl.runSelectNode('Proxy', 'jp-01');
    h.nodesCtrl.runSelectNode('Proxy', 'hk-01');
    if (replace) {
      h.setSelectedRef('prof-a:r2');
      h.nodesCtrl.projectOfflineGroups(groups, makeRouting(), {});
    }
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(h.persistedNodes.map(item => item.nId), replace ? ['jp-01'] : ['jp-01', 'hk-01']);
    assert.equal(h.nodesCtrl.snapshot().offlineNodeGroups[0].selected, 'hk-01');
    assert.deepEqual(h.toasts, []);
    h.session.dispose();
  }

  // Filtering out the sole expanded group must not consume the first expand tap.
  {
    const h = setupHarness();
    const group = h.client.groupsPages[0].groups[0];
    const visible = { ...group, id: 'Media' };
    h.nodesCtrl.projectOfflineGroups([group, visible], makeRouting(), {});
    h.nodesCtrl.toggleAllGroupsExpanded([visible]);
    assert.deepEqual(h.nodesCtrl.snapshot().expandedGroupIds, ['Proxy', 'Media']);
    h.nodesCtrl.toggleAllGroupsExpanded([visible]);
    assert.deepEqual(h.nodesCtrl.snapshot().expandedGroupIds, ['Proxy']);
  }

  // The first runtime read and later refreshes must respect an explicitly collapsed list.
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    const groups = h.client.groupsPages[0].groups;
    groups.push({ ...groups[0], id: 'Media' });
    h.nodesCtrl.projectOfflineGroups(groups, makeRouting(), {});
    const expanded = () => h.nodesCtrl.snapshot().expandedGroupIds;
    assert.deepEqual(expanded(), ['Proxy']);
    h.nodesCtrl.toggleAllGroupsExpanded(groups);
    assert.deepEqual(expanded(), []);

    await h.session.connectVpn();
    assert.equal(h.nodesCtrl.snapshot().runtimeGroupsState, 'loaded');
    assert.deepEqual(expanded(), []);
    h.nodesCtrl.toggleGroupExpanded('Media');
    await h.nodesCtrl.loadGroups();
    assert.deepEqual(expanded(), ['Media']);
    h.nodesCtrl.toggleGroupExpanded('Media');
    await h.nodesCtrl.loadGroups();
    assert.deepEqual(expanded(), []);

    h.client.groupsPages[0].groups = [{ ...groups[0], id: 'Other' }];
    await h.nodesCtrl.loadGroups();
    assert.deepEqual(expanded(), ['Other']);
    h.client.groupsPages[0].groups = [];
    await h.nodesCtrl.loadGroups();
    assert.deepEqual(expanded(), []);
    h.client.groupsPages[0].groups = groups;
    await h.nodesCtrl.loadGroups();
    assert.deepEqual(expanded(), ['Proxy']);
  }

  // 6. In-session reloadSelectedProfile, explicit tunnel rebuild, and DNS strategy reload
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    const stopsBefore = h.calls.filter((c) => c[0] === 'stop').length;

    // Switch profile -> reloadSelectedProfile succeeds without stop/start
    h.setSelectedRef('prof-b:r2');
    h.session.setSelectedProfile('prof-b', makeRouting());
    assert.equal(await h.session.reloadSelectedProfile(), true);
    assert.equal(h.calls.filter((c) => c[0] === 'stop').length, stopsBefore);
    assert.equal(h.session.snapshot().runningProfileId, 'prof-b');

    // DNS strategy change -> uses reload without stop/start
    await h.session.applyPolicyChange({ routingMode: 'rule', dnsStrategy: 'prefer_ipv4', globalOutbound: '' }, 'dns');
    assert.equal(h.calls.filter((c) => c[0] === 'stop').length, stopsBefore);
    assert.equal(h.session.snapshot().dnsStrategy, 'prefer_ipv4');

    // changed tunnel plan -> transitions cleanly to disconnect + connect
    h.setSelectedRef('prof-c:r1');
    h.session.setSelectedProfile('prof-c', makeRouting());
    h.client.reloadResult = 'rebuild';
    assert.equal(await h.session.reloadSelectedProfile(), true);
    assert.equal(h.calls.filter((c) => c[0] === 'stop').length, stopsBefore + 1);
    assert.equal(h.session.snapshot().runningProfileId, 'prof-c');
  }

  {
    const events = [];
    const h = setupHarness({ onProcessEvent: (a, kind, epoch) => events.push([a, kind, epoch]) });
    const active = makeSnapshot('session', 'Connected', 'op-passive');
    h.session.observeSnapshot(active);
    h.session.observeSnapshot(active);
    h.client.epoch = 'epoch-2';
    h.session.observeSnapshot(active);
    h.client.epoch = '';
    h.session.observeServiceEnded(false, active);
    assert.deepEqual(events, [[0, 'attached', 'epoch-1'], [0, 'attached', 'epoch-2'], [0, 'ended', 'epoch-2']]);
    h.session.dispose();
  }

  // An attached UI has no local attempt. Reload events still belong to the original UI start.
  for (const source of ['profile', 'policy']) {
    for (const [error, outcome] of [['', 'reloaded'], ['core_error', 'reload_failed'],
      ['rebuild', 'reconnect']]) {
      const epoch = '12345678-1234-4234-8234-123456789abc';
      const start = { role: 'ui', time: 1, sequence: 1, attempt: epoch + '-1', kind: 'starting',
        link: contract.historyLink(epoch) };
      const events = [start];
      const h = setupHarness({ onProcessEvent: (attempt, kind, serviceEpoch) => {
        if (attempt === 0) events.push({ ...start, time: events.length + 1, attempt: '', kind,
          link: contract.historyLink(serviceEpoch) });
      } });
      h.session.setSelectedProfile('prof-a', makeRouting());
      h.client.epoch = epoch;
      h.client.connected = true;
      h.client.connectionStatus = 'connected';
      h.session.observeStatus('connected');
      h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', 'op-passive'), profileRef: 'prof-a:r1' });
      if (error === 'rebuild') h.client.reloadResult = error;
      else if (error) h.client.reloadError = new Error(error);
      if (source === 'profile') {
        await h.session.reloadSelectedProfile();
      } else {
        await h.session.applyPolicyChange({ routingMode: 'rule', dnsStrategy: 'prefer_ipv4', globalOutbound: '' }, 'dns');
      }
      const original = contract.groupProcessEvents(events).find(group => group.key === start.attempt);
      assert.deepEqual(original.events.slice(0, 4).map(event => event.kind),
        ['starting', 'attached', 'reload', outcome], source + '/' + outcome);
      h.session.dispose();
    }
  }

  // 7. R06: initial attach timeout keeps syncing with offline guard active, subscribes on delayed connect, and clears on service_ended.
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    h.client.attach = async (ep, rev) => {
      h.calls.push(['attach', ep, rev]);
      h.client.connectionStatus = 'syncing';
      h.session.observeStatus('syncing', 'hello timed out');
      throw new Error('hello timed out');
    };
    await assert.rejects(h.session.attachExisting(), /hello timed out/);
    assert.equal(h.session.snapshot().connectionStatus, 'syncing');
    assert.equal(h.session.hasExistingVpnSession(), true);
    assert.equal(h.session.canStartUi(true, true), false);
    assert.equal(h.session.canStopUi(), true);

    h.nodesCtrl.projectOfflineGroups(h.client.groupsPages[0].groups, makeRouting(), {});
    const before = structuredClone(h.nodesCtrl.snapshot().offlineNodeGroups);
    assert.equal(h.session.canSelectNode(), false);
    h.nodesCtrl.runSelectNode('Proxy', 'jp-01');
    await h.nodesCtrl.selectNode('Proxy', 'jp-01');
    assert.deepEqual(h.nodesCtrl.snapshot().offlineNodeGroups, before);
    assert.deepEqual(h.persistedNodes, []);
    assert.equal(h.calls.some(([name]) => name === 'selectNode'), false);

    // Delayed attach-retry transitions to connected -> coordinator automatically sends subscribe({ state: true, traffic: true }).
    h.client.connected = true;
    h.client.connectionStatus = 'connected';
    h.session.observeStatus('connected');
    await new Promise((r) => setTimeout(r, 10));
    const subCalls = h.calls.filter((c) => c[0] === 'subscribe');
    assert.equal(subCalls.length, 1);
    assert.deepEqual(subCalls[0][1], { state: true, traffic: true });

    // service_ended convergence clears offline guard.
    h.client.connected = false;
    h.client.connectionStatus = 'service_ended';
    h.session.observeServiceEnded(true, undefined);
    assert.equal(h.session.hasExistingVpnSession(), false);
    assert.equal(h.session.canStartUi(true, true), true);
  }

  // 8. R15: dispose() guards in-flight connectVpn (never sends stop) and blocks post-dispose observers/actions.
  {
    let resolveExt;
    const h = setupHarness({
      startVpnExtension: async () => new Promise((r) => { resolveExt = r; })
    });
    h.session.setSelectedProfile('prof-a', makeRouting());
    const connecting = h.session.connectVpn();
    await new Promise((r) => setTimeout(r, 5));

    // Page disposes while startVpnExtension is in flight (even if handleAuthResult or disconnect is attempted).
    h.session.dispose();
    resolveExt();
    assert.equal(await connecting, false);
    assert.equal(h.calls.filter((c) => c[0] === 'stop').length, 0);
    assert.equal(h.calls.filter((c) => c[0] === 'connectWithRetry').length, 0);

    const logsBefore = h.logs.length;
    const callsBefore = h.calls.length;
    h.session.observeStatus('connected');
    h.session.observeSnapshot(makeSnapshot('session', 'Connected', 'op-x'));
    h.session.observeTraffic({ rxBytes: '1', txBytes: '2', rxRateBps: '1', txRateBps: '2', uptimeMs: 1000, available: true });
    h.session.observeServiceEnded(true, undefined);
    h.session.handleAuthResult(1, true);
    h.session.syncOnForeground();
    h.session.runAttach();
    h.session.runConnect();
    h.session.runReconnect();
    h.session.runDisconnect();
    await h.session.applyPolicyChange({ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'hk-01' }, 'mode');
    assert.equal(h.logs.length, logsBefore);
    assert.equal(h.calls.length, callsBefore);
  }

  // 9. R28: UiNodesController distinguishes saved vs temporary persistence failure in offline and online toasts.
  {
    let persistResult = false;
    let shouldReject = false;
    const h = setupHarness();
    const failNodes = new contract.UiNodesController({
      coreDescriptor: makeDescriptor(),
      client: h.client,
      canSelectNode: () => h.session.canSelectNode(),
      isGlobalSelectionBusy: group => h.session.isGlobalSelectionBusy(group),
      isSessionConnected: () => h.session.isSessionConnected(),
      getSelectedProfileRef: () => 'prof-a:r1',
      getSelectedProfileId: () => h.session.getSelectedProfileId(),
      getRunningProfileId: () => h.session.getRunningProfileId(),
      getRunningProfileRef: () => h.session.getRunningProfileRef(),
      getOperationId: () => h.session.getOperationId(),
      getEpoch: () => h.session.getEpoch(),
      getSelectedRouting: () => h.session.getSelectedRouting(),
      getActiveRouting: () => h.session.activeProfileRouting(),
      getSavedNodeSelections: () => ({}),
      persistNodeSelection: async () => {
        if (shouldReject) {
          throw new Error('io_error');
        }
        return persistResult;
      },
      onGlobalOutboundSelected: (nodeId, online) => { h.session.onGlobalOutboundSelected(nodeId, online); },
      onStateChange: () => {},
      onToast: (msg) => { h.toasts.push(msg); },
      onLog: (msg) => { h.logs.push(msg); }
    });

    h.session.setSelectedProfile('prof-a', makeRouting());
    failNodes.projectOfflineGroups(h.client.groupsPages[0].groups, makeRouting(), {});
    await failNodes.selectNode('Proxy', 'jp-01');
    assert.ok(h.toasts[h.toasts.length - 1].includes('偏好保存失败，下次不保留'));

    await h.session.connectVpn();
    await failNodes.loadGroups();
    shouldReject = true;
    await failNodes.selectNode('Proxy', 'jp-01');
    assert.ok(h.toasts[h.toasts.length - 1].includes('保存失败，重启后不保留'));

    shouldReject = false;
    persistResult = undefined;
    const toastCount = h.toasts.length;
    await failNodes.selectNode('Proxy', 'hk-01');
    assert.equal(failNodes.snapshot().nodeGroups[0].selected, 'hk-01');
    assert.equal(h.toasts.length, toastCount);
  }

  // 10. R05/R03: observeSnapshot consumes authoritative profileRef/policy before replay, never guesses selectedProfileId,
  //     replaySavedSelections verifies identity/epoch before selectNode, and directSupported=false is enforced.
  {
    const directBlockedRouting = makeRouting('Proxy', false, false);
    const profBRouting = makeRouting('Proxy', false, true);
    const h = setupHarness({
      savedSelections: { 'prof-b': { Proxy: 'jp-01', Media: 'jp-01' } },
      resolveProfileRouting: (pId) => pId === 'prof-b' ? profBRouting : undefined
    });
    h.client.groupsPages[0].groups.push({ ...h.client.groupsPages[0].groups[0], id: 'Media' });

    // Selected profile is prof-a (directSupported=false), so direct mode is refused / falls back to rule.
    h.session.setSelectedProfile('prof-a', directBlockedRouting);
    await h.session.applyPolicyChange({ routingMode: 'direct', dnsStrategy: 'profile', globalOutbound: '' }, 'mode');
    assert.equal(h.session.snapshot().routingMode, 'rule');
    assert.equal(h.session.snapshot().userErrorText, '');
    assert.deepEqual(h.toasts, [contract.tr('error_direct_unsupported')]);
    contract.setStringLookup(require('../strings.cjs')('base'));
    await h.session.changeRoutingMode('direct');
    assert.equal(h.toasts[1], 'This profile does not support direct mode.');
    contract.setStringLookup(require('../strings.cjs')());

    // Snapshot without profileRef must NOT guess selectedProfileId.
    h.client.connected = true;
    h.client.connectionStatus = 'connected';
    h.session.observeStatus('connected');
    h.session.observeSnapshot(makeSnapshot('session', 'Connected', 'op-attach-1'));
    assert.equal(h.session.getRunningProfileId(), '');
    assert.equal(h.session.getRunningProfileRef(), '');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(h.calls.filter((c) => c[0] === 'selectNode').length, 0);

    // Snapshot WITH authoritative profileRef + policy updates runningProfileId/Ref/Routing and policy BEFORE replay.
    const authSnap = {
      ...makeSnapshot('session', 'Connected', 'op-attach-2'),
      profileRef: 'prof-b:r3',
      policy: { routingMode: 'global', dnsStrategy: 'prefer_ipv4', globalOutbound: 'hk-01' }
    };
    h.session.observeSnapshot(authSnap);
    assert.equal(h.session.getRunningProfileId(), 'prof-b');
    assert.equal(h.session.getRunningProfileRef(), 'prof-b:r3');
    assert.equal(h.session.snapshot().routingMode, 'global');
    assert.equal(h.session.snapshot().dnsStrategy, 'prefer_ipv4');
    assert.equal(h.session.snapshot().globalOutbound, 'hk-01');
    await new Promise((r) => setTimeout(r, 10));
    // The core already applied the global selection. Replaying an older per-group
    // choice would switch it back after connect. Independent groups still replay.
    assert.deepEqual(
      h.calls.filter((c) => c[0] === 'selectNode'),
      [['selectNode', 'Media', 'jp-01']]
    );

    // Mid-replay epoch or profileRef mismatch aborts before selectNode.
    const callsBeforeMismatch = h.calls.filter((c) => c[0] === 'selectNode').length;
    const origListGroups = h.client.listGroups.bind(h.client);
    h.client.listGroups = async (offset, limit) => {
      const page = await origListGroups(offset, limit);
      h.client.epoch = 'epoch-2'; // epoch rotates while listGroups is in flight
      return page;
    };
    await h.nodesCtrl.replaySavedSelections('op-attach-2', 'prof-b', 'prof-b:r3', 'epoch-1', 'Proxy');
    assert.equal(h.calls.filter((c) => c[0] === 'selectNode').length, callsBeforeMismatch);
    h.client.listGroups = async (offset, limit) => {
      const page = await origListGroups(offset, limit);
      // runningProfileRef changes while listGroups is in flight
      h.session.observeSnapshot({
        ...makeSnapshot('session', 'Connected', 'op-attach-3'),
        profileRef: 'prof-c:r1'
      });
      return page;
    };
    await h.nodesCtrl.replaySavedSelections('op-attach-2', 'prof-b', 'prof-b:r3', 'epoch-2', 'Proxy');
    assert.equal(h.calls.filter((c) => c[0] === 'selectNode').length, callsBeforeMismatch);
  }

  // Attaching in rule mode must not undo a live selection with a stale preference.
  {
    const h = setupHarness({ savedSelections: { 'prof-a': { Proxy: 'jp-01' } } });
    h.session.setSelectedProfile('prof-a', makeRouting());
    h.client.connected = true;
    h.client.connectionStatus = 'connected';
    h.session.observeStatus('connected');
    h.session.observeSnapshot({
      ...makeSnapshot('session', 'Connected', 'op-rule'),
      profileRef: 'prof-a:r1',
      policy: { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' }
    });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode'), []);
    assert.equal(h.session.snapshot().globalOutbound, 'hk-01');
  }

  // Special tags survive a probe, copy, reload and runtime reset.
  {
    const h = setupHarness();
    const group = h.client.groupsPages[0].groups[0];
    group.members = ['__proto__', 'constructor', 'toString'].map(id => ({ id, type: 'vless', delayMs: null }));
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    await flush();
    const nodes = h.nodesCtrl;
    assert.equal(nodes.snapshot().nodeLatencyMap.constructor, undefined);
    h.client.probePage = { results: group.members.map(({ id }, i) =>
      ({ id, ok: true, delayMs: i + 1, errorCode: '' })), busy: false };
    await nodes.probeGroup(group, 'https://example.org/');
    const delays = nodes.snapshot().nodeLatencyMap;
    assert.equal(Object.keys(delays).length, 3);
    group.members.forEach(({ id }, i) => assert.equal(delays[id].delayMs, i + 1));
    nodes.clearRuntime();
    assert.equal(nodes.snapshot().nodeLatencyMap.__proto__, undefined);
    assert.equal(nodes.snapshot().memberTypeMap.toString, undefined);
    h.session.dispose();
  }

  // A profile default is only a preview. First read the live selector, then let an explicit tap win.
  {
    const h = setupHarness();
    const { analyzeSingBoxRouting, analyzeSingBoxGroups } = require('@proxypane/vpn');
    const body = JSON.stringify({
      dns: { servers: [{ type: 'udp', server: '192.0.2.53' }] },
      outbounds: [
        { type: 'selector', tag: 'Proxy', outbounds: ['hk-01', 'jp-01'], default: 'hk-01' },
        { type: 'socks', tag: 'hk-01', server: '192.0.2.1', server_port: 443 },
        { type: 'socks', tag: 'jp-01', server: '192.0.2.2', server_port: 443 }
      ],
      route: { final: 'Proxy', rules: [{ clash_mode: 'Global', action: 'route', outbound: 'Proxy' }] }
    });
    const [selector] = analyzeSingBoxGroups(body);
    h.client.groupsPages[0].groups = [{ ...selector, selected: 'jp-01' }];
    h.session.setSelectedProfile('prof-a', analyzeSingBoxRouting(body));
    await h.session.applyPolicyChange({ ...h.session.currentPolicy(), routingMode: 'global' }, 'mode');
    assert.equal(h.session.snapshot().globalOutbound, 'hk-01');
    assert.equal(await h.session.connectVpn(), true);
    await h.nodesCtrl.loadGroups();
    assert.equal(h.calls.find(c => c[0] === 'start')[3].globalOutbound, '');
    assert.equal(h.session.snapshot().globalOutbound, 'jp-01');
    assert.equal(h.nodesCtrl.snapshot().nodeGroups[0].selected, 'jp-01');
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode'), []);
    assert.deepEqual(h.persistedNodes, []);
    await h.session.selectGlobalOutbound('hk-01');
    await flush();
    assert.deepEqual(h.calls.filter(c => c[0] === 'selectNode'), [['selectNode', 'Proxy', 'hk-01']]);
    assert.equal(h.nodesCtrl.snapshot().nodeGroups[0].selected, 'hk-01');
    assert.equal(h.session.snapshot().globalOutbound, 'hk-01');
    assert.deepEqual(h.persistedNodes, [{ pId: 'prof-a', gId: 'Proxy', nId: 'hk-01' }]);
    h.session.dispose();
  }

  // A reply for an old runtime must not persist a choice into a replacement with identical tags.
  for (const replacement of ['epoch', 'revision']) {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting(), 'hk-01');
    await h.session.applyPolicyChange({ ...h.session.currentPolicy(), routingMode: 'global' }, 'mode');
    await h.session.connectVpn();
    await h.nodesCtrl.loadGroups();
    const policies = h.persistedPolicies.length;
    const op = h.session.getOperationId();
    const selections = [];
    h.client.selectNode = async (group, node) => {
      selections.push([group, node]);
      if (replacement === 'epoch') h.client.epoch = 'epoch-2';
      else {
        h.setSelectedRef('prof-a:r2');
        h.session.observeSnapshot({ ...makeSnapshot('session', 'Connected', op), profileRef: 'prof-a:r2' });
      }
      return makeSnapshot('session', 'Connected', op);
    };
    await h.session.selectGlobalOutbound('jp-01');
    await flush();
    assert.deepEqual(selections, [['Proxy', 'jp-01']], replacement);
    assert.deepEqual(h.persistedNodes, [], replacement);
    assert.equal(h.persistedPolicies.length, policies, replacement);
    assert.equal(h.session.snapshot().globalOutbound, 'hk-01', replacement);
    assert.equal(h.session.isGlobalSelectionBusy('Proxy'), false, replacement);
    h.session.dispose();
  }

  // A dedicated choice belongs to the mode, and preserves the other policy fields.
  {
    const h = setupHarness();
    const policy = { routingMode: 'rule', dnsStrategy: 'prefer_ipv6', globalOutbound: 'jp-01',
      appProxyMode: 'only', appProxyBundles: ['com.example.reader'] };
    h.session.applyLoadedPolicy(policy);
    h.session.setSelectedProfile('prof-a', makeRouting('Private', true), 'hk-01');
    await h.session.changeRoutingMode('global');
    assert.deepEqual(h.session.currentPolicy(), { ...policy, routingMode: 'global' });
    assert.deepEqual(h.persistedNodes, []);
    h.session.dispose();
  }
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', { ...makeRouting('Private', true), defaultGlobalOutbound: '' });
    await h.session.changeRoutingMode('global');
    assert.equal(h.wasGlobalExitRequested(), true);
    assert.equal(h.session.currentPolicy().routingMode, 'rule');
    assert.deepEqual(h.persistedPolicies, []);
    h.session.dispose();
  }

  // Previewing an offline default does not commit it. Explicitly picking it does.
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.changeRoutingMode('global');
    const preview = h.session.snapshot().globalOutbound;
    assert.equal(preview, 'hk-01');
    await h.session.changeDnsStrategy('prefer_ipv4');
    assert.equal(h.session.currentPolicy().globalOutbound, '');
    assert.deepEqual(h.persistedNodes, []);
    await h.session.selectGlobalOutbound(preview);
    assert.equal(h.session.currentPolicy().globalOutbound, preview);
    assert.equal(h.session.currentPolicy().dnsStrategy, 'prefer_ipv4');
    await h.session.selectGlobalOutbound(preview);
    assert.deepEqual(h.persistedNodes, [{ pId: 'prof-a', gId: 'Proxy', nId: preview }]);
    await h.session.connectVpn();
    assert.equal(h.calls.find(c => c[0] === 'start')[3].globalOutbound, preview);
    h.session.dispose();
  }

  {
    const h = setupHarness();
    const group = h.client.groupsPages[0].groups[0];
    group.id = '__proto__';
    group.members = ['constructor', 'toString'].map(id => ({ id, type: 'vless', delayMs: null }));
    h.nodesCtrl.projectOfflineGroups([group], makeRouting(group.id), {});
    const types = h.nodesCtrl.snapshot().memberTypeMap;
    assert.equal(types.__proto__, 'selector');
    assert.equal(types.constructor, 'vless');
    assert.equal(types.toString, 'vless');
    h.session.dispose();
  }

  // Offline mode changes must not turn a static default into a forced selection.
  for (const saved of ['', 'jp-01', 'invalid']) {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting(), saved);
    await h.session.applyPolicyChange({ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' }, 'mode');
    assert.equal(h.session.snapshot().globalOutbound, saved === 'jp-01' ? saved : 'hk-01');
    await h.session.connectVpn();
    assert.equal(h.calls.find(c => c[0] === 'start')[3].globalOutbound, saved === 'jp-01' ? saved : '');
  }

  // 11. R07/R15: isProfileOperationBusy blocks canStartUi/connectVpn, and cancelProbe aborts in-flight probeGroup.
  {
    let profileBusy = true;
    const h = setupHarness({
      isProfileOperationBusy: () => profileBusy
    });
    h.session.setSelectedProfile('prof-a', makeRouting());
    assert.equal(h.session.canStartUi(true, true), false);
    assert.equal(await h.session.connectVpn(), false);
    assert.equal(h.calls.filter((c) => c[0] === 'startVpnExtension').length, 0);

    profileBusy = false;
    assert.equal(h.session.canStartUi(true, true), true);
    assert.equal(await h.session.connectVpn(), true);
    assert.equal(h.calls.filter((c) => c[0] === 'startVpnExtension').length, 1);

    // cancelProbe() aborts an in-flight probeGroup and discards late results.
    let resolveProbe;
    h.client.probeNodes = async (args) => {
      h.calls.push(['probeNodes', args]);
      return new Promise((r) => { resolveProbe = r; });
    };
    const probing = h.nodesCtrl.probeGroup(h.client.groupsPages[0].groups[0], 'https://www.gstatic.com/generate_204');
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(h.nodesCtrl.snapshot().probingGroupId, 'Proxy');
    h.nodesCtrl.cancelProbe();
    assert.equal(h.nodesCtrl.snapshot().probingGroupId, '');
    resolveProbe({ results: [{ id: 'hk-01', ok: true, delayMs: 12, errorCode: '' }], busy: false });
    await probing;
    assert.equal(h.nodesCtrl.snapshot().nodeLatencyMap['hk-01'].delayMs, 42);
  }

  // 12. R29: runtimeGroupsState tracks idle/loading/loaded/error and online selectNode/probeGroup ignore non-runtime groups.
  {
    const h = setupHarness();
    const states = [];
    const origNodes = new contract.UiNodesController({
      coreDescriptor: makeDescriptor(),
      client: h.client,
      canSelectNode: () => h.session.canSelectNode(),
      isGlobalSelectionBusy: group => h.session.isGlobalSelectionBusy(group),
      isSessionConnected: () => h.session.isSessionConnected(),
      getSelectedProfileRef: () => 'prof-a:r1',
      getSelectedProfileId: () => h.session.getSelectedProfileId(),
      getRunningProfileId: () => h.session.getRunningProfileId(),
      getRunningProfileRef: () => h.session.getRunningProfileRef(),
      getOperationId: () => h.session.getOperationId(),
      getEpoch: () => h.session.getEpoch(),
      getSelectedRouting: () => h.session.getSelectedRouting(),
      getActiveRouting: () => h.session.activeProfileRouting(),
      getSavedNodeSelections: () => ({}),
      persistNodeSelection: async () => true,
      onGlobalOutboundSelected: () => {},
      onStateChange: (s) => { states.push(s.runtimeGroupsState); },
      onToast: (msg) => { h.toasts.push(msg); },
      onLog: (msg) => { h.logs.push(msg); }
    });

    assert.equal(origNodes.snapshot().runtimeGroupsState, 'idle');
    h.session.setSelectedProfile('prof-a', makeRouting());
    const offlineOnlyGroup = {
      id: 'OfflineGroup',
      type: 'selector',
      selectable: true,
      selected: 'off-1',
      members: [{ id: 'off-1', type: 'vless', delayMs: null }]
    };
    origNodes.projectOfflineGroups([offlineOnlyGroup], makeRouting(), {});

    // Connect VPN, but keep runtime nodeGroups empty (or different from offlineOnlyGroup).
    await h.session.connectVpn();
    h.client.listGroups = async () => { throw new Error('rpc_failed'); };
    await assert.rejects(origNodes.loadGroups(), /rpc_failed/);
    assert.ok(states.includes('loading'));
    assert.equal(origNodes.snapshot().runtimeGroupsState, 'error');
    assert.equal(origNodes.snapshot().nodeGroups.length, 0);

    // Online selectNode / probeGroup against offlineOnlyGroup must be ignored when not in runtime nodeGroups.
    const selectCallsBefore = h.calls.filter((c) => c[0] === 'selectNode').length;
    const probeCallsBefore = h.calls.filter((c) => c[0] === 'probeNodes').length;
    await origNodes.selectNode('OfflineGroup', 'off-1');
    await origNodes.probeGroup(offlineOnlyGroup, 'https://www.gstatic.com/generate_204');
    assert.equal(h.calls.filter((c) => c[0] === 'selectNode').length, selectCallsBefore);
    assert.equal(h.calls.filter((c) => c[0] === 'probeNodes').length, probeCallsBefore);

    // Successful loadGroups sets 'loading' -> 'loaded', and clearRuntime sets 'idle'.
    h.client.listGroups = async () => h.client.groupsPages[0];
    await origNodes.loadGroups();
    assert.equal(origNodes.snapshot().runtimeGroupsState, 'loaded');
    assert.equal(origNodes.snapshot().nodeGroups.length, 1);

    // Online selectNode for a member not in runtime nodeGroups is also ignored.
    await origNodes.selectNode('Proxy', 'missing-node');
    assert.equal(h.calls.filter((c) => c[0] === 'selectNode').length, selectCallsBefore);

    origNodes.clearRuntime();
    assert.equal(origNodes.snapshot().runtimeGroupsState, 'idle');
  }

  // 10. R11: onShow emits stable event codes without globalOutbound names or raw error.message
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    const logsBefore = h.logs.length;
    await h.session.applyPolicyChange({ routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'jp-01' }, 'mode');
    const recent = h.logs.slice(logsBefore).join('\n');
    assert.ok(!recent.includes('jp-01'));
    assert.ok(recent.includes('policy.hot_switched'));

    h.client.stopErrors.push(new Error('raw_secret_socket_error'));
    await h.session.disconnectVpn();
    const afterStop = h.logs.slice(logsBefore).join('\n');
    assert.ok(!afterStop.includes('raw_secret_socket_error'));
  }

  // A delayed check must not stop a different session or restart a different profile revision.
  for (const changed of ['profile', 'session', 'offline', 'settling']) {
    const h = setupHarness({
      validate: async () => {
        if (changed === 'profile') h.setSelectedRef('prof-a:r2');
        if (changed === 'session') h.client.epoch = 'epoch-2';
        if (changed === 'offline') await h.session.connectVpn();
        return '';
      },
      delay: async () => {
        if (changed === 'settling') h.setSelectedRef('prof-a:r2');
      }
    });
    h.session.setSelectedProfile('prof-a', makeRouting());
    if (changed !== 'offline') {
      await h.session.connectVpn();
      h.client.reload = async () => {
        if (changed === 'profile') h.setSelectedRef('prof-a:r2');
        if (changed === 'session') h.client.epoch = 'epoch-2';
        return 'rebuild';
      };
    }
    await h.session.applyPolicyChange({ ...h.session.currentPolicy(), appProxyMode: 'all' }, 'apps');
    const count = name => h.calls.filter(c => c[0] === name).length;
    assert.equal(count('stop'), changed === 'settling' ? 1 : 0, changed);
    assert.equal(count('start'), 1, changed);
    assert.equal(h.session.currentPolicy().appProxyMode, 'profile', changed);
    assert.deepEqual(h.persistedPolicies, [], changed);
    h.session.dispose();
  }

  // Only an explicit rebuild reply permits a controlled restart.
  {
    let restarting;
    const h = setupHarness({
      delay: async () => {
        restarting = h.session.snapshot().policyRestarting;
        assert.equal(h.session.canCancelUi(), false);
        assert.equal(await h.session.disconnectVpn(), false);
      }
    });
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    const stopsBefore = h.calls.filter((c) => c[0] === 'stop').length;
    h.client.reloadResult = 'rebuild';
    const reloadsBefore = h.calls.filter((c) => c[0] === 'reload').length;

    await h.session.applyPolicyChange({
      routingMode: 'rule',
      dnsStrategy: 'profile',
      globalOutbound: '',
      appProxyMode: 'except',
      appProxyBundles: ['com.tencent.wechat']
    }, 'apps');
    assert.equal(restarting, true);
    assert.equal(h.session.snapshot().policyRestarting, false);
    assert.equal(h.calls.filter((c) => c[0] === 'stop').length, stopsBefore + 1);
    assert.equal(h.calls.filter((c) => c[0] === 'reload').length, reloadsBefore + 1);
    assert.equal(h.session.snapshot().appProxyMode, 'except');
    assert.deepEqual(h.session.snapshot().appProxyBundles, ['com.tencent.wechat']);
  }

  // 12. In-flight policy reload exposes switchingPolicy=true and blocks concurrent profile reload
  {
    const h = setupHarness();
    h.session.setSelectedProfile('prof-a', makeRouting());
    await h.session.connectVpn();
    let releaseReload = null;
    h.client.reload = (op, ref, policy) => {
      h.calls.push(['reload', op]);
      return new Promise((resolve) => {
        releaseReload = () => resolve({ ...makeSnapshot('session', 'Connected', op), profileRef: ref, policy });
      });
    };
    const reloadsBefore = h.calls.filter((c) => c[0] === 'reload').length;

    const policyPromise = h.session.applyPolicyChange({
      routingMode: 'rule',
      dnsStrategy: 'prefer_ipv4',
      globalOutbound: ''
    }, 'dns');
    for (let i = 0; i < 20 && releaseReload === null; i++) {
      await new Promise((r) => setTimeout(r, 0));
    }
    assert.ok(releaseReload !== null, 'policy reload must be in flight');
    assert.equal(h.session.canSelectNode(), false);
    assert.equal(h.session.snapshot().switchingPolicy, true);
    assert.equal(h.session.canStartUi(true, true), false);

    // Concurrent profile reload (via both runReloadSelectedProfile and reloadSelectedProfile) is blocked.
    h.session.runReloadSelectedProfile();
    assert.equal(await h.session.reloadSelectedProfile(), false);
    assert.equal(h.calls.filter((c) => c[0] === 'reload').length, reloadsBefore + 1);

    releaseReload();
    await policyPromise;
    assert.equal(h.session.snapshot().switchingPolicy, false);

    // After policy reload finishes, a subsequent reload succeeds.
    h.client.reload = async (op, ref, policy) => {
      h.calls.push(['reload', op]);
      return { ...makeSnapshot('session', 'Connected', op), profileRef: ref, policy };
    };
    assert.equal(await h.session.reloadSelectedProfile(), true);
    assert.equal(h.calls.filter((c) => c[0] === 'reload').length, reloadsBefore + 2);
  }

  console.log('PASS: ui_controllers full-chain tests (session + nodes)');
}

process.exitCode = 1;
main().then(() => { process.exitCode = 0; }).catch(require('../mutation_failure.cjs'));
