// Contract tests for CoreDescriptor capability gating and UiFormat (64-bit bytes, duration,
// service state labels, button gating, and sanitized user error mapping).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./resolve.cjs');
const contract = require('@proxypane/contract');
const vpn = require('@proxypane/vpn');

// The core's numeric callback determines the level. A word in the message must not override it.
{
  const levels = ['info', 'warn', 'error', 'debug', 'trace', 'fatal', 'panic'];
  const entries = levels.map((level, index) => ({
    seq: index + 1, tsMs: 1000, level, text: 'WARN Payload ' + index
  }));
  const page = items => contract.parseLogPageJson(JSON.stringify({
    version: 1, nextSeq: 7, dropped: 0, entries: items
  }));
  const logs = page(entries).entries;
  assert.deepEqual(logs, entries);
  assert.deepEqual(levels.map(contract.formatLogLevel), ['信息', '警告', '错误', '调试', '追踪', '致命', 'Panic']);
  for (const entry of logs) {
    assert.deepEqual(contract.visibleLogs(logs, entry.level, ' PAYLOAD '), [entry]);
  }
  assert.deepEqual(contract.visibleLogs(logs, 'warn', 'missing'), []);
  assert.deepEqual(contract.visibleLogs(logs, 'all', ''), logs);
  assert.deepEqual(contract.visibleLogs(logs, 'all', 'payload 3'), [entries[3]]);
  assert.throws(() => page([{ ...entries[0], level: 'mystery' }]), /invalid_log_page/);
}

// Only the list presentation elides a matching level and elapsed-time prefix.
{
  const data = (text, level = 'debug') => Object.freeze({ seq: 1, tsMs: 1000, level, text });
  for (const level of ['info', 'debug', 'trace', 'warn', 'error', 'fatal', 'panic']) {
    const entry = data(level.toUpperCase() + '[0000] reference: ready', level);
    assert.equal(contract.formatLogMessage(entry), 'reference: ready');
    assert.deepEqual(contract.visibleLogs([entry], 'all', '[0000]'), [entry]);
  }
  const body = '[123 5ms] router: example: INFO[0000] inner\nline 2';
  assert.equal(contract.formatLogMessage(data('INFO[53646] ' + body, 'info')), body);
  for (const raw of ['DEBUG[0000]', 'DEBUG[0000]  ', 'DEBUG[123] short', 'DEBUG[1234]missing space',
    'DEBUG[12x4] malformed', 'INFO[0010] different severity', 'DEBUG plain', 'prefix DEBUG[0010] body',
    '2026-01-01 12:00:00 DEBUG body', 'DEBUG[00000] noncanonical', 'debug[0000] lower', '']) {
    assert.equal(contract.formatLogMessage(data(raw)), raw);
  }
}

// A marker belongs between retained records. A filter may hide records, but cannot create a gap.
{
  const entries = [41, 42, 45, 49, 50].map(seq => Object.freeze({
    seq, tsMs: 1000, level: seq === 42 || seq === 49 ? 'warn' : 'info', text: 'entry ' + seq
  }));
  const rows = (logs, level = 'all', query = '') => contract.visibleLogRows(logs, level, query)
    .map(row => [row.entry.seq, row.missedBefore]);
  assert.deepEqual(rows(entries), [[41, 0], [42, 0], [45, 2], [49, 3], [50, 0]]);
  assert.deepEqual(rows(entries, 'warn'), [[42, 0], [49, 5]]);
  assert.deepEqual(rows(entries, 'info', ' ENTRY 4'), [[41, 0], [45, 2]]);
  assert.deepEqual(rows(entries.slice(2)), [[45, 0], [49, 3], [50, 0]]);
  assert.deepEqual(rows(entries, 'warn', '49'), [[49, 0]]);
  assert.deepEqual(rows(entries, 'error'), []);
  assert.deepEqual(rows([]), []);
  assert.deepEqual(rows([entries[0], entries[1], { ...entries[2], seq: 43 }], 'info'), [[41, 0], [43, 0]]);
  assert.deepEqual(contract.visibleLogs(entries, 'warn', ''), [entries[1], entries[3]]);
}

