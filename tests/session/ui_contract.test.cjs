// Contract tests for CoreDescriptor capability gating and UiFormat (64-bit bytes, duration,
// service state labels, button gating, and sanitized user error mapping).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('./resolve.cjs');
const contract = require('@proxypane/contract');
const vpn = require('@proxypane/vpn');

function main() {
  // 1. buildCoreDescriptor: valid linked sing-box descriptor matches config/cores.json
  {
    const cores = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../config/cores.json'), 'utf8'));
    const singBoxEntry = cores.cores.find(c => c.id === 'sing-box');
    assert.ok(singBoxEntry);
    const raw = JSON.stringify({
      version: 1,
      coreId: 'sing-box',
      familyId: 'sing-box',
      abi: 'pp-box-2',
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
    for (const key of ['tunFd', 'egressBypass', 'tcp', 'udp', 'traffic', 'groups', 'nodeSelection', 'probe', 'routingModes', 'dnsPolicy']) {
      assert.equal(contract.isControlEnabled(desc, key), true, key);
    }
    for (const key of ['ipv6', 'networkChange']) {
      assert.equal(contract.isControlEnabled(desc, key), false, key); // rejects: capability gate enables unverified controls
    }
    assert.equal(contract.capabilityOf(desc, 'ipv6').support, 'unverified');
    assert.equal(contract.capabilityOf(desc, 'groups').support, 'supported');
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
  assert.equal(contract.isControlEnabled({ // rejects: capability gate ignores linked flag
    familyId: 'sing-box',
    coreId: 'sing-box',
    coreVersion: '1',
    coreRevision: 'abc',
    bridgeAbiVersion: 'pp-box-2',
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
  assert.equal(contract.formatByteCount('1048571'), '1.00 MiB'); // rejects: byte formatter overflows to 1024 KiB
  assert.equal(contract.formatByteCount('1048575'), '1.00 MiB');
  assert.equal(contract.formatByteCount('1048576'), '1.00 MiB');
  assert.equal(contract.formatByteCount('1073741823'), '1.00 GiB');
  assert.equal(contract.formatByteCount('1073741824'), '1.00 GiB');
  assert.equal(contract.formatByteCount('1099511627775'), '1.00 TiB');
  assert.equal(contract.formatByteCount('1099511627776'), '1.00 TiB');
  assert.equal(contract.formatByteCount('18446744073709551615'), '16777216.00 TiB');
  let invalidBytes;
  assert.doesNotThrow(() => { invalidBytes = contract.formatByteCount('abc'); }); // rejects: byte formatter accepts invalid byte string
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

  assert.equal(contract.formatServiceStateLabel('disconnected', undefined), '未连接'); // rejects: disconnected status shown as connected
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
  assert.equal(contract.canStopConnection('syncing', undefined), true); // rejects: stop button disabled while IPC syncing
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
  const unknown = contract.describeUserError('secret-token-xyz-123');
  assert.ok(unknown.length > 0 && !unknown.includes('secret-token-xyz-123')); // rejects: user error echoes raw unknown code
  for (const code of [
    'not_running', 'group_not_found', 'group_not_selectable', 'node_not_found', 'probe_busy', 'cancelled',
    'unsupported', 'policy_global_no_proxy', 'policy_global_ambiguous', 'policy_global_outbound', 'invalid_policy'
  ]) {
    assert.notEqual(contract.describeUserError(code), unknown, code);
  }

  // 7. formatProbeDelay & RoutingPolicy helpers
  assert.equal(contract.formatProbeDelay(42), '42 ms');
  assert.equal(contract.formatProbeDelay(null), '未测速'); // rejects: probe delay formatter treats null as 0 ms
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

  console.log('PASS: ui contract, capability gating, and formatting tests');
}

Promise.resolve().then(main).catch(require('../mutation_failure.cjs'));