async function testPolicySwitch() {
  const old = { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' };
  const next = { routingMode: 'global', dnsStrategy: 'ipv4_only', globalOutbound: 'group' };
  function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
  function setup() {
    const owner = new contract.PolicySwitch(), calls = [];
    const view = { policy: old, busy: false };
    const ports = {
      setBusy: b => { view.busy = b; }, validate: async () => true, state: () => 'connected',
      stop: async () => { calls.push('stop'); return true; }, settle: async () => { calls.push('settle'); },
      start: async p => { calls.push('start'); assert.deepEqual(p, next); return true; },
      select: p => { calls.push('select'); view.policy = p; }
    };
    return { owner, calls, view, ports, apply: () => owner.apply(next, ports) };
  }
  for (const stage of ['validate', 'stop', 'settle', 'start']) {
    const s = setup(), entered = deferred(), release = deferred(), original = s.ports[stage];
    s.ports[stage] = async (...args) => { entered.resolve(); await release.promise; return original(...args); };
    const first = s.apply(); await entered.promise;
    assert.equal(s.view.busy, true); assert.deepEqual(s.view.policy, old);
    assert.equal(await s.apply(), 'busy'); release.resolve(); assert.equal(await first, 'accepted');
    assert.deepEqual(s.calls, ['stop', 'settle', 'start', 'select']); assert.deepEqual(s.view.policy, next);
    assert.equal(s.view.busy, false);
  }
  for (const [stage, outcome] of [['validate', 'refused'], ['stop', 'stop_unconfirmed'], ['start', 'start_unconfirmed']]) {
    const s = setup(), original = s.ports[stage];
    s.ports[stage] = async () => false;
    assert.equal(await s.apply(), outcome); assert.deepEqual(s.view.policy, old); assert.equal(s.view.busy, false);
    if (stage !== 'start') assert.ok(!s.calls.includes('start'), 'unconfirmed stop or invalid input must not start');
    s.ports[stage] = original; assert.equal(await s.apply(), 'accepted');
  }
  const failed = setup(); failed.ports.start = async () => { throw new Error('start refused'); };
  await assert.rejects(failed.apply(), /start refused/); assert.deepEqual(failed.view.policy, old); assert.equal(failed.view.busy, false);
  const idle = setup(); idle.ports.state = () => 'unstable'; assert.equal(await idle.apply(), 'unstable');
  idle.ports.state = () => 'idle'; assert.equal(await idle.apply(), 'updated'); assert.deepEqual(idle.calls, ['select']);
  const snap = (op, state) => ({ phase: state === 'Failed' ? 'ending' : 'session', session: { operationId: op, state, error: state === 'Failed' ? 'start_failed' : 'none' }, reason: '' });
  const refused = setup(), refusedAck = deferred();
  const refusedResult = refused.owner.confirmStart('new', () => refusedAck.promise, 1000);
  refused.owner.observe(snap('new', 'Connected')); refusedAck.resolve(snap('new', 'Failed'));
  assert.equal(await refusedResult, false);
  for (const terminal of ['Failed', 'interrupt', 'timeout']) {
    const owner = setup().owner;
    let rejectLate;
    const late = new Promise((resolve, reject) => { rejectLate = reject; });
    const beforeAck = owner.confirmStart('first', () => late, terminal === 'timeout' ? 5 : 2000);
    owner.observe(snap('first', 'Connected'));
    if (terminal === 'Failed') owner.observe(snap('first', 'Failed'));
    if (terminal === 'interrupt') owner.interrupt();
    let watchdog;
    try {
      assert.equal(await Promise.race([beforeAck, new Promise(resolve => {
        watchdog = setTimeout(() => resolve('still waiting for ACK'), 500);
      })]), false);
    } finally { clearTimeout(watchdog); }
    const laterAck = deferred();
    const retry = owner.confirmStart('second', () => laterAck.promise, 1000);
    rejectLate(new Error('old send abandoned')); await Promise.resolve();
    owner.observe(snap('first', 'Failed')); owner.observe(snap('second', 'Connected'));
    laterAck.resolve(snap('second', 'Starting')); assert.equal(await retry, true);
  }
  // Even a well-formed late ACK must not revive an interrupted operation or clobber the next one.
  const owner = setup().owner, oldAck = deferred(), newAck = deferred();
  const interrupted = owner.confirmStart('old', () => oldAck.promise, 1000);
  owner.observe(snap('old', 'Connected')); owner.interrupt();
  const replacement = owner.confirmStart('replacement', () => newAck.promise, 1000);
  oldAck.resolve(snap('old', 'Connected')); assert.equal(await interrupted, false);
  newAck.resolve(snap('replacement', 'Starting')); await Promise.resolve();
  owner.observe(snap('replacement', 'Connected')); assert.equal(await replacement, true);
  for (const stop of ['Failed', 'Connected', 'lost', 'timeout']) {
    const s = setup(); const ack = deferred();
    const pending = s.owner.confirmStart('new', () => ack.promise, stop === 'timeout' ? 1 : 1000);
    s.owner.observe(snap('old', 'Connected')); // never a substitute for this operation
    if (stop === 'lost') s.owner.interrupt();
    else if (stop !== 'timeout') s.owner.observe(snap('new', stop)); // event before ack
    ack.resolve(snap('new', 'Starting'));
    assert.equal(await pending, stop === 'Connected');
  }
}

async function main() {
  // 1. buildCoreDescriptor: valid linked sing-box descriptor matches config/cores.json
  {
    const cores = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../config/cores.json'), 'utf8'));
    const singBoxEntry = cores.cores.find(c => c.id === 'sing-box');
    assert.ok(singBoxEntry);
    const raw = JSON.stringify({
      version: 1,
      coreId: 'sing-box',
      familyId: 'sing-box',
      abi: 'pp-box-6',
      linked: true
    });
    const desc = vpn.buildCoreDescriptor(raw);
    assert.equal(desc.coreId, singBoxEntry.id);
    assert.equal(desc.familyId, singBoxEntry.familyId);
    assert.equal(desc.coreVersion, singBoxEntry.version);
    assert.equal(desc.coreRevision, singBoxEntry.revision);
    assert.equal(desc.bridgeAbiVersion, singBoxEntry.build.abi);
    assert.equal(desc.linked, true);
    assert.equal(desc.capabilities.length, contract.ALL_CAPABILITY_KEYS.length);
    for (const key of contract.ALL_CAPABILITY_KEYS) {
      assert.equal(contract.isControlEnabled(desc, key), true, key);
    }
    assert.equal(contract.capabilityOf(desc, 'ipv6').support, 'supported');
    assert.equal(contract.capabilityOf(desc, 'networkChange').support, 'supported');
    assert.equal(contract.capabilityOf(desc, 'groups').support, 'supported');
    const unverifiedDesc = {
      ...desc,
      capabilities: [{ key: 'ipv6', support: 'unverified', reason: 'synthetic' }]
    };
    assert.equal(contract.isControlEnabled(unverifiedDesc, 'ipv6'), false);
  }

  // 2. buildCoreDescriptor: invalid JSON, mismatch, or linked: false disables all controls
  for (const bad of [
    'not json',
    JSON.stringify({ version: 2, coreId: 'sing-box', familyId: 'sing-box', abi: 'pp-box-2', linked: true }),
    JSON.stringify({ version: 1, coreId: 'mihomo', familyId: 'clash', abi: 'pp-box-2', linked: true }),
    JSON.stringify({ version: 1, coreId: 'sing-box', familyId: 'sing-box', abi: 'pp-box-2', linked: false })
  ]) {
    const desc = vpn.buildCoreDescriptor(bad);
    assert.equal(desc.linked, false);
    for (const key of contract.ALL_CAPABILITY_KEYS) {
      assert.equal(contract.isControlEnabled(desc, key), false);
    }
  }
  assert.equal(contract.isControlEnabled({
    familyId: 'sing-box',
    coreId: 'sing-box',
    coreVersion: '1',
    coreRevision: 'abc',
    bridgeAbiVersion: 'pp-box-6',
    configDialect: 'sing-box-json',
    linked: false,
    capabilities: [{ key: 'traffic', support: 'supported', reason: 'ok' }]
  }, 'traffic'), false);

  // 3. formatByteCount & formatByteRate (including 64-bit values > Number.MAX_SAFE_INTEGER)
  assert.equal(contract.formatByteCount('0'), '0 B');
  assert.equal(contract.formatByteCount('512'), '512 B');
  assert.equal(contract.formatByteCount('1023'), '1023 B');
  assert.equal(contract.formatByteCount('1024'), '1.00 KiB');
  assert.equal(contract.formatByteCount('1536'), '1.50 KiB');
  assert.equal(contract.formatByteCount('1048570'), '1023.99 KiB');
  assert.equal(contract.formatByteCount('1048571'), '1.00 MiB');
  assert.equal(contract.formatByteCount('1048575'), '1.00 MiB');
  assert.equal(contract.formatByteCount('1048576'), '1.00 MiB');
  assert.equal(contract.formatByteCount('1073741823'), '1.00 GiB');
  assert.equal(contract.formatByteCount('1073741824'), '1.00 GiB');
  assert.equal(contract.formatByteCount('1099511627775'), '1.00 TiB');
  assert.equal(contract.formatByteCount('1099511627776'), '1.00 TiB');
  assert.equal(contract.formatByteCount('18446744073709551615'), '16777216.00 TiB');
  let invalidBytes;
  assert.doesNotThrow(() => { invalidBytes = contract.formatByteCount('abc'); });
  assert.equal(invalidBytes, '0 B');
  assert.equal(contract.formatByteCount('-1'), '0 B');
  assert.equal(contract.formatByteRate('2048'), '2.00 KiB/s');

  // 4. formatDuration
  assert.equal(contract.formatDuration(-5), '00:00:00');
  assert.equal(contract.formatDuration(0), '00:00:00');
  assert.equal(contract.formatDuration(999), '00:00:00');
  assert.equal(contract.formatDuration(1000), '00:00:01');
  assert.equal(contract.formatDuration(65000), '00:01:05');
  assert.equal(contract.formatDuration(3661000), '01:01:01');
  assert.equal(contract.formatDuration(360000000), '100:00:00');

  // 5. formatServiceStateLabel & button gating
  const startingSnap = { phase: 'session', session: { operationId: 'op', state: 'Starting', error: 'none' }, reason: '' };
  const connectedSnap = { phase: 'session', session: { operationId: 'op', state: 'Connected', error: 'none' }, reason: '' };
  const cleanupFailSnap = { phase: 'ending', session: { operationId: 'op', state: 'Failed', error: 'cleanup_failed' }, reason: 'core_start_failed' };

  assert.equal(contract.formatServiceStateLabel('disconnected', undefined), '未连接');
  assert.equal(contract.formatServiceStateLabel('disconnected', connectedSnap), '状态未确认');
  assert.equal(contract.formatServiceStateLabel('connecting', undefined), '正在连接服务');
  assert.equal(contract.formatServiceStateLabel('syncing', connectedSnap), '状态待同步（正在重连）');
  assert.equal(contract.formatServiceStateLabel('connected', startingSnap), '正在启动 VPN');
  assert.equal(contract.formatServiceStateLabel('connected', connectedSnap), '已连接');
  assert.equal(contract.formatServiceStateLabel('connected', cleanupFailSnap), '清理未确认');
  assert.equal(contract.formatServiceStateLabel('service_ended', cleanupFailSnap), '清理未确认');

  assert.equal(contract.canStartConnection('disconnected', undefined, false, true), false);
  assert.equal(contract.canStartConnection('disconnected', undefined, true, false), false);
  assert.equal(contract.canStartConnection('disconnected', undefined, true, true), true);
  assert.equal(contract.canStartConnection('disconnected', connectedSnap, true, true), false);
  assert.equal(contract.canStartConnection('syncing', connectedSnap, true, true), false);
  assert.equal(contract.canStartConnection('service_ended', connectedSnap, true, true), true);

  assert.equal(contract.canCancelConnection('connecting', undefined), true);
  assert.equal(contract.canCancelConnection('connected', startingSnap), true);
  assert.equal(contract.canCancelConnection('connected', connectedSnap), false);

  assert.equal(contract.canStopConnection('disconnected', connectedSnap), true);
  assert.equal(contract.canStopConnection('syncing', connectedSnap), true);
  assert.equal(contract.canStopConnection('syncing', undefined), true);
  assert.equal(contract.canStopConnection('connecting', undefined), true);
  assert.equal(contract.canStopConnection('service_ended', connectedSnap), false);

  // 6. describeUserError never echoes unknown raw strings or secrets
  assert.equal(contract.describeUserError(''), '');
  assert.equal(contract.describeUserError('none'), '');
  assert.ok(contract.describeUserError('core_start_failed').length > 0);
  assert.ok(contract.describeUserError('profile_unsupported:dns.servers[0].type').length > 0);
  assert.equal(contract.describeUserError('store_not_found'), contract.describeUserError('not_found'));
  assert.equal(contract.describeUserError('store_too_large'), contract.describeUserError('too_large'));
  assert.equal(contract.describeUserError('store_invalid_argument'), contract.describeUserError('invalid_argument'));
  const retry = contract.describeUserError('keystore_error');
  assert.equal(contract.describeUserError('store_keystore_error'), retry);
  assert.match(retry, /重试/);
  assert.doesNotMatch(retry, /重新导入|更新订阅/);
  assert.notEqual(retry, contract.describeUserError('key_unavailable'));
  const unknown = contract.describeUserError('secret-token-xyz-123');
  for (const prefix of ['', 'profile_']) {
    assert.match(contract.describeUserError(prefix + 'invalid:json'), /JSON/);
    assert.match(contract.describeUserError(prefix + 'missing:dns.servers'), /DNS/);
    assert.equal(contract.describeUserError(prefix + 'unsupported:policy.global_no_proxy'),
      contract.describeUserError('policy_global_no_proxy'));
    assert.equal(contract.describeUserError(prefix + 'unsupported:private-field'),
      contract.describeUserError('invalid_profile'));
  }
  assert.doesNotMatch(contract.describeUserError('core_check:private-field'), /private-field/);
  assert.notEqual(retry, unknown);
  assert.ok(unknown.length > 0 && !unknown.includes('secret-token-xyz-123')); // rejects: user error echoes raw unknown code
  for (const code of [
    'vpn_conflict', 'auth_denied',
    'not_running', 'group_not_found', 'group_not_selectable', 'node_not_found', 'probe_busy', 'cancelled',
    'unsupported', 'policy_global_no_proxy', 'policy_global_ambiguous', 'policy_global_outbound', 'invalid_policy'
  ]) {
    assert.notEqual(contract.describeUserError(code), unknown, code);
  }

  // 7. formatProbeDelay & RoutingPolicy helpers
  assert.equal(contract.formatProbeDelay(42), '42 ms');
  assert.equal(contract.formatProbeDelay(null), '未测速');
  assert.equal(contract.formatProbeDelay(null, 'timeout'), '超时');
  assert.equal(contract.formatProbeDelay(null, 'unsupported_outbound'), '不可测');
  assert.equal(contract.formatProbeDelay(null, 'cancelled'), '已取消');
  assert.equal(contract.formatProbeDelay(null, 'probe_failed'), '失败');
  assert.equal(contract.formatRoutingModeLabel('rule'), '规则');
  assert.equal(contract.formatRoutingModeLabel('global'), '全局');
  assert.equal(contract.formatRoutingModeLabel('direct'), '直连');
  assert.equal(contract.formatDnsStrategyLabel('ipv4_only'), '仅 IPv4');
  assert.equal(contract.validSessionPolicy({ routingMode: 'global', dnsStrategy: 'ipv4_only', globalOutbound: 'proxy' }), true);
  assert.equal(contract.validSessionPolicy({ routingMode: 'invalid', dnsStrategy: 'profile', globalOutbound: '' }), false);
  assert.equal(contract.validSessionPolicy({ routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: 'bad\n' }), false);

  await testPolicySwitch();

  // 8. VpnNotification projection, startup reconciliation, permission gating, deduplication & serialization
  {
    const snap = (state, phase = 'session') => ({
      phase,
      session: { operationId: 'op-1', state, error: state === 'Failed' ? 'start_failed' : 'none' },
      reason: ''
    });

    assert.equal(contract.projectVpnNotification('disconnected', undefined, 'sing-box', 'rule').active, false);
    assert.equal(contract.projectVpnNotification('disconnected', snap('Connected'), 'sing-box', 'rule').active, false);
    assert.equal(contract.projectVpnNotification('service_ended', snap('Connected'), 'sing-box', 'rule').active, false);
    assert.equal(contract.projectVpnNotification('connected', snap('Idle', 'waiting'), 'sing-box', 'rule').active, false);
    assert.equal(contract.projectVpnNotification('connected', snap('Connected', 'ending'), 'sing-box', 'rule').active, false);
    assert.equal(contract.projectVpnNotification('connected', snap('Failed'), 'sing-box', 'rule').active, false);

    const connecting = contract.projectVpnNotification('connecting', undefined, 'sing-box', 'rule');
    assert.equal(connecting.active, true);
    assert.equal(connecting.content.title, 'ProxyPane VPN');
    assert.ok(connecting.content.text.includes('正在连接'));

    const syncing = contract.projectVpnNotification('syncing', snap('Connected'), 'sing-box', 'rule');
    assert.equal(syncing.active, true);
    assert.ok(syncing.content.text.includes('待同步'));

    for (const mode of ['rule', 'global', 'direct']) {
      const conn = contract.projectVpnNotification('connected', snap('Connected'), 'sing-box', mode);
      assert.equal(conn.active, true);
      assert.ok(conn.content.text.includes(contract.formatRoutingModeLabel(mode)));
    }
    const unsanitized = contract.projectVpnNotification('connected', snap('Connected'), 'https://secret.example/sub?token=abc', 'rule');
    assert.equal(unsanitized.content.additionalText, 'vpn'); // rejects: notification leaks unsanitized coreId

    function makePort(overrides = {}) {
      const events = [];
      const port = {
        enabled: true,
        requestResult: true,
        settingsResult: true,
        isEnabled: async () => port.enabled,
        requestEnable: async () => { events.push('requestEnable'); return port.requestResult; },
        openSettings: async () => { events.push('openSettings'); return port.settingsResult; },
        publish: async (id, label, content) => { events.push({ op: 'publish', id, label, text: content.text }); },
        cancel: async (id, label) => { events.push({ op: 'cancel', id, label }); },
        ...overrides
      };
      return { port, events };
    }

    {
      const { port, events } = makePort();
      const states = [];
      const ctrl = new contract.VpnNotificationController(port, s => states.push(s));
      await ctrl.reconcileStartup({ active: false });
      assert.equal(events.length, 1);
      assert.deepEqual(events[0], {
        op: 'cancel',
        id: contract.VPN_NOTIFICATION_ID,
        label: contract.VPN_NOTIFICATION_LABEL
      });
      assert.equal(ctrl.snapshot().permission, 'enabled');
      assert.equal(ctrl.snapshot().published, false);
      assert.ok(states.length >= 1);
    }

    {
      const { port, events } = makePort({ enabled: false, settingsResult: true });
      const ctrl = new contract.VpnNotificationController(port);
      const activeSpec = contract.projectVpnNotification('connected', snap('Connected'), 'sing-box', 'rule');
      await ctrl.sync(activeSpec);
      assert.equal(ctrl.snapshot().permission, 'denied');
      assert.equal(events.filter(e => e.op === 'publish').length, 0);
      assert.equal(await ctrl.openSettings(), 'enabled');
      assert.equal(events.filter(e => e.op === 'publish').length, 1);
      assert.equal(ctrl.snapshot().published, true);
    }

    {
      const { port, events } = makePort();
      const ctrl = new contract.VpnNotificationController(port);
      const ruleSpec = contract.projectVpnNotification('connected', snap('Connected'), 'sing-box', 'rule');
      await ctrl.sync(ruleSpec);
      await ctrl.sync(ruleSpec);
      assert.equal(events.filter(e => e.op === 'publish').length, 1);
      const globalSpec = contract.projectVpnNotification('connected', snap('Connected'), 'sing-box', 'global');
      await ctrl.sync(globalSpec);
      assert.equal(events.filter(e => e.op === 'publish').length, 2);
    }

    {
      let releasePublish;
      const publishEntered = new Promise(resolve => {
        releasePublish = resolve;
      });
      let resumePublish;
      const { port, events } = makePort({
        publish: async (id, label, content) => {
          events.push({ op: 'publish-start', text: content.text });
          releasePublish();
          await new Promise(resolve => { resumePublish = resolve; });
          events.push({ op: 'publish-end', id, label });
        }
      });
      const ctrl = new contract.VpnNotificationController(port);
      const p1 = ctrl.sync(contract.projectVpnNotification('connected', snap('Connected'), 'sing-box', 'rule'));
      await publishEntered;
      const p2 = ctrl.sync({ active: false });
      resumePublish();
      await Promise.all([p1, p2]);
      assert.deepEqual(events.map(e => e.op), ['publish-start', 'publish-end', 'cancel']);
      assert.equal(ctrl.snapshot().published, false);
    }

    {
      let enteredEnabled;
      const enabledPromise = new Promise(resolve => { enteredEnabled = resolve; });
      let resumeEnabled;
      const { port, events } = makePort({
        isEnabled: async () => {
          enteredEnabled();
          await new Promise(resolve => { resumeEnabled = resolve; });
          return true;
        }
      });
      const ctrl = new contract.VpnNotificationController(port);
      const p1 = ctrl.sync(contract.projectVpnNotification('connected', snap('Connected'), 'sing-box', 'rule'));
      await enabledPromise;
      const p2 = ctrl.sync({ active: false });
      resumeEnabled();
      await Promise.all([p1, p2]);
      assert.equal(events.filter(e => e.op === 'publish').length, 0);
      assert.equal(events.filter(e => e.op === 'cancel').length, 1);
    }

    {
      const { port, events } = makePort({
        publish: async () => { throw new Error('ipc down'); },
        cancel: async () => { throw new Error('ipc down'); }
      });
      const ctrl = new contract.VpnNotificationController(port);
      await ctrl.sync(contract.projectVpnNotification('connected', snap('Connected'), 'sing-box', 'rule'));
      assert.equal(ctrl.snapshot().lastErrorCode, 'notification_publish_failed');
      await ctrl.sync({ active: false });
      assert.equal(ctrl.snapshot().lastErrorCode, 'notification_cancel_failed');
      ctrl.dispose();
      await ctrl.sync(contract.projectVpnNotification('connected', snap('Connected'), 'sing-box', 'rule'));
      assert.equal(events.length, 0);
    }
  }

  // 9. DiagnosticReport sanitization & bounds
  {
    const desc = vpn.buildCoreDescriptor(JSON.stringify({
      version: 1, coreId: 'sing-box', familyId: 'sing-box', abi: 'pp-box-6', linked: true
    }));
    const manyLogs = [];
    for (let i = 1; i <= 55; i++) {
      manyLogs.push(`#${i} [info] line-${i} https://user:pass@sub.example/path?token=xyz#frag password=s3cr3t token=abc123`);
    }
    const input = {
      appVersion: '1.0.0',
      core: desc,
      status: 'connected',
      snapshot: {
        phase: 'session',
        session: { operationId: 'op-1', state: 'Connected', error: 'none' },
        reason: ''
      },
      routingMode: 'rule',
      dnsStrategy: 'ipv4_only',
      notificationPermission: 'enabled',
      profileCount: 2,
      hasSelectedProfile: true,
      logs: manyLogs,
      missedLogs: 961
    };
    const report = contract.buildDiagnosticReport(input);
    assert.ok(report.includes('累计未读取日志: 961 条'));
    assert.ok(!contract.buildDiagnosticReport({ ...input, missedLogs: 0 }).includes('累计未读取日志'));
    assert.ok(!contract.buildDiagnosticReport({ ...input, missedLogs: 'secret' }).includes('secret'));
    assert.ok(report.includes('ProxyPane 脱敏诊断报告'));
    assert.ok(report.includes('应用版本: 1.0.0'));
    assert.ok(report.includes('配置概况: count=2 selected=yes'));
    assert.ok(report.includes('能力统计: supported=13 unverified=0 unsupported=0'));
    assert.ok(!report.includes('user:pass') && !report.includes('token=xyz') && !report.includes('#frag')); // rejects: diagnostic report leaks URL query or credentials
    assert.ok(!report.includes('s3cr3t') && !report.includes('abc123')); // rejects: diagnostic report leaks key-value secrets
    assert.ok(!report.includes('line-1\n') && !report.includes('#15 [info]') && report.includes('#55 [info]'));
    assert.ok(report.length <= contract.MAX_DIAGNOSTIC_REPORT_CHARS);

    const passWithAt = contract.sanitizeDiagnosticText('https://user:p@ss@host.example/secret/path?k=v#frag');
    assert.ok(!passWithAt.includes('p@ss') && !passWithAt.includes('secret/path') && !passWithAt.includes('k=v') && !passWithAt.includes('#frag'));
    assert.equal(passWithAt, 'https://<redacted>@host.example/<redacted>');

    const fragOnly = contract.sanitizeDiagnosticText('https://sub.example#secret-frag');
    assert.ok(!fragOnly.includes('secret-frag'));
    assert.equal(fragOnly, 'https://sub.example#<redacted>');

    for (const share of [
      'vmess://eyJhZGQiOiIxLjIuMy40In0=#NodeA',
      'vless://uuid-1234@1.2.3.4:443?security=tls#NodeB',
      'ss://YWVzLTI1Ni1nY206cGFzcw==@1.2.3.4:8388#NodeC',
      'trojan://pass123@1.2.3.4:443?sni=a.com#NodeD',
      'hysteria2://auth@1.2.3.4:443/?obfs=salamander#NodeE'
    ]) {
      const sanitizedShare = contract.sanitizeDiagnosticText(`import ${share} done`);
      assert.ok(!sanitizedShare.includes('1.2.3.4') && !sanitizedShare.includes('Node'));
      assert.ok(sanitizedShare.includes('://<redacted> done'));
    }

    const prefixedKeys = contract.sanitizeDiagnosticText('pre_shared_key=psk_123 access_token=tok_456 keyboard=ok');
    assert.ok(!prefixedKeys.includes('psk_123') && !prefixedKeys.includes('tok_456'));
    assert.ok(prefixedKeys.includes('keyboard=ok'));

    const bearer = contract.sanitizeDiagnosticText('Authorization: Bearer top_secret_jwt');
    assert.ok(!bearer.includes('top_secret_jwt'));
    assert.equal(bearer, 'Authorization: Bearer <redacted>');

    // Embedded quotes and escaped JSON may contain spaces or field separators.
    for (const line of [
      String.raw`{\"password\":\"before\\\" remains\",\"safe\":\"ok\"}`,
      "password=before&remains safe=ok",
      "token=before'quoted'remains safe=ok",
      String.raw`{"password":"before\" remains","safe":"ok"}`,
      String.raw`token='before\' remains' safe=ok`,
      String.raw`{\"apiKey\":\"two remains\"} safe=ok`,
      'auth: Bearer remains; safe=ok',
      'Authorization: Digest username="a;b", nonce=remains; safe=ok'
    ]) {
      const result = contract.sanitizeDiagnosticText(line);
      assert.doesNotMatch(result, /before|remains/);
      assert.match(result, /safe/);
    }
    assert.doesNotMatch(contract.sanitizeDiagnosticText('token="unterminated remains'), /remains/);

    const digest = contract.sanitizeDiagnosticText('Authorization: Digest username=alice, nonce=SUPERSECRET, response=SECRETRESPONSE');
    assert.ok(!digest.includes('alice') && !digest.includes('SUPERSECRET') && !digest.includes('SECRETRESPONSE'));
    assert.equal(digest, 'Authorization: Digest <redacted>');
  }

  // 10. SessionPreferences parsing, bounds, profile cleanup & serialized store writes
  {
    let prefs = contract.defaultSessionPreferences();
    prefs = contract.setPolicyPreference(prefs, {
      routingMode: 'global',
      dnsStrategy: 'prefer_ipv6',
      globalOutbound: 'proxy-group'
    });
    prefs = contract.setProfileNodeSelection(prefs, 'prof_1', 'proxy-group', 'node-a');
    prefs = contract.setProfileNodeSelection(prefs, 'prof_2', 'proxy-group', 'node-b');
    const serialized = contract.serializeSessionPreferences(prefs);
    const roundTrip = contract.parseSessionPreferences(serialized);
    assert.deepEqual(roundTrip.policy, {
      routingMode: 'global',
      dnsStrategy: 'prefer_ipv6',
      globalOutbound: 'proxy-group',
      appProxyMode: 'profile',
      appProxyBundles: []
    });
    assert.deepEqual(contract.getProfileNodeSelections(roundTrip, 'prof_1'), { 'proxy-group': 'node-a' });
    assert.deepEqual(contract.getProfileNodeSelections(roundTrip, 'prof_2'), { 'proxy-group': 'node-b' });

    // Corrupt, wrong-version, or oversized payloads fall back safely to defaults.
    assert.deepEqual(contract.parseSessionPreferences('not-json'), contract.defaultSessionPreferences());
    assert.deepEqual(contract.parseSessionPreferences(JSON.stringify({ version: 99, policy: { routingMode: 'direct' } })),
      contract.defaultSessionPreferences());
    assert.deepEqual(contract.parseSessionPreferences('x'.repeat(contract.MAX_PREF_BYTES + 1)),
      contract.defaultSessionPreferences());

    // Bounds enforcement: cap profiles and groups per profile.
    const bloated = { version: 1, policy: { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' }, nodeSelections: {} };
    for (let i = 0; i < contract.MAX_PREF_PROFILES + 8; i++) {
      bloated.nodeSelections[`prof_${i}`] = { g1: 'n1' };
    }
    const boundedProfiles = contract.parseSessionPreferences(JSON.stringify(bloated));
    assert.equal(Object.keys(boundedProfiles.nodeSelections).length, contract.MAX_PREF_PROFILES);

    const manyGroups = { g0: 'n0' };
    for (let j = 1; j < contract.MAX_PREF_GROUPS_PER_PROFILE + 6; j++) {
      manyGroups[`g_${j}`] = `n_${j}`;
    }
    const boundedGroups = contract.parseSessionPreferences(JSON.stringify({
      version: 1,
      policy: { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' },
      nodeSelections: { prof_1: manyGroups }
    }));
    assert.equal(Object.keys(boundedGroups.nodeSelections['prof_1']).length, contract.MAX_PREF_GROUPS_PER_PROFILE);

    // removeProfilePreferences removes only target profile.
    const cleaned = contract.removeProfilePreferences(roundTrip, 'prof_1');
    assert.deepEqual(contract.getProfileNodeSelections(cleaned, 'prof_1'), {});
    assert.deepEqual(contract.getProfileNodeSelections(cleaned, 'prof_2'), { 'proxy-group': 'node-b' });

    // Serialized store writes: a slow first write must not overwrite a newer update.
    let savedRaw = undefined;
    let releaseFirst;
    let writeCount = 0;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    const store = new contract.SessionPreferencesStore({
      read: async () => savedRaw,
      write: async data => {
        writeCount++;
        if (writeCount === 1) {
          await firstGate;
        }
        savedRaw = data;
      }
    });
    await store.load();
    const p1 = store.updatePolicy({ routingMode: 'direct', dnsStrategy: 'ipv4_only', globalOutbound: '' });
    const p2 = store.updatePolicy({ routingMode: 'global', dnsStrategy: 'ipv6_only', globalOutbound: 'proxy-group' });
    releaseFirst();
    await Promise.all([p1, p2]);
    assert.equal(writeCount, 2);
    assert.deepEqual(contract.parseSessionPreferences(savedRaw).policy, {
      routingMode: 'global',
      dnsStrategy: 'ipv6_only',
      globalOutbound: 'proxy-group',
      appProxyMode: 'profile',
      appProxyBundles: []
    });

    // Backward compatibility: legacy v1 preferences without UI fields preserve policy & nodeSelections.
    const legacyV1 = contract.parseSessionPreferences(JSON.stringify({
      version: 1,
      policy: { routingMode: 'global', dnsStrategy: 'prefer_ipv4', globalOutbound: 'hk-01' },
      nodeSelections: { prof_1: { select: 'hk-01' } }
    }));
    assert.equal(legacyV1.policy.routingMode, 'global');
    assert.deepEqual(legacyV1.nodeSelections, { prof_1: { select: 'hk-01' } });
    assert.equal(legacyV1.themeMode, 'system');
    assert.equal(legacyV1.nodeProbeUrl, contract.DEFAULT_NODE_PROBE_URL);
    assert.equal(legacyV1.nodeLayout, 'grid');
    assert.equal(legacyV1.nodeSortMode, 'default');

    // Invalid UI fields fall back to defaults without wiping valid policy/nodeSelections.
    const invalidUiFields = contract.parseSessionPreferences(JSON.stringify({
      version: 1,
      policy: { routingMode: 'direct', dnsStrategy: 'ipv4_only', globalOutbound: '' },
      nodeSelections: { prof_1: { select: 'node-a' } },
      themeMode: 'neon',
      nodeProbeUrl: 'http://insecure.example.com',
      nodeLayout: 'masonry',
      nodeSortMode: 'random'
    }));
    assert.equal(invalidUiFields.policy.routingMode, 'direct');
    assert.deepEqual(invalidUiFields.nodeSelections, { prof_1: { select: 'node-a' } });
    assert.equal(invalidUiFields.themeMode, 'system');
    assert.equal(invalidUiFields.nodeProbeUrl, contract.DEFAULT_NODE_PROBE_URL);
    assert.equal(invalidUiFields.nodeLayout, 'grid');
    assert.equal(invalidUiFields.nodeSortMode, 'default');

    // UI preference updates round-trip through SessionPreferencesStore and return true on success.
    assert.equal(await store.updateThemeMode('dark'), true);
    assert.equal(await store.updateNodeProbeUrl('https://cp.cloudflare.com/generate_204'), true);
    assert.equal(await store.updateNodeLayout('list'), true);
    assert.equal(await store.updateNodeSortMode('latency_asc'), true);
    assert.equal(await store.setNodeSelection('prof_1', 'Proxy', 'hk-01'), true);
    const reloadedUi = contract.parseSessionPreferences(savedRaw);
    assert.equal(reloadedUi.themeMode, 'dark');
    assert.equal(reloadedUi.nodeProbeUrl, 'https://cp.cloudflare.com/generate_204');
    assert.equal(reloadedUi.nodeLayout, 'list');
    assert.equal(reloadedUi.nodeSortMode, 'latency_asc');

    // Write failures resolve to false (never reject) and track the final write outcome.
    let failWrites = true;
    const failingStore = new contract.SessionPreferencesStore({
      read: async () => undefined,
      write: async () => {
        if (failWrites) {
          throw new Error('disk_full');
        }
      }
    });
    assert.equal(await failingStore.updatePolicy({ routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' }), false);
    assert.equal(await failingStore.setNodeSelection('prof_1', 'Proxy', 'jp-01'), false);
    failWrites = false;
    assert.equal(await failingStore.setNodeSelection('prof_1', 'Proxy', 'hk-01'), true);
  }

  // 11. Serial batched probe & structured latency ordering
  {
    const ids = Array.from({ length: 70 }, (_, i) => `node-${i}`);
    const batches = [];
    const summary = await contract.runBatchedProbe({
      nodeIds: ids,
      url: contract.DEFAULT_NODE_PROBE_URL,
      timeoutMs: 3000,
      probeBatch: async (batchIds) => {
        batches.push(batchIds.length);
        return {
          results: batchIds.map((id, idx) => ({ nodeId: id, delayMs: idx === 0 ? 40 : null, errorCode: idx === 0 ? '' : 'timeout' }))
        };
      },
      isCancelled: () => false
    });
    assert.deepEqual(batches, [32, 32, 6]);
    assert.equal(summary.completed, 70);
    assert.equal(summary.cancelled, false);
    assert.equal(summary.busy, false);

    // Cancellation stops subsequent batches
    let cancelAfterFirst = false;
    const cancelBatches = [];
    const cancelledSummary = await contract.runBatchedProbe({
      nodeIds: ids,
      url: contract.DEFAULT_NODE_PROBE_URL,
      timeoutMs: 3000,
      probeBatch: async (batchIds) => {
        cancelBatches.push(batchIds.length);
        cancelAfterFirst = true;
        return { results: batchIds.map(id => ({ nodeId: id, delayMs: 20, errorCode: '' })) };
      },
      isCancelled: () => cancelAfterFirst
    });
    assert.deepEqual(cancelBatches, [32]);
    assert.equal(cancelledSummary.cancelled, true);

    // probe_busy stops cleanly
    const busySummary = await contract.runBatchedProbe({
      nodeIds: ids,
      url: contract.DEFAULT_NODE_PROBE_URL,
      timeoutMs: 3000,
      probeBatch: async () => { throw new Error('probe_busy'); },
      isCancelled: () => false
    });
    assert.equal(busySummary.busy, true);

    // Structured latency sort order: ok(38ms) < unprobed < timeout
    const okLat = contract.toStructuredLatency({ nodeId: 'a', delayMs: 38, errorCode: '' });
    const unprobedLat = contract.toStructuredLatency({ nodeId: 'b', delayMs: null, errorCode: '' });
    const timeoutLat = contract.toStructuredLatency({ nodeId: 'c', delayMs: null, errorCode: 'timeout' });
    const sorted = [timeoutLat, unprobedLat, okLat].sort(contract.compareLatencyAsc);
    assert.deepEqual(sorted.map(x => x.status), ['ok', 'unprobed', 'timeout']);
  }

  // 12. R3: Single-owner SessionOperationExecutor reconnect (no self-blocking busy guard)
  {
    let flags = { connectBusy: false, stopBusy: false, switchingPolicy: false };
    let stops = 0;
    let starts = 0;
    let settles = 0;
    const exec = new contract.SessionOperationExecutor(
      () => flags,
      (b) => { flags.connectBusy = b; },
      (b) => { flags.stopBusy = b; }
    );
    const ok = await exec.runReconnect(
      async () => {
        // Inner disconnect must NOT be blocked by connectBusy === true.
        assert.equal(flags.connectBusy, true);
        stops++;
        return true;
      },
      async () => { settles++; },
      async () => {
        // Inner connect must NOT re-check connectBusy === true.
        assert.equal(flags.connectBusy, true);
        starts++;
        return true;
      }
    );
    assert.equal(ok, true); // rejects: reconnect skips connect when connectBusy is true
    assert.equal(stops, 1);
    assert.equal(starts, 1);
    assert.equal(settles, 1);
    assert.equal(flags.connectBusy, false);

    // Failed disconnect aborts start and clears connectBusy.
    const aborted = await exec.runReconnect(
      async () => { stops++; return false; },
      async () => { settles++; },
      async () => { starts++; return true; }
    );
    assert.equal(aborted, false);
    assert.equal(stops, 2);
    assert.equal(starts, 1);
    assert.equal(settles, 1);
    assert.equal(flags.connectBusy, false);

    // Concurrent reconnect while connectBusy is true is rejected.
    flags.connectBusy = true;
    const reentrant = await exec.runReconnect(
      async () => { stops++; return true; },
      async () => { settles++; },
      async () => { starts++; return true; }
    );
    assert.equal(reentrant, false);
    assert.equal(stops, 2);
    assert.equal(starts, 1);
    flags.connectBusy = false;
  }

  // 13. R4: Online node selection persists to running profile identity & skips if identity changes mid-flight
  {
    const persisted = [];
    let currentIdentity = { profileId: 'prof-A', operationId: 'op-1' };
    // Even if selectedProfileId is prof-B, online selection persists to running profile prof-A.
    const applied = await contract.executeOnlineNodeSelection({
      groupId: 'proxy',
      nodeId: 'hk-01',
      captured: { profileId: contract.resolveOnlineProfileId('prof-A'), operationId: 'op-1' },
      getCurrent: () => currentIdentity,
      selectNode: async () => {},
      persist: async (pId, gId, nId) => { persisted.push({ pId, gId, nId }); }
    });
    assert.equal(applied, true);
    assert.deepEqual(persisted, [{ pId: 'prof-A', gId: 'proxy', nId: 'hk-01' }]);

    // If session operationId or runningProfileId changes during async selectNode, persistence is skipped.
    const staleResult = await contract.executeOnlineNodeSelection({
      groupId: 'proxy',
      nodeId: 'jp-01',
      captured: { profileId: 'prof-A', operationId: 'op-1' },
      getCurrent: () => currentIdentity,
      selectNode: async () => {
        currentIdentity = { profileId: 'prof-B', operationId: 'op-2' };
      },
      persist: async (pId, gId, nId) => { persisted.push({ pId, gId, nId }); }
    });
    assert.equal(staleResult, false); // rejects: online node selection ignores identity change
    assert.equal(persisted.length, 1);
  }

  // 14. UiSessionCoordinator.syncOnForeground() verifies active/syncing sessions and skips idle ones.
  {
    let verifyCalls = 0;
    let isConnected = false;
    let connStatus = 'disconnected';
    const ctrl = new contract.UiSessionCoordinator({
      coreDescriptor: contract.unavailableCoreDescriptor('sing-box'),
      client: {
        isConnected: () => isConnected,
        getConnectionStatus: () => connStatus,
        attach: async () => undefined,
        verifyConnection: async () => { verifyCalls += 1; return undefined; },
        connectWithRetry: async () => {},
        subscribe: async () => {},
        start: async () => { throw new Error('unused'); },
        stop: async () => ({ ended: true }),
        selectNode: async () => { throw new Error('unused'); },
        setMode: async () => {}
      },
      getEndpoint: () => '/tmp/sock',
      getRevision: () => 'rev-1',
      getSelectedProfileRef: () => 'p1:r1',
      startVpnExtension: async () => {},
      validateProfilePolicy: async () => '',
      persistPolicy: async () => {},
      persistNodeSelection: async () => {},
      generateOperationId: () => 'op-1',
      delay: async () => {},
      onStateChange: () => {},
      onShow: () => {},
      onNotificationSync: () => {},
      onNotificationReconcileStartup: () => {},
      onResetLogs: () => {},
      onProcessEvent: () => {},
      onAutoLogSync: () => {},
      onNodesRefresh: () => {},
      onNodesClear: () => {},
      onReplaySavedNodes: () => {},
      onRequestGlobalExitSheet: () => {}
    });

    ctrl.syncOnForeground();
    assert.equal(verifyCalls, 0);

    isConnected = true;
    connStatus = 'connected';
    ctrl.observeStatus('connected');
    ctrl.syncOnForeground();
    assert.equal(verifyCalls, 1);
    ctrl.dispose();
  }

  // 15. Foreground silent-traffic watchdog probes once when traffic stops, and pauses on background.
  {
    let verifyCalls = 0;
    const ctrl = new contract.UiSessionCoordinator({
      coreDescriptor: contract.unavailableCoreDescriptor('sing-box'),
      foregroundSilentMs: 25,
      client: {
        isConnected: () => true,
        getConnectionStatus: () => 'connected',
        attach: async () => undefined,
        verifyConnection: async () => { verifyCalls += 1; return undefined; },
        connectWithRetry: async () => {},
        subscribe: async () => {},
        start: async () => { throw new Error('unused'); },
        stop: async () => ({ ended: true }),
        selectNode: async () => { throw new Error('unused'); },
        setMode: async () => {}
      },
      getEndpoint: () => '/tmp/sock',
      getRevision: () => 'rev-1',
      getSelectedProfileRef: () => 'p1:r1',
      startVpnExtension: async () => {},
      validateProfilePolicy: async () => '',
      persistPolicy: async () => {},
      persistNodeSelection: async () => {},
      generateOperationId: () => 'op-1',
      delay: async () => {},
      onStateChange: () => {},
      onShow: () => {},
      onNotificationSync: () => {},
      onNotificationReconcileStartup: () => {},
      onResetLogs: () => {},
      onProcessEvent: () => {},
      onAutoLogSync: () => {},
      onNodesRefresh: () => {},
      onNodesClear: () => {},
      onReplaySavedNodes: () => {},
      onRequestGlobalExitSheet: () => {}
    });

    ctrl.observeSnapshot({ phase: 'session', session: { operationId: 'op-1', state: 'Connected', error: 'none' }, reason: '' });
    ctrl.observeStatus('connected');
    ctrl.syncOnForeground(); // 1st call from immediate foreground sync
    assert.equal(verifyCalls, 1);

    // Traffic resets the silent timer; while traffic keeps arriving, no extra probe runs.
    await new Promise(r => setTimeout(r, 15));
    ctrl.observeTraffic({ available: true, rxBytes: 10, txBytes: 10, rxRateBps: 10, txRateBps: 10, uptimeMs: 1000 });
    assert.equal(verifyCalls, 1);

    // Silence past foregroundSilentMs (25ms) triggers one probe.
    await new Promise(r => setTimeout(r, 40));
    assert.equal(verifyCalls, 2);

    // Backgrounding cancels the timer so silence in background triggers zero probes.
    ctrl.observeTraffic({ available: true, rxBytes: 20, txBytes: 20, rxRateBps: 10, txRateBps: 10, uptimeMs: 2000 });
    ctrl.pauseForegroundSync();
    await new Promise(r => setTimeout(r, 40));
    assert.equal(verifyCalls, 2);
    ctrl.dispose();
  }

  assert.equal(contract.describeUserError('policy_direct_unsupported'), '当前配置不支持直连模式');
  assert.equal(contract.describeUserError('unsupported:policy.direct_unsupported'), '当前配置不支持直连模式');

  const sessionCtrlMod = require(path.join(path.dirname(require.resolve('@proxypane/contract')), 'UiSessionController.js'));
  const resolvedDirectUnsupported = sessionCtrlMod.resolvePolicyForRouting(
    { routingMode: 'direct', dnsStrategy: 'profile', globalOutbound: '' },
    {
      ruleSupported: true,
      globalSupported: true,
      globalReason: '',
      globalCandidates: ['hk-01'],
      defaultGlobalOutbound: 'hk-01',
      globalSelectorTag: 'Proxy',
      globalSelectorInternal: false,
      directSupported: false,
      directReason: 'policy.direct_unsupported',
      dnsStrategySupported: true,
      dnsReason: ''
    }
  );
  assert.equal(resolvedDirectUnsupported.routingMode, 'rule');

  // Per-app proxy policy validation, summary formatting, and separate bypass/only persistence.
  assert.equal(contract.validSessionPolicy({
    routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '',
    appProxyMode: 'except', appProxyBundles: ['com.tencent.wechat', 'com.alipay.mobile.client']
  }), true);
  assert.equal(contract.validSessionPolicy({
    routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '',
    appProxyMode: 'only', appProxyBundles: ['bad']
  }), false);
  assert.equal(contract.validSessionPolicy({
    routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '',
    appProxyMode: 'only', appProxyBundles: ['com.example.dup', 'com.example.dup']
  }), false);
  assert.equal(contract.validSessionPolicy({
    routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '',
    appProxyMode: 'all', appProxyBundles: ['com.example.app']
  }), false);
  assert.equal(contract.formatAppProxySummary('profile', 0), '跟随配置');
  assert.equal(contract.formatAppProxySummary('all', 0), '全部应用');
  assert.equal(contract.formatAppProxySummary('except', 3), '已绕过 3 个应用');
  assert.equal(contract.formatAppProxySummary('only', 2), '仅代理 2 个应用');
  assert.equal(contract.sameAppProxyPolicy(
    { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '', appProxyMode: 'except', appProxyBundles: ['com.example.b', 'com.example.a'] },
    { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '', appProxyMode: 'except', appProxyBundles: ['com.example.a', 'com.example.b'] }
  ), true);
  assert.equal(contract.sameAppProxyPolicy(
    { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '', appProxyMode: 'except', appProxyBundles: ['com.example.a'] },
    { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '', appProxyMode: 'except', appProxyBundles: ['com.example.b'] }
  ), false);

  let prefs = contract.defaultSessionPreferences();
  prefs = contract.setAppProxyPreference(
    prefs,
    { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '', appProxyMode: 'except', appProxyBundles: ['com.tencent.wechat'] },
    ['com.tencent.wechat', 'invalid_pkg', 'com.tencent.wechat'],
    ['com.example.onlyone']
  );
  const reparsedPrefs = contract.parseSessionPreferences(contract.serializeSessionPreferences(prefs));
  assert.deepEqual(reparsedPrefs.appProxyBypassBundles, ['com.tencent.wechat']);
  assert.deepEqual(reparsedPrefs.appProxyOnlyBundles, ['com.example.onlyone']);
  assert.equal(reparsedPrefs.policy.appProxyMode, 'except');
  assert.deepEqual(reparsedPrefs.policy.appProxyBundles, ['com.tencent.wechat']);
  // Switching to 'profile' via setPolicyPreference must preserve both saved bypass & only lists.
  const afterModeSwitch = contract.setPolicyPreference(reparsedPrefs, {
    routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '', appProxyMode: 'profile', appProxyBundles: []
  });
  assert.deepEqual(afterModeSwitch.appProxyBypassBundles, ['com.tencent.wechat']);
  assert.deepEqual(afterModeSwitch.appProxyOnlyBundles, ['com.example.onlyone']);

  // Connections contract helpers (Stage 1)
  assert.equal(contract.formatCompactBytes('0'), '0 B');
  assert.equal(contract.formatCompactBytes('bad'), '0 B');
  assert.equal(contract.formatCompactBytes('512'), '512 B');
  assert.equal(contract.formatCompactBytes('1023'), '1023 B');
  assert.equal(contract.formatCompactBytes('1024'), '1.0 KB');
  assert.equal(contract.formatCompactBytes('1536'), '1.5 KB');
  assert.equal(contract.formatCompactBytes('102400'), '100 KB');
  assert.equal(contract.formatCompactBytes('9007199254740993'), '8192 TB');

  assert.equal(contract.formatConnectionDuration(-10), '0s');
  assert.equal(contract.formatConnectionDuration(45000), '45s');
  assert.equal(contract.formatConnectionDuration(125000), '2m 5s');
  assert.equal(contract.formatConnectionDuration(3720000), '1h 2m');

  assert.equal(contract.formatClockTime(0, true), '—');
  assert.equal(contract.formatClockTime(NaN, false), '—');
  const sampleEpoch = new Date(2026, 11, 7, 9, 5, 7).getTime();
  assert.equal(contract.formatClockTime(sampleEpoch, false), '09:05');
  assert.equal(contract.formatClockTime(sampleEpoch, true), '09:05:07');

  assert.equal(contract.formatConnectionChain(['🇭🇰 香港 01', '⚡ 自动选择', '🚀 节点选择'], 'fallback'),
    '🚀 节点选择 → ⚡ 自动选择 → 🇭🇰 香港 01');
  assert.equal(contract.formatConnectionChain([], 'direct'), 'direct');
  assert.equal(contract.formatConnectionChain([], ''), '—');

  const connActiveDown = {
    id: 'c1',
    domain: 'api.github.com',
    destination: '140.82.114.6:443',
    source: '172.19.0.1:51420',
    network: 'tcp',
    ipVersion: 4,
    protocol: 'tls',
    inbound: 'tun-in',
    inboundType: 'tun',
    rule: 'domain_suffix=github.com',
    outbound: '🇭🇰 香港 01',
    outboundType: 'vless',
    chain: ['🇭🇰 香港 01', '🚀 节点选择'],
    uploadBytes: '412000',
    downloadBytes: '2540000',
    uploadRate: '18400',
    downloadRate: '132000',
    createdAtMs: sampleEpoch,
    closedAtMs: null
  };
  const connActiveUpOnly = {
    ...connActiveDown,
    id: 'c2',
    domain: 'upload.example.com',
    uploadBytes: '50000',
    downloadBytes: '100000',
    uploadRate: '20480',
    downloadRate: '0',
    createdAtMs: sampleEpoch + 1000
  };
  const connActiveIdle = {
    ...connActiveDown,
    id: 'c3',
    domain: '',
    destination: '1.1.1.1:443',
    network: 'udp',
    protocol: 'quic',
    outbound: 'direct',
    outboundType: 'direct',
    chain: ['direct'],
    rule: 'final',
    uploadBytes: '1024',
    downloadBytes: '2048',
    uploadRate: '0',
    downloadRate: '0',
    createdAtMs: sampleEpoch + 2000
  };
  const connClosedIpSame = {
    ...connActiveDown,
    id: 'c4',
    domain: '1.1.1.1',
    destination: '1.1.1.1:443',
    outbound: 'reject',
    outboundType: 'block',
    chain: ['reject'],
    rule: 'domain_suffix=metrics.example.com',
    uploadBytes: '0',
    downloadBytes: '0',
    uploadRate: '0',
    downloadRate: '0',
    createdAtMs: sampleEpoch - 10000,
    closedAtMs: sampleEpoch + 17000
  };
  const connIpv6Same = {
    ...connActiveDown,
    id: 'c5',
    domain: '2606:4700::1',
    destination: '[2606:4700::1]:443',
    ipVersion: 6,
    createdAtMs: sampleEpoch - 5000,
    closedAtMs: null
  };

  assert.equal(contract.hasDistinctDomain(connActiveDown), true);
  assert.equal(contract.displayConnectionTitle(connActiveDown), 'api.github.com');
  assert.equal(contract.hasDistinctDomain(connActiveIdle), false);
  assert.equal(contract.displayConnectionTitle(connActiveIdle), '1.1.1.1:443');
  assert.equal(contract.hasDistinctDomain(connClosedIpSame), false);
  assert.equal(contract.displayConnectionTitle(connClosedIpSame), '1.1.1.1:443');
  assert.equal(contract.hasDistinctDomain(connIpv6Same), false);
  assert.equal(contract.displayConnectionTitle(connIpv6Same), '[2606:4700::1]:443');

  assert.equal(contract.formatTransportLabel(connActiveDown), 'TCP · IPv4 · TLS');
  assert.equal(contract.formatTransportLabel(connIpv6Same), 'TCP · IPv6 · TLS');
  assert.equal(contract.formatInboundLabel(connActiveDown), 'tun/tun-in');

  const cursor = '00000000-0000-4000-8000-000000000001';
  const frame = args => JSON.stringify({ v: 2, id: 1, epoch: cursor, m: 'connections', connections: args });
  for (const args of [{ action: 'list' }, { action: 'list', cursor, page: 1 }, { action: 'close', id: cursor },
    { action: 'clear_closed' }, { action: 'close_all' }]) {
    assert.deepEqual(contract.parseRequest(frame(args)).connections, args);
  }
  for (const args of [{ action: 'close' }, { action: 'close_all', id: cursor }, { action: 'list', page: 1 }]) {
    assert.throws(() => contract.parseRequest(frame(args)), /invalid_request/);
  }
  const record = { ...connActiveDown, id: cursor };
  const page = { records: [record], cursor, next: -1 };
  assert.deepEqual(contract.parseConnectionPageJson(JSON.stringify(page)), page);
  assert.throws(() => contract.parseConnectionPageJson(JSON.stringify({
    ...page, records: [{ ...record, downloadBytes: '18446744073709551616' }]
  })), /invalid_connection_page/);

  const pDown = contract.presentConnectionRow(connActiveDown, sampleEpoch + 65000);
  assert.equal(pDown.rightTopText, '↑ 18.0 KB/s · ↓ 129 KB/s');
  assert.equal(pDown.rightTopMuted, false);
  assert.equal(pDown.metaTail, '1m 5s');
  assert.equal(pDown.isRejected, false);

  const pUpOnly = contract.presentConnectionRow(connActiveUpOnly, sampleEpoch + 10000);
  assert.equal(pUpOnly.rightTopText, '↑ 20.0 KB/s');
  assert.equal(pUpOnly.rightTopMuted, false);

  const pIdle = contract.presentConnectionRow(connActiveIdle, sampleEpoch + 12000);
  assert.equal(pIdle.rightTopText, '空闲');
  assert.equal(pIdle.rightTopMuted, true);
  assert.equal(pIdle.totalsText, '↑ 1.0 KB · ↓ 2.0 KB');

  const pClosed = contract.presentConnectionRow(connClosedIpSame, sampleEpoch + 99000);
  assert.equal(pClosed.rightTopText, '09:04:57');
  assert.equal(pClosed.rightTopMuted, true);
  assert.equal(pClosed.metaTail, '27s');
  assert.equal(pClosed.isRejected, true);

  const allConns = [connActiveDown, connActiveUpOnly, connActiveIdle, connClosedIpSame];
  assert.deepEqual(contract.countConnections(allConns), { active: 3, closed: 1, all: 4 });
  assert.equal(contract.matchesConnectionSearch(connActiveIdle, 'network:udp quic'), true);
  assert.equal(contract.matchesConnectionSearch(connActiveDown, 'outbound:节点选择'), true);
  assert.equal(contract.matchesConnectionSearch(connActiveDown, 'rule:github'), true);
  assert.equal(contract.matchesConnectionSearch(connActiveDown, 'network:'), true);
  assert.equal(contract.matchesConnectionSearch(connActiveDown, 'network:udp'), false);

  const sortedRate = contract.filterAndSortConnections(allConns, 'active', '', 'rate');
  assert.deepEqual(sortedRate.map((c) => c.id), ['c1', 'c2', 'c3']);
  const sortedTotal = contract.filterAndSortConnections(allConns, 'all', '', 'total');
  assert.deepEqual(sortedTotal.map((c) => c.id), ['c1', 'c2', 'c3', 'c4']);
  const sortedDate = contract.filterAndSortConnections(allConns, 'all', '', 'date');
  assert.deepEqual(sortedDate.map((c) => c.id), ['c3', 'c2', 'c1', 'c4']);
  // Does not mutate input array
  assert.deepEqual(allConns.map((c) => c.id), ['c1', 'c2', 'c3', 'c4']);

  assert.deepEqual(contract.formatAppProxyBento('profile', 0), { modeLabel: '跟随配置', listLabel: '配置默认' });
  assert.deepEqual(contract.formatAppProxyBento('all', 0), { modeLabel: '全部应用', listLabel: '不限' });
  assert.deepEqual(contract.formatAppProxyBento('except', 0), { modeLabel: '绕过指定', listLabel: '未添加' });
  assert.deepEqual(contract.formatAppProxyBento('except', 3), { modeLabel: '绕过指定', listLabel: '3 个' });
  assert.deepEqual(contract.formatAppProxyBento('only', 2), { modeLabel: '仅代理指定', listLabel: '2 个' });

  console.log('PASS: ui contract, capability gating, formatting, policy switch, notification, diagnostic and preferences tests');
}

Promise.resolve().then(main).catch(require('../mutation_failure.cjs'));
