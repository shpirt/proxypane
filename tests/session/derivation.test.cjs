// Profile-to-tunnel derivation (SingBoxProfile), the platform mapping (HarmonyVpnConfig.ets,
// transpiled) and ProfilePreparation with injected store, directory and native fakes. No network.
const assert = require('node:assert/strict');
const { load } = require('./resolve.cjs');
const contract = require('@proxypane/contract');
const {
  analyzeProfileGroups, analyzeProfileRouting, analyzeSingBoxGroups, analyzeSingBoxRouting, deriveSingBox, DerivationError,
  MAX_CONFIG_BYTES, checkProfile, deriveProfileCheck
} = require('@proxypane/vpn');
const { ProfilePreparation } = load('ProfilePreparation.js');
const { ResourceSessionDriver } = load('ResourceSessionDriver.js');
const { toVpnConfig } = load('HarmonyVpnConfig.js');

const outbound = { type: 'vless', tag: 'proxy', server: '192.0.2.10', server_port: 443, uuid: 'placeholder' };
function profile(extra = {}) {
  return {
    log: { level: 'info' },
    dns: { servers: [{ type: 'udp', tag: 'bootstrap', server: '223.5.5.5' }] },
    outbounds: [outbound, { type: 'direct', tag: 'direct' }],
    route: { rules: [{ ip_cidr: ['192.0.2.20/32'], action: 'route', outbound: 'direct' }], final: 'proxy' },
    ...extra
  };
}
const optionsOf = config => JSON.parse(config).options;
const body = value => JSON.stringify(value);
function refused(value, code) {
  assert.throws(() => deriveSingBox(typeof value === 'string' ? value : body(value)),
    error => error instanceof DerivationError && error.code === code, code);
}
const hasRoute = (plan, address) => plan.routes.some(r => r.address === address && r.prefixLength === 0);

async function main() {
  {
    let derived;
    assert.doesNotThrow(() => { derived = deriveSingBox(body(profile())); }); // rejects: plan without the IPv6 default route
    const config = optionsOf(derived.config);
    // TunnelPlan: both stacks claimed with defaults (ADR 0008); VPN DNS inside the IPv4 TUN prefix.
    contract.checkTunnelPlan(derived.plan);
    assert.ok(hasRoute(derived.plan, '0.0.0.0') && hasRoute(derived.plan, '::'));
    assert.deepEqual(derived.plan.ipv4, { address: '172.19.0.1', prefixLength: 30 });
    assert.deepEqual(derived.plan.ipv6, { address: 'fdfe:dcba:9876::1', prefixLength: 126 });
    assert.deepEqual(derived.plan.dnsServers, ['172.19.0.2']);
    // The core gets exactly one platform-owned tun inbound on the plan's addresses and MTU.
    assert.deepEqual(config.inbounds, [{ type: 'tun', tag: 'tun-in', address: ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
      mtu: derived.plan.mtu, stack: 'system', dns_mode: 'disabled' }]);
    assert.equal(config.route.auto_detect_interface, true); // rejects: leave interface control to the profile
    assert.deepEqual(config.route.rules[0], // rejects: omit the VPN DNS hijack rule
      { inbound: ['tun-in'], ip_cidr: ['172.19.0.2/32'], port: [53], action: 'hijack-dns' });
    assert.deepEqual(config.route.rules.slice(1), [
      { ip_cidr: ['192.0.2.20/32'], action: 'route', outbound: 'direct', clash_mode: 'rule' },
      { clash_mode: 'direct', action: 'route', outbound: 'direct' },
      { clash_mode: 'global', action: 'route', outbound: 'proxy' }
    ]);
    assert.equal(config.route.final, 'proxy');
    assert.deepEqual(config.outbounds, profile().outbounds);
    assert.deepEqual(derived.notes, []);
  }
  {
    // A profile's own tun inbound keeps its tag; platform-owned fields are replaced and reported.
    const derived = deriveSingBox(body(profile({ inbounds: [{ type: 'tun', tag: 'tun', address: ['10.0.0.1/24'],
      loopback_address: ['10.0.0.2'], auto_route: true, strict_route: true, mtu: 9000, stack: 'gvisor' }] })));
    const config = optionsOf(derived.config);
    assert.equal(config.inbounds.length, 1);
    assert.equal(config.inbounds[0].tag, 'tun');
    assert.deepEqual(config.inbounds[0].address, ['172.19.0.1/30', 'fdfe:dcba:9876::1/126']);
    assert.equal(config.inbounds[0].loopback_address, undefined);
    assert.equal(config.inbounds[0].auto_route, undefined);
    assert.equal(config.inbounds[0].stack, 'system');
    assert.deepEqual(config.route.rules[0].inbound, ['tun']);
    assert.deepEqual(derived.notes.sort(), ['ignored:inbounds[0].unknown_field',
      'overridden:inbounds[0].address', 'overridden:inbounds[0].auto_route',
      'overridden:inbounds[0].mtu', 'overridden:inbounds[0].stack', 'overridden:inbounds[0].strict_route']);
  }
  {
    // exclude_package -> 'except', include_package (single string accepted, duplicates folded) -> 'only'.
    const except = deriveSingBox(body(profile({ inbounds: [{ type: 'tun', exclude_package: ['com.example.a', 'com.example.b'] }] })));
    assert.deepEqual(except.plan.apps, { mode: 'except', bundles: ['com.example.a', 'com.example.b'] });
    assert.deepEqual(except.notes, ['note:inbounds[0].exclude_package_as_harmony_bundle_names']);
    assert.equal(optionsOf(except.config).inbounds[0].exclude_package, undefined); // the platform applies it
    const only = deriveSingBox(body(profile({ inbounds: [{ type: 'tun', include_package: 'com.example.a' }] })));
    assert.deepEqual(only.plan.apps, { mode: 'only', bundles: ['com.example.a'] });
    const twice = deriveSingBox(body(profile({ inbounds: [{ type: 'tun', include_package: ['com.example.a', 'com.example.a'] }] })));
    assert.deepEqual(twice.plan.apps.bundles, ['com.example.a']);
    assert.deepEqual(deriveSingBox(body(profile())).plan.apps, { mode: 'all', bundles: [] });
    // UI preview uses the same validated, normalized scope as the unmodified tunnel plan.
    const scope = rules => analyzeSingBoxRouting(body(profile({ inbounds: [{ type: 'tun', ...rules }] }))).profileApps;
    assert.deepEqual(scope({ exclude_package: ['com.example.b', 'com.example.a'] }), except.plan.apps);
    assert.deepEqual(scope({ include_package: ['com.example.a', 'com.example.a'] }), only.plan.apps);
    assert.deepEqual(scope({}), { mode: 'all', bundles: [] });
    assert.equal(scope({ include_package: 'bad' }), undefined);
    assert.equal(scope({ include_package: 'com.example.a', exclude_package: 'com.example.b' }), undefined);
  }
  // type="local" is served via harmonyLocalTransport (pp-box-4) over protected sockets using physical DNS servers.
  {
    const localDns = deriveSingBox(body(profile({ dns: { servers: [{ type: 'local', tag: 'local-dns' }] } })));
    assert.equal(optionsOf(localDns.config).dns.servers[0].type, 'local');
  }
  // dhcp/mdns query through named interfaces without per-socket protection; untyped or 'legacy' servers are refused.
  for (const server of [{ type: 'dhcp', tag: 'd' }, { type: 'mdns', tag: 'm' }, { address: 'local', tag: 'l' },
    { type: 'legacy', address: '1.1.1.1' }, { server: '1.1.1.1' }, { type: '', server: '1.1.1.1' }]) {
    refused(profile({ dns: { servers: [{ type: 'udp', server: '223.5.5.5' }, server] } }), 'unsupported:dns.servers[1].type'); // rejects: accept interface-bound resolvers
  }
  {
    const minimal = deriveSingBox(body({ dns: { servers: [{ type: 'https', server: '1.1.1.1' }] } }));
    assert.deepEqual(minimal.notes, ['default:route.final']);
    assert.equal(optionsOf(minimal.config).route.rules.length, 3);
  }
  // Refusals: anything the platform cannot honour or that would leave the per-socket protection.
  refused('not json', 'invalid:json');
  refused('[]', 'invalid:root');
  // Desktop / cross-platform fields are picked up by allowlist or ignored with explicit notes (never silently dropped).
  {
    const mixed = deriveSingBox(body(profile({ inbounds: [{ type: 'mixed', listen: '127.0.0.1', listen_port: 7890 }] })));
    assert.equal(optionsOf(mixed.config).inbounds.length, 1);
    assert.equal(optionsOf(mixed.config).inbounds[0].type, 'tun');
    assert.ok(mixed.notes.includes('ignored:inbounds[0].non_tun')); // rejects: accept a listening inbound
  }
  {
    const extraTun = deriveSingBox(body(profile({ inbounds: [{ type: 'tun' }, { type: 'tun' }] })));
    assert.equal(optionsOf(extraTun.config).inbounds.length, 1);
    assert.ok(extraTun.notes.includes('ignored:inbounds[1].extra_tun'));
  }
  {
    const uidTun = deriveSingBox(body(profile({ inbounds: [{ type: 'tun', include_uid: [10000] }] })));
    assert.ok(uidTun.notes.includes('ignored:inbounds[0].include_uid'));
  }
  {
    const routeExcl = deriveSingBox(body(profile({ inbounds: [{ type: 'tun', route_exclude_address: ['10.0.0.0/8'] }] })));
    assert.ok(routeExcl.notes.includes('ignored:inbounds[0].route_exclude_address'));
  }
  // App lists map to the platform's lists; both at once, empty or malformed names are refused.
  refused(profile({ inbounds: [{ type: 'tun', include_package: ['com.example.a'], exclude_package: ['com.example.b'] }] }),
    'unsupported:inbounds[0].include_package+exclude_package');
  refused(profile({ inbounds: [{ type: 'tun', exclude_package: [] }] }), 'invalid:inbounds[0].exclude_package');
  refused(profile({ inbounds: [{ type: 'tun', exclude_package: ['com.example.ok', 'x'] }] }),
    'invalid:inbounds[0].exclude_package[1]');
  refused(profile({ inbounds: [{ type: 'tun', include_package: ['../etc/passwd'] }] }),
    'invalid:inbounds[0].include_package[0]');
  refused(profile({ inbounds: [{ type: 'tun', exclude_package: Array.from({ length: 257 }, (_, i) => `com.example.a${i}`) }] }),
    'invalid:inbounds[0].exclude_package');
  refused(profile({ inbounds: [{ type: 'tun', tag: '' }] }), 'invalid:inbounds[0].tag');
  refused(profile({ dns: undefined }), 'missing:dns.servers');
  refused(profile({ dns: { servers: [] } }), 'missing:dns.servers');
  refused(profile({ dns: { servers: [{ type: 'dhcp' }] } }), 'unsupported:dns.servers[0].type');
  refused(profile({ dns: { servers: [{ address: 'dhcp://auto' }] } }), 'unsupported:dns.servers[0].type');
  refused(profile({ dns: { servers: [{ type: 'udp', server: '1.1.1.1', bind_interface: 'wlan0' }] } }), // rejects: accept socket binding options | binding options checked only at the top level
    'unsupported:dns.servers[0].bind_interface');
  refused(profile({ outbounds: [{ ...outbound, bind_interface: 'wlan0' }] }), 'unsupported:outbounds[0].bind_interface');
  refused(profile({ outbounds: [{ type: 'direct', routing_mark: 1 }] }), 'unsupported:outbounds[0].routing_mark');
  refused(profile({ outbounds: [{ type: 'direct', inet4_bind_address: '0.0.0.0' }] }),
    'unsupported:outbounds[0].inet4_bind_address');
  refused(profile({ outbounds: ['direct'] }), 'invalid:outbounds[0]');
  // B1 (review of 426ac2d): binding options are refused wherever a dialer is built, at any depth.
  {
    const ntp = deriveSingBox(body(profile({ ntp: { enabled: true, server: 'time.example', bind_interface: 'wlan0' } })));
    assert.equal(optionsOf(ntp.config).ntp, undefined);
    assert.ok(ntp.notes.includes('ignored:ntp'));
  }
  refused(profile({ route: { rules: [{ ip_cidr: ['192.0.2.0/24'], action: 'direct', inet4_bind_address: '0.0.0.0' }] } }),
    'unsupported:route.rules[0].inet4_bind_address');
  refused(profile({ route: { rules: [{ type: 'logical', mode: 'or', rules: [{ port: [443] }],
    action: 'direct', inet6_bind_address: '::' }] } }), 'unsupported:route.rules[0].inet6_bind_address');
  refused(profile({ outbounds: [{ type: 'shadowtls', tag: 's', handshake: { server: 'example.org', server_port: 443,
    bind_interface: 'wlan0' } }] }), 'unsupported:outbounds[0].handshake.bind_interface');
  refused(profile({ endpoints: [{ type: 'cloudflared', control_dialer: { routing_mark: 1 } }] }),
    'unsupported:endpoints[0].control_dialer.routing_mark');
  refused(profile({ outbounds: [{ type: 'direct', protect_path: 'protect' }] }), 'unsupported:outbounds[0].protect_path');
  refused(profile({ endpoints: [{ type: 'wireguard', netns: 'x' }] }), 'unsupported:endpoints[0].netns');
  refused(profile({ route: { default_interface: 'wlan0' } }), 'unsupported:route.default_interface');
  refused(profile({ route: { default_mark: 1 } }), 'unsupported:route.default_mark');
  refused(profile({ route: { auto_detect_interface: false } }), 'unsupported:route.auto_detect_interface');
  refused(profile({ route: { rules: {} } }), 'invalid:route.rules');
  {
    const note = 'note:network_selection_unavailable';
    const dial = { network_type: ['cellular'], fallback_network_type: 'wifi', network_strategy: 'fallback' };
    const direct = { type: 'direct', tag: 'direct', ...dial };
    const input = profile({ outbounds: [outbound, direct],
      route: { ...profile().route, default_network_type: 'cellular' } });
    const result = deriveSingBox(body(input));
    assert.deepEqual(result.notes, [note]);
    const config = optionsOf(result.config);
    assert.deepEqual(config.outbounds[1], direct);
    assert.equal(config.route.default_network_type, 'cellular');
    for (const extra of [
      { outbounds: [{ ...outbound, network_type: 'cellular' }] },
      { outbounds: [{ ...outbound, NETWORK_TYPE: 'cellular' }] },
      { endpoints: [{ type: 'wireguard', tag: 'wg', fallback_network_type: ['wifi'] }] },
      { http_clients: [{ tag: 'download', network_strategy: 'hybrid' }] },
      { dns: { servers: [{ type: 'local', network_type: 'wifi' }] } },
      { route: { ...profile().route, default_network_type: ['wifi'] } },
      { route: { ...profile().route, default_network_strategy: 'hybrid' } },
      { route: { ...profile().route, default_fallback_network_type: 'wifi' } },
      { route: { ...profile().route, rules: [{ network_strategy: 'fallback', outbound: 'proxy' }] } },
      { route: { ...profile().route, rule_set: [{ type: 'remote', http_client: dial }] } }
    ]) assert.ok(deriveSingBox(body(profile(extra))).notes.includes(note), JSON.stringify(extra));
    const match = { network_type: 'wifi' };
    const ordinary = profile({
      route: { ...profile().route, rules: [{ ...match, outbound: 'direct' }],
        rule_set: [{ type: 'inline', rules: [match] }] },
      dns: { ...profile().dns, rules: [{ ...match, server: 'bootstrap' }] },
      http_clients: [{ tag: 'fetch', headers: { network_type: 'example', network_strategy: 'example' } }],
      outbounds: [{ ...outbound, network_type: [], fallback_delay: '200ms' }, { type: 'direct', tag: 'direct' }]
    });
    assert.deepEqual(deriveSingBox(body(ordinary)).notes, []);
  }
  {
    const ignored = 'ignored:route.find_process';
    const unavailable = 'note:process_lookup_unavailable';
    const enabled = profile({ route: { ...profile().route, find_process: true } });
    const checked = deriveProfileCheck(body(enabled));
    assert.equal(optionsOf(checked.config).route.find_process, undefined);
    assert.deepEqual(checked.notes, [ignored]);
    const disabled = deriveSingBox(body(profile({ route: { ...profile().route, find_process: false } })));
    assert.equal(optionsOf(disabled.config).route.find_process, false);
    assert.deepEqual(disabled.notes, []);
    for (const value of [1, 'true', null, [], {}]) {
      refused(profile({ route: { find_process: value } }), 'invalid:route.find_process');
    }

    // A scalar is a one-item list in sing-box, including UID zero and an empty string.
    for (const condition of [
      { process_name: ['example'] }, { process_path: 'bin/example' }, { process_path_regex: '^/bin/' },
      { package_name: 'org.example.app' }, { package_name_regex: ['example$'] }, { user: '' }, { user_id: 0 }
    ]) {
      const rules = [{ ...condition, invert: true, action: 'reject' }, ...profile().route.rules];
      const result = deriveSingBox(body(profile({ route: { rules } })));
      assert.deepEqual(result.notes, [unavailable]);
      assert.deepEqual(optionsOf(result.config).route.rules[1], rules[0]); // rejects: global mode drops safety deny rules
    }
    refused(profile({ route: { rules: [{ process_path: '/bin/example', action: 'reject' }] } }), // rejects: accept absolute paths
      'unsupported_path:$.route.rules[0].unknown_path');

    const nested = { type: 'logical', mode: 'and', invert: true, rules: [
      { domain: 'example.org' }, { type: 'logical', mode: 'or', rules: [{ process_name: 'example' }, { port: 80 }] }
    ] };
    const rules = [{ ...nested, action: 'reject' }, { clash_mode: 'rule', outbound: 'direct' }];
    const dns = { ...profile().dns, rules: [{ ...nested, server: 'bootstrap' }] };
    const externalSets = [{ type: 'local', tag: 'local', path: 'rules.srs' },
      { type: 'remote', tag: 'remote', url: 'https://example.org/rules.srs' }];
    assert.deepEqual(deriveSingBox(body(profile({ route: { find_process: false, rules } }))).notes, [unavailable]);
    assert.deepEqual(deriveSingBox(body(profile({ dns }))).notes, [unavailable]);
    for (const type of ['inline', '', undefined]) {
      const sets = [...externalSets, { type, tag: 'example', rules: [nested] }];
      const input = body(profile({ route: { ...profile().route, rule_set: sets } }));
      const result = deriveSingBox(input);
      assert.deepEqual(result.notes, [unavailable]);
      assert.deepEqual(optionsOf(result.config).route.rule_set, JSON.parse(input).route.rule_set);
    }
    const combined = deriveSingBox(body(profile({ dns, route: { find_process: true, rules } })));
    assert.deepEqual(combined.notes, [ignored, unavailable]);
    assert.deepEqual(optionsOf(combined.config).route.rules.slice(1), rules);
    assert.deepEqual(optionsOf(combined.config).dns, dns);

    const unrelated = deriveSingBox(body(profile({
      inbounds: [{ type: 'tun', include_package: 'org.example.app' }],
      outbounds: [{ ...outbound, transport: { type: 'ws', headers: { user: 'example', process_name: 'example' } } }],
      route: { rule_set: externalSets, rules: [{ process_name: [], user_id: [], auth_user: 'example', action: 'reject' }] }
    })));
    assert.deepEqual(unrelated.plan.apps, { mode: 'only', bundles: ['org.example.app'] });
    assert.deepEqual(unrelated.notes, ['note:inbounds[0].include_package_as_harmony_bundle_names']);
  }
  {
    const clash = deriveSingBox(body(profile({
      experimental: { clash_api: { external_controller: '127.0.0.1:9090', secret: 'abc', default_mode: 'global' } }
    })));
    const clashCfg = optionsOf(clash.config).experimental.clash_api;
    assert.deepEqual(clashCfg, { default_mode: 'rule' }); // rejects: clash_api external_controller leaked to core
    assert.ok(clash.notes.includes('ignored:experimental.clash_api.external_controller'));
    assert.ok(clash.notes.includes('ignored:experimental.clash_api.secret'));
  }
  {
    const cache = deriveSingBox(body(profile({ experimental: { cache_file: { enabled: true, path: 'cache.db' } } })));
    assert.deepEqual(optionsOf(cache.config).experimental.cache_file, { enabled: true });
    assert.ok(cache.notes.includes('ignored:experimental.cache_file.path'));
  }
  {
    const logOut = deriveSingBox(body(profile({ log: { level: 'info', output: 'box.log' } })));
    assert.deepEqual(optionsOf(logOut.config).log, { level: 'info' });
    assert.ok(logOut.notes.includes('ignored:log.output'));
    for (const [log, expected] of [[undefined, 'info'], [{ level: '' }, 'info'], [{ level: 'warning' }, 'warn'],
      [{ level: 'trace' }, 'trace'], [{ disabled: true, level: 'debug' }, 'disabled'], [{ level: 'invalid' }, undefined]]) {
      assert.equal(deriveSingBox(body(profile({ log }))).logMode, expected);
    }
  }
  {
    const svc = deriveSingBox(body(profile({ services: [] })));
    assert.equal(optionsOf(svc.config).services, undefined); // rejects: top-level services leaked to core
    assert.ok(svc.notes.includes('ignored:services'));
  }
  // N1: a bare 'path' is a file only for rule sets, geoip/geosite and hosts DNS servers; transport and DoH
  // paths are URL paths and pass through.
  {
    let derived;
    assert.doesNotThrow(() => {
      derived = deriveSingBox(body(profile({
        dns: { servers: [{ type: 'https', server: '1.1.1.1', path: '/dns-query' }] },
        outbounds: [{ ...outbound, transport: { type: 'ws', path: '/ws' } },
          { type: 'http', tag: 'h', server: '192.0.2.30', server_port: 80, path: '/proxy' }]
      })));
    });
    const config = optionsOf(derived.config);
    assert.equal(config.outbounds[0].transport.path, '/ws');
    assert.equal(config.dns.servers[0].path, '/dns-query');
  }
  refused(profile({ route: { rule_set: [{ type: 'local', tag: 'x', path: '/data/x.srs' }] } }), // rejects: file paths in rule sets not checked
    'unsupported_path:$.route.rule_set[0].path');
  refused(profile({ route: { rule_set: [{ type: 'local', tag: 'x', path: 'rules/../../x.srs' }] } }),
    'unsupported_path:$.route.rule_set[0].path');
  {
    const cert = deriveSingBox(body(profile({ certificate: { certificate_path: ['ca.pem', '/etc/ca.pem'] } })));
    assert.equal(optionsOf(cert.config).certificate, undefined);
    assert.ok(cert.notes.includes('ignored:certificate'));
  }
  refused(profile({ outbounds: [{ ...outbound, tls: { enabled: true, certificate_path: ['ca.pem', '/etc/ca.pem'] } }] }),
    'unsupported_path:$.outbounds[0].tls.certificate_path[1]');
  refused(profile({ outbounds: [{ ...outbound, tls: { enabled: true, certificate_path: '~/ca.pem' } }] }),
    'unsupported_path:$.outbounds[0].tls.certificate_path');
  refused(profile({ route: { geoip: { path: '/data/geoip.db' } } }), 'unsupported_path:$.route.geoip.path');
  refused(profile({ dns: { servers: [{ type: 'udp', server: '223.5.5.5' }, { type: 'hosts', path: ['/etc/hosts'] }] } }),
    'unsupported_path:$.dns.servers[1].path[0]');
  {
    // Relative paths stay inside the session directory and are passed through.
    const config = optionsOf(deriveSingBox(body(profile({ experimental: { cache_file: { enabled: true } },
      route: { rule_set: [{ type: 'local', tag: 'x', path: 'rules/x.srs' }] } }))).config);
    assert.equal(config.route.rule_set[0].path, 'rules/x.srs');
  }
  {
    const large = body(profile({ padding: 'x'.repeat(MAX_CONFIG_BYTES) }));
    refused(large, 'too_large:profile');
    // Multi-byte text counts in UTF-8 bytes, as the native bridge does.
    refused(body(profile({ padding: '中'.repeat(Math.ceil(MAX_CONFIG_BYTES / 3)) })), 'too_large:profile');

    // The native limit applies to the whole request, including the startup policy.
    const sized = length => body(profile({ route: {
      rules: [{ domain_regex: ['^' + 'a'.repeat(length) + '$'], outbound: 'direct' }], final: 'proxy'
    } }));
    const room = MAX_CONFIG_BYTES - Buffer.byteLength(deriveSingBox(sized(0)).config);
    assert.equal(Buffer.byteLength(deriveSingBox(sized(room)).config), MAX_CONFIG_BYTES);
    assert.ok(Buffer.byteLength(sized(room + 1)) < MAX_CONFIG_BYTES);
    refused(sized(room + 1), 'too_large:config');
  }
  // Profile checks and startup must agree on the spelling of option names.
  const spelling = 'invalid:field_name';
  for (const value of [
    { route: { rules: [{ type: 'logical', Mode: 'and', rules: [] }] } },
    { route: { rules: [{ Override_Port: 443 }] } },
    { outbounds: [{ ...outbound, handshake_for_server_name: { Path: { Type: 'direct' } } }] },
    { Route: {} },
    { route: { auto_detect_interface: true, Auto_Detect_Interface: true } },
    { route: { Find_Process: true } },
    { route: { rules: [{ Proce\u017fs_Name: 'example' }] } },
    { dns: { rules: [{ User_ID: 0 }] } },
    { outbounds: [{ ...outbound, dialer: { Bind_Interface: '' } }] },
    { outbounds: [{ ...outbound, server: 'example.org', Server: 'example.org' }] },
    { outbounds: [{ ...outbound, tls: { enabled: true, Enabled: true } }] },
    { route: { Rules: [] } },
    { route: { rules: [], RULES: [] } },
    { route: { Rule_set: [] } },
    { route: { rule_set: [{ Path: 'rules.srs' }] } },
    { dns: { Servers: [] } },
    { dns: { servers: [{ type: 'udp', Type: 'udp' }] } },
    { inbounds: [{ type: 'tun', Include_Package: [] }] },
    { http_clients: [{ tls: { Certificate_Path: 'client.pem' } }] },
    { endpoints: [{ dialer: { Routing_Mark: 0 } }] },
    { route: { 'rule_\u017fet': [] } },
    { outbounds: [{ ...outbound, tls: { '\u212Aey_path': 'client.pem' } }] }
  ]) {
    const input = profile(value);
    assert.equal(checkProfile(body(input)).code, spelling); // rejects: skip option name checks | ignore folded collisions | skip unicode aliases
    assert.deepEqual(deriveProfileCheck(body(input)), { ok: false, code: spelling, notes: [], config: '' });
  }
  {
    const rule = { invert: true, port: 80, ['__proto__']: { action: 'route', outbound: 'direct' } };
    const text = body(profile({ route: { rules: [rule] } }));
    assert.equal(checkProfile(text).code, spelling); // rejects: accept prototype option
    refused(text, spelling);
    refused(profile({ outbounds: [{ ...outbound, handshake_for_server_name: {
      example: { ['__proto__']: {} }
    } }] }), spelling);
    // Root counts as one container. Even discarded fields must be bounded before projection.
    const nested = n => `{"padding":${'['.repeat(n)}0${']'.repeat(n)},${body(profile()).slice(1)}`;
    assert.equal(checkProfile(nested(63)).ok, true);
    assert.equal(checkProfile(nested(64)).code, 'too_large:depth'); // rejects: allow excess nesting
    refused(nested(6000), 'too_large:depth');
    let value = {};
    for (let i = 0; i < 63; i++) value = { child: value };
    refused(profile({ padding: value }), 'too_large:depth');
  }
  const logical = { type: 'logical', mode: 'and', rules: [{ port: 80 }, { protocol: 'http' }],
    action: 'route', outbound: 'direct' };
  const filtered = optionsOf(deriveSingBox(body(profile({ route: { rules: [logical] } }))).config);
  assert.deepEqual(filtered.route.rules[1].rules, [{ clash_mode: 'rule' }, ...logical.rules]);
  const predefined = { Host: '192.0.2.1', Route: '192.0.2.2' };
  const hosts = profile({ dns: { servers: [{ type: 'hosts', predefined }] } });
  assert.deepEqual(optionsOf(deriveSingBox(body(hosts)).config).dns.servers[0].predefined, predefined);
  const handshakes = { Path: { server: 'example.org' } };
  const mapped = profile({ outbounds: [{ ...outbound, handshake_for_server_name: handshakes }] });
  assert.deepEqual(optionsOf(deriveSingBox(body(mapped)).config).outbounds[0].handshake_for_server_name, handshakes);
  const headers = { 'X-Request-ID': 'Value', Host: 'example.org', Path: 'data',
    ['__proto__']: 'data', constructor: 'data', prototype: 'data' };
  const custom = profile({ outbounds: [{ ...outbound, transport: { type: 'ws', headers, path: '/UPPER' } }] });
  assert.deepEqual(optionsOf(deriveSingBox(body(custom)).config).outbounds[0].transport.headers, headers);
  // v1.14.13 map-valued options keep user data keys while nested option objects remain validated.
  const extraHeaders = { Log: 'notice', Host: 'example.org', Path: '/a' };
  const naiveBase = {
    type: 'naive',
    tag: 'naive-out',
    server: '192.0.2.1',
    server_port: 443,
    username: 'u',
    password: 'p',
    tls: { enabled: true }
  };
  const naiveOutbound = { ...naiveBase, extra_headers: extraHeaders };
  const naive = profile({ outbounds: [naiveOutbound] });
  assert.deepEqual(optionsOf(deriveSingBox(body(naive)).config).outbounds[0].extra_headers, extraHeaders);
  const tor = { type: 'tor', tag: 'tor-out', executable_path: 'placeholder', torrc: { Log: 'notice' } };
  const mixed = body(profile({ outbounds: [outbound, tor] }));
  assert.equal(checkProfile(mixed).code, 'unsupported:outbound.tor'); // rejects: allow Tor outbound
  refused(mixed, 'unsupported:outbound.tor');
  refused(profile({ outbounds: [{ type: 'tor' }] }), 'unsupported:outbound.tor');
  const ifaceAddr = { Path: ['192.0.2.1/24'] };
  const netIfaceAddr = { wifi: ['192.0.2.1/24'] };
  const ruled = profile({ route: { rules: [{ interface_address: ifaceAddr, network_interface_address: netIfaceAddr, outbound: 'direct' }] } });
  const parsedRuled = optionsOf(deriveSingBox(body(ruled)).config).route.rules[1];
  assert.deepEqual(parsedRuled.interface_address, ifaceAddr);
  assert.deepEqual(parsedRuled.network_interface_address, netIfaceAddr);
  const fallbackAlpn = { Path: { server: '127.0.0.1', server_port: 80 } };
  const trojanInbound = {
    type: 'trojan',
    tag: 'tr-in',
    listen: '127.0.0.1',
    listen_port: 443,
    users: [],
    fallback_for_alpn: fallbackAlpn
  };
  assert.equal(checkProfile(body(profile({ inbounds: [trojanInbound] }))).ok, true);
  for (const rejected of [
    { inbounds: [{ ...trojanInbound, fallback_for_alpn: { Path: { Type: 'direct' } } }] },
    { inbounds: [{ ...trojanInbound, fallback_for_alpn: { Path: { Bind_Interface: 'eth0' } } }] },
    { outbounds: [{ ...naiveBase, Extra_Headers: { foo: 'test' } }] },
    { outbounds: [{ type: 'tor', Torrc: { foo: 'test' } }] },
  ]) {
    assert.equal(checkProfile(body(profile(rejected))).code, spelling);
  }
  assert.equal(checkProfile(body(profile({ outbounds: [{ ...naiveOutbound, extra_headers: { bind_interface: 'eth0' } }] }))).code,
    'unsupported:outbounds[0].unknown_field.bind_interface');
  assert.deepEqual(checkProfile(body(profile())), { ok: true, code: '', notes: [], nodeCount: 1, appScope: 'all', appCount: 0 });
  assert.deepEqual(checkProfile('{}'), { ok: false, code: 'missing:dns.servers', notes: [] });

  // Self-bundle enforcement works for both official and custom self-signed bundle names.
  for (const selfBundle of ['com.shpirt.proxypane', 'org.custom.signed.app']) {
    const others255 = Array.from({ length: contract.MAX_ONLY_OTHER_APPS }, (_, i) => `org.example.app${i}`);
    const others256 = Array.from({ length: contract.MAX_APP_BUNDLES }, (_, i) => `org.example.app${i}`);
    assert.equal(contract.checkAppPolicyWithSelf({ mode: 'all', bundles: [] }, selfBundle), '');
    assert.equal(contract.checkAppPolicyWithSelf({ mode: 'except', bundles: [selfBundle] }, selfBundle), 'unsupported:apps.self_excluded'); // rejects: except allows self bundle
    assert.equal(contract.checkAppPolicyWithSelf({ mode: 'except', bundles: others256 }, selfBundle), '');
    assert.equal(contract.checkAppPolicyWithSelf({ mode: 'only', bundles: others255 }, selfBundle), '');
    assert.equal(contract.checkAppPolicyWithSelf({ mode: 'only', bundles: [...others255, selfBundle] }, selfBundle), '');
    assert.equal(contract.checkAppPolicyWithSelf({ mode: 'only', bundles: [selfBundle] }, selfBundle), '');
    assert.equal(contract.checkAppPolicyWithSelf({ mode: 'only', bundles: others256 }, selfBundle),
      'unsupported:apps.limit_with_self');
    assert.deepEqual(contract.resolveTrustedBundles(['com.example.a'], selfBundle), ['com.example.a', selfBundle]); // rejects: only omits self bundle
    assert.deepEqual(contract.resolveTrustedBundles(['com.example.a', selfBundle], selfBundle),
      ['com.example.a', selfBundle]);
    assert.deepEqual(contract.resolveTrustedBundles([selfBundle], selfBundle), [selfBundle]);
    assert.throws(() => contract.resolveTrustedBundles(others256, selfBundle), /unsupported:apps\.limit_with_self/);

    const excludedProfile = body(profile({ inbounds: [{ type: 'tun', exclude_package: [selfBundle] }] }));
    assert.equal(checkProfile(excludedProfile).ok, true, 'import without selfBundle allows manual override');
    assert.equal(checkProfile(excludedProfile, undefined, selfBundle).code, 'unsupported:apps.self_excluded');
    assert.equal(checkProfile(excludedProfile, {
      routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '', appProxyMode: 'all', appProxyBundles: []
    }, selfBundle).ok, true);
    const overOnlyProfile = body(profile({ inbounds: [{ type: 'tun', include_package: others256 }] }));
    assert.equal(checkProfile(overOnlyProfile, undefined, selfBundle).code, 'unsupported:apps.limit_with_self');
    const exactOnlyWithSelf = body(profile({ inbounds: [{ type: 'tun', include_package: [...others255, selfBundle] }] }));
    assert.equal(checkProfile(exactOnlyWithSelf, undefined, selfBundle).ok, true);
  }
  assert.throws(() => contract.checkAppPolicyWithSelf({ mode: 'all', bundles: [] }, 'bad'), /invalid_self_bundle/);
  assert.throws(() => contract.resolveTrustedBundles(['com.example.a'], 'bad'), /invalid_self_bundle/);
  for (const prefix of ['unsupported:', 'profile_unsupported:']) {
    assert.equal(contract.describeUserError(prefix + 'apps.self_excluded'), contract.tr('error_apps_self_excluded'));
    assert.equal(contract.describeUserError(prefix + 'apps.limit_with_self'), contract.tr('error_apps_limit_with_self'));
  }

  // checkTunnelPlan guards the platform adapter against plans without both defaults.
  {
    const plan = deriveSingBox(body(profile())).plan;
    const without = (address) => ({ ...plan, routes: plan.routes.filter(r => r.address !== address) });
    assert.throws(() => contract.checkTunnelPlan(without('::')), /routes_default/);
    assert.throws(() => contract.checkTunnelPlan(without('0.0.0.0')), /routes_default/);
    assert.throws(() => contract.checkTunnelPlan({ ...plan, dnsServers: [] }), /dns/);
    assert.throws(() => contract.checkTunnelPlan({ ...plan, dnsServers: ['dns.example'] }), /dns/);
    assert.throws(() => contract.checkTunnelPlan({ ...plan, mtu: 576 }), /mtu/);
    for (const apps of [undefined, { mode: 'all', bundles: ['com.example.a'] }, { mode: 'only', bundles: [] },
      { mode: 'except', bundles: ['bad'] }, { mode: 'both', bundles: ['com.example.a'] },
      { mode: 'except', bundles: ['com.example.a', 'com.example.a'] }]) {
      assert.throws(() => contract.checkTunnelPlan({ ...plan, apps }), /apps/, JSON.stringify(apps));
    }
    // N2: malformed entries are refused with the plan's own code, never a TypeError.
    assert.throws(() => contract.checkTunnelPlan({ ...plan, apps: { mode: 'except', bundles: [null] } }), /invalid_tunnel_plan:apps/);
    assert.throws(() => contract.checkTunnelPlan({ ...plan, routes: [null, ...plan.routes] }), /invalid_tunnel_plan:routes/);
    assert.throws(() => contract.checkTunnelPlan({ ...plan, dnsServers: [null] }), /invalid_tunnel_plan:dns/);
    for (const good of ['com.example.app', 'com.huawei.hmos.files', 'a_b.c12']) assert.ok(contract.isBundleName(good), good);
    for (const bad of ['com', 'ab.c', 'com.', '.com.example', '1com.example', 'com..example', 'com/example.x']) {
      assert.ok(!contract.isBundleName(bad), bad);
    }
    assert.throws(() => contract.checkTunnelPlan({ ...plan, ipv6: { address: '::1::', prefixLength: 126 } }), /ipv6/);
    assert.throws(() => contract.checkTunnelPlan({ ...plan, ipv4: { address: '300.1.1.1', prefixLength: 30 } }), /ipv4/);
    for (const good of ['::', 'fe80::', 'fdfe:dcba:9876::1', '1:2:3:4:5:6:7:8']) assert.ok(contract.isIpv6(good), good);
    // N4: limits are UTF-8 bytes, as the native engine counts them.
    assert.equal(contract.utf8Length('a\u00e9\u4e2d'), 6);
    assert.equal(contract.utf8Length('\ud83d\ude00'), 4);
    assert.equal(contract.utf8Length('\ud83d'), 3);
    assert.throws(() => contract.parseRequest('"' + '\u4e2d'.repeat(6000) + '"'), /invalid_request/);
    assert.throws(() => contract.parseResponse('"' + '\u4e2d'.repeat(90000) + '"'), /invalid_response/);
    for (const bad of ['1:2:3:4:5:6:7:8:9', ':::', '1::2::3', 'g::', '12345::']) assert.ok(!contract.isIpv6(bad), bad);
  }

  // HarmonyVpnConfig: one-to-one, IPv6 routes via fe80:: (never '::'), defaults flagged, app lists mapped.
  {
    const selfBundle = 'org.custom.signed.app';
    const plan = deriveSingBox(body(profile())).plan;
    const config = toVpnConfig(plan, selfBundle);
    assert.equal(config.isIPv4Accepted, true);
    assert.equal(config.isIPv6Accepted, true); // rejects: IPv6 not claimed
    assert.equal(config.isBlocking, false);
    assert.equal(config.trustedApplications, undefined);
    assert.equal(config.blockedApplications, undefined);
    assert.deepEqual(config.dnsAddresses, ['172.19.0.2']);
    assert.equal(config.mtu, plan.mtu);
    assert.deepEqual(config.addresses.map(a => [a.address.address, a.address.family, a.prefixLength]),
      [['172.19.0.1', 1, 30], ['fdfe:dcba:9876::1', 2, 126]]);
    assert.equal(config.routes.length, plan.routes.length);
    for (const route of config.routes) {
      const v4 = route.destination.address.family === 1;
      assert.equal(route.interface, 'vpn-tun');
      assert.deepEqual(route.gateway, v4 ? { address: '0.0.0.0', family: 1 } : { address: 'fe80::', family: 2 });
      assert.equal(route.hasGateway, false);
      assert.equal(route.isDefaultRoute, route.destination.prefixLength === 0);
    }
    assert.throws(() => toVpnConfig({ ...plan, routes: plan.routes.slice(0, 1) }, selfBundle), /routes_default/);
    // App policy: 'only' -> trustedApplications (+ selfBundle), 'except' -> blockedApplications (no selfBundle).
    const trusted = toVpnConfig({ ...plan, apps: { mode: 'only', bundles: ['com.example.a'] } }, selfBundle);
    assert.deepEqual(trusted.trustedApplications, ['com.example.a', selfBundle]);
    assert.equal(trusted.blockedApplications, undefined);
    const trustedDedup = toVpnConfig({ ...plan, apps: { mode: 'only', bundles: ['com.example.a', selfBundle] } },
      selfBundle);
    assert.deepEqual(trustedDedup.trustedApplications, ['com.example.a', selfBundle]);
    const blocked = toVpnConfig({ ...plan, apps: { mode: 'except', bundles: ['com.example.a', 'com.example.b'] } },
      selfBundle);
    assert.deepEqual(blocked.blockedApplications, ['com.example.a', 'com.example.b']); // rejects: excluded apps mapped to the trusted list
    assert.equal(blocked.trustedApplications, undefined);
    assert.throws(() => toVpnConfig({ ...plan, apps: { mode: 'except', bundles: [selfBundle] } }, selfBundle),
      /unsupported:apps\.self_excluded/);
    assert.throws(() => toVpnConfig({ ...plan, apps: { mode: 'except', bundles: [] } }, selfBundle), /apps/);
  }

  // ProfilePreparation: reads one revision, derives, hands back unopened owners; failure codes.
  const ref = '0b5f2a8e-1c3d-4e5f-8a9b-0c1d2e3f4a5b:r3';
  function preparationFixture(text = body(profile())) {
    const calls = [], plans = [];
    const source = { async readBody(value) { calls.push(`read:${value}`); return text; } };
    const directories = { async workDir(value) { calls.push(`dir:${value}`); return '/files/profile-store/cores/x'; } };
    const tunnel = { open: async () => { calls.push('open'); return 5; }, protect: async () => {},
      close: async () => { calls.push('close'); } };
    const binding = {
      sessionStart(fd, config, workDir) { calls.push(`native:${fd}:${workDir}`); this.config = config; return Promise.resolve(); },
      sessionCancel() {}, sessionStop: async () => {}, sessionDrain: async () => {}, sessionSettle: () => true
    };
    const preparation = new ProfilePreparation(source, directories, plan => { plans.push(plan); return tunnel; }, binding,
      'com.example.self');
    return { preparation, calls, plans, binding, tunnel, source, directories };
  }
  const live = { cancelled: false, whenCancelled: new Promise(() => {}) };
  {
    // The extension knows the immutable revision's original DNS and the signed bundle.
    // Both toggles change the user's preference without changing the core or the TUN.
    const initial = profile({ inbounds: [{ type: 'tun', include_package: ['org.example.browser'] }] });
    initial.dns.strategy = 'prefer_ipv4';
    const f = preparationFixture(body(initial));
    const driver = new ResourceSessionDriver(f.preparation);
    const reloads = [], modes = [];
    f.binding.sessionReload = async (fd, config) => { reloads.push([fd, optionsOf(config).dns.strategy]); };
    f.binding.sessionSetMode = async mode => { modes.push(mode); };
    const fromProfile = { routingMode: 'rule', globalOutbound: '', dnsStrategy: 'profile' };
    const explicit = { ...fromProfile, dnsStrategy: 'prefer_ipv4', appProxyMode: 'only',
      appProxyBundles: ['com.example.self', 'org.example.browser'] };
    await driver.start(ref, live, fromProfile);
    assert.equal(await driver.reload(ref, live, explicit, fromProfile), 'unchanged');
    assert.equal(await driver.reload(ref, live, fromProfile, explicit), 'unchanged');
    assert.deepEqual(reloads, []);
    assert.deepEqual(modes, [], 'starting should not require a second mode write');
    const changed = { ...explicit, dnsStrategy: 'ipv6_only' };
    assert.equal(await driver.reload(ref, live, changed, fromProfile), 'applied');
    assert.equal(await driver.reload(ref, live, fromProfile, changed), 'applied');
    assert.deepEqual(reloads, [[5, 'ipv6_only'], [5, 'prefer_ipv4']]);
    assert.deepEqual(modes, [], 'reloading should not require a second mode write');
    const next = { ...explicit, appProxyBundles: ['org.example.other'] };
    assert.equal(await driver.reload(ref, live, next, fromProfile), 'rebuild');
    await assert.rejects(driver.reload(ref, live, { ...explicit, appProxyMode: 'except' }, fromProfile),
      { code: 'profile_unsupported:apps.self_excluded', nonDestructive: true });
    assert.equal(reloads.length, 2);
    assert.equal(f.plans.length, 1);
    await driver.release();
  }
  {
    // A missing strategy cannot establish equivalence with an explicit preference.
    const f = preparationFixture();
    const driver = new ResourceSessionDriver(f.preparation);
    const reloads = [];
    f.binding.sessionReload = async (_, config) => { reloads.push(optionsOf(config).dns.strategy); };
    const policy = { routingMode: 'rule', globalOutbound: '', dnsStrategy: 'profile' };
    const explicit = { ...policy, dnsStrategy: 'prefer_ipv4' };
    await driver.start(ref, live, policy);
    assert.equal(await driver.reload(ref, live, explicit, policy), 'applied');
    assert.equal(await driver.reload(ref, live, policy, explicit), 'applied');
    assert.deepEqual(reloads, ['prefer_ipv4', undefined]);
    await driver.release();
  }
  {
    // Explicitly listing the implicit self bundle must not force a new TUN on reload.
    const only = bundles => body(profile({ inbounds: [{ type: 'tun', include_package: bundles }] }));
    const implicit = only(['org.example.browser']);
    const explicit = only(['org.example.browser', 'com.example.self']);
    assert.deepEqual(analyzeProfileRouting(implicit).profileApps.bundles, ['org.example.browser']);
    for (const [initial, replacement] of [[implicit, explicit], [explicit, implicit]]) {
      const f = preparationFixture(initial);
      const driver = new ResourceSessionDriver(f.preparation);
      const reloads = [];
      f.binding.sessionReload = async fd => { reloads.push(fd); };
      await driver.start(ref, live);
      f.source.readBody = async () => replacement;
      assert.equal(await driver.reload('next', live), 'applied');
      f.source.readBody = async () => only(['org.example.other']);
      assert.equal(await driver.reload('changed', live), 'rebuild');
      assert.deepEqual(reloads, [5]);
      await driver.release();
    }
  }
  {
    const f = preparationFixture();
    const prepared = await f.preparation.prepare(ref, live);
    assert.deepEqual(f.calls, [`read:${ref}`, `dir:${ref}`]); // nothing opened during preparation
    assert.equal(f.plans.length, 1); contract.checkTunnelPlan(f.plans[0]);
    assert.equal(await prepared.tunnel.open(), 5);
    await prepared.core.start(5, live, { protect: async () => {} });
    assert.equal(f.calls.at(-1), 'native:5:/files/profile-store/cores/x');
    assert.equal(optionsOf(f.binding.config).inbounds[0].type, 'tun');
    assert.equal(f.preparation.failureReason(), '');
  }
  {
    const invalidPath = preparationFixture(body(profile({ route: { geoip: { path: '/data/geoip.db' } } })));
    await assert.rejects(invalidPath.preparation.prepare(ref, live), DerivationError);
    assert.equal(invalidPath.preparation.failureReason(), 'profile_unsupported_path:_.route.geoip.path');
    const conflict = preparationFixture(body(profile({ inbounds: [
      { type: 'tun', include_package: ['com.example.a'], exclude_package: ['com.example.b'] }
    ] })));
    await assert.rejects(conflict.preparation.prepareReload(ref, live),
      { code: 'profile_unsupported:inbounds.0.include_package_exclude_package', nonDestructive: true });
    const invalid = body(profile({ outbounds: [{ ...outbound, bind_interface: 'wlan0' }] }));
    const ui = checkProfile(invalid);
    assert.equal(ui.code, 'unsupported:outbounds[0].bind_interface');
    assert.deepEqual(deriveProfileCheck(invalid), { ...ui, config: '' });
    const f = preparationFixture(invalid);
    await assert.rejects(f.preparation.prepare(ref, live), DerivationError);
    assert.equal(f.preparation.failureReason(), 'profile_unsupported:outbounds.0.bind_interface');
    await assert.rejects(f.preparation.prepareReload(ref, live),
      { code: 'profile_unsupported:outbounds.0.bind_interface', nonDestructive: true });
    assert.deepEqual(f.calls, [`read:${ref}`, `read:${ref}`]);
  }
  {
    const f = preparationFixture();
    f.source.readBody = async () => { const e = new Error('key gone'); e.code = 'key_unavailable'; throw e; };
    await assert.rejects(f.preparation.prepare(ref, live), /key gone/);
    assert.equal(f.preparation.failureReason(), 'store_key_unavailable');
  }
  {
    const f = preparationFixture();
    f.directories.workDir = async () => { throw new Error('mkdir'); };
    await assert.rejects(f.preparation.prepare(ref, live), /mkdir/);
    assert.equal(f.preparation.failureReason(), 'prepare_failed');
    assert.equal(f.plans.length, 0);
  }
  {
    // Cancelled while reading: no plan, no owners, and no failure code (a stop is not a failure).
    const f = preparationFixture();
    const token = { cancelled: false, whenCancelled: new Promise(() => {}) };
    f.source.readBody = async () => { token.cancelled = true; return body(profile()); };
    await assert.rejects(f.preparation.prepare(ref, token), /cancelled/);
    assert.equal(f.plans.length, 0);
    assert.equal(f.preparation.failureReason(), '');
  }
  {
    const f = preparationFixture();
    f.tunnel.open = async () => { throw new Error('create'); };
    const prepared = await f.preparation.prepare(ref, live);
    await assert.rejects(prepared.tunnel.open(), /create/);
    assert.equal(f.preparation.failureReason(), 'tunnel_open_failed');
  }
  {
    const f = preparationFixture();
    f.tunnel.open = async () => { throw new Error('vpn_conflict'); };
    const prepared = await f.preparation.prepare(ref, live);
    await assert.rejects(prepared.tunnel.open(), /vpn_conflict/);
    assert.equal(f.preparation.failureReason(), 'vpn_conflict');
  }
  {
    const f = preparationFixture();
    f.binding.sessionStart = () => Promise.reject(new Error('core'));
    const prepared = await f.preparation.prepare(ref, live);
    await assert.rejects(prepared.core.start(5, live, { protect: async () => {} }), /core/);
    assert.equal(f.preparation.failureReason(), 'core_start_failed');
  }
  {
    const f = preparationFixture();
    f.binding.sessionStart = () => Promise.reject(Object.assign(new Error('private'), { code: 'core_load_failed' }));
    const prepared = await f.preparation.prepare(ref, live);
    await assert.rejects(prepared.core.start(5, live, { protect: async () => {} }));
    assert.equal(f.preparation.failureReason(), 'core_load_failed');
    assert.equal(contract.describeUserError(f.preparation.failureReason()), require('../strings.cjs')()('error_core_load'));
  }
  // N2: unknown user keys in allowlisted sections never echo into notes or config.
  {
    const d1 = deriveSingBox(body(profile({ inbounds: [{ type: 'tun', my_custom_secret_key: 1 }] })));
    assert.ok(d1.notes.includes('ignored:inbounds[0].unknown_field'));
    assert.ok(!d1.notes.some(n => n.includes('my_custom_secret_key')));
    const d2 = deriveSingBox(body(profile({ experimental: { my_custom_secret_key: {} } })));
    assert.ok(d2.notes.includes('ignored:experimental.unknown_field'));
    assert.ok(!d2.notes.some(n => n.includes('my_custom_secret_key')));
    const d3 = deriveSingBox(body(profile({ experimental: { cache_file: { enabled: true, my_custom_secret_key: 1 } } })));
    assert.ok(d3.notes.includes('ignored:experimental.cache_file.unknown_field'));
    assert.ok(!d3.notes.some(n => n.includes('my_custom_secret_key')));
    const d4 = deriveSingBox(body(profile({ log: { level: 'info', my_custom_secret_key: true } })));
    assert.ok(d4.notes.includes('ignored:log.unknown_field'));
    assert.ok(!d4.notes.some(n => n.includes('my_custom_secret_key')));
    const c1 = checkProfile(body(profile({ inbounds: [{ type: 'tun', secret_token_key: 1 }] })));
    assert.equal(c1.ok, true);
    assert.ok(c1.notes.includes('ignored:inbounds[0].unknown_field'));
    assert.ok(!c1.notes.some(n => n.includes('secret_token_key')));
  }
  // B2: checkPaths and checkDial never echo arbitrary user/response keys into diagnostics.
  refused(profile({ outbounds: [{ ...outbound, secret_token_path: '/etc/passwd' }] }),
    'unsupported_path:$.outbounds[0].unknown_path');
  refused(profile({ outbounds: [{ ...outbound, 'Authorization-SECRET': { certificate_path: '/etc/ca.pem' } }] }),
    'unsupported_path:$.outbounds[0].unknown_field.certificate_path');
  refused(profile({ outbounds: [{ ...outbound, transport: { headers: { 'X-Secret': { output: '/tmp/x' } } } }] }),
    'unsupported_path:$.outbounds[0].transport.headers.unknown_field.output');
  refused(profile({ outbounds: [{ ...outbound, secret_token_key: { bind_interface: 'wlan0' } }] }),
    'unsupported:outbounds[0].unknown_field.bind_interface');
  {
    const checked = checkProfile(body(profile({ outbounds: [{ ...outbound, secret_token_path: '/etc/passwd' }] })));
    assert.equal(checked.ok, false);
    assert.equal(checked.code, 'unsupported_path:$.outbounds[0].unknown_path');
    assert.ok(!checked.code.includes('secret_token_path'));
  }
  {
    const topSecret = deriveSingBox(body(profile({ secret_top_level_key: { bind_interface: 'wlan0' } })));
    assert.equal(optionsOf(topSecret.config).secret_top_level_key, undefined);
    assert.ok(topSecret.notes.includes('ignored:unknown_field'));
    assert.ok(!topSecret.notes.some(n => n.includes('secret_top_level_key')));
  }
  {
    const hc = deriveSingBox(body(profile({ http_clients: [{ tag: 'default' }] })));
    assert.deepEqual(optionsOf(hc.config).http_clients, [{ tag: 'default' }]);
    assert.equal(hc.notes.filter(n => n.startsWith('ignored:')).length, 0);
  }
  refused(profile({ http_clients: [{ tag: 'default', bind_interface: 'wlan0' }] }), 'unsupported:http_clients[0].bind_interface');
  refused(profile({ http_clients: [{ tag: 'default', tls: { certificate_path: '/etc/ca.pem' } }] }),
    'unsupported_path:$.http_clients[0].tls.certificate_path');
  refused(profile({ http_clients: ['bad'] }), 'invalid:http_clients[0]');

  // M3-003: Routing modes (rule/global/direct) & DNS strategy derivation + capability analysis.
  {
    const multiRuleProfile = body({
      dns: { servers: [{ type: 'udp', tag: 'bootstrap', server: '223.5.5.5' }], strategy: 'prefer_ipv4' },
      outbounds: [
        outbound,
        { type: 'vless', tag: 'backup', server: '192.0.2.11', server_port: 443, uuid: 'placeholder-2' },
        { type: 'direct', tag: 'direct' },
        { type: 'block', tag: 'block' }
      ],
      route: {
        rules: [
          { domain: ['example.com'], action: 'reject' },
          { domain: ['ads.example'], action: 'route', outbound: 'block' },
          { protocol: 'dns', action: 'route', outbound: 'direct' },
          { domain: ['cn.example'], action: 'route', outbound: 'direct' }
        ],
        final: 'proxy'
      }
    });

    // Global mode sets experimental.clash_api.default_mode=global, keeps safety deny/DNS rules active in all modes,
    // scopes business rules to clash_mode=rule, and adds catch-all direct/global clash_mode rules for hot switching.
    const globalRes = deriveSingBox(multiRuleProfile, { routingMode: 'global', dnsStrategy: 'ipv4_only', globalOutbound: '' });
    const globalCfg = optionsOf(globalRes.config);
    assert.equal(globalCfg.experimental.clash_api.default_mode, 'global');
    assert.equal(globalCfg.experimental.clash_api.external_controller, undefined);
    assert.equal(globalCfg.route.final, 'proxy');
    assert.equal(globalCfg.dns.strategy, 'ipv4_only');
    assert.ok(globalRes.notes.includes('overridden:dns.strategy'));
    assert.ok(globalRes.notes.includes('policy:routing_mode=global'));
    assert.ok(globalRes.notes.includes('policy:dns_strategy=ipv4_only'));
    const globalRejectRule = globalCfg.route.rules.find(r => r.action === 'reject');
    assert.equal(globalRejectRule.clash_mode, undefined);
    const globalBlockRule = globalCfg.route.rules.find(r => r.outbound === 'block');
    assert.equal(globalBlockRule.clash_mode, undefined); // rejects: direct mode drops safety deny rules
    const scopedCnRule = globalCfg.route.rules.find(r => Array.isArray(r.domain) && r.domain[0] === 'cn.example');
    assert.equal(scopedCnRule.clash_mode, 'rule');
    assert.equal(globalRes.globalSelectorTag, '__pp_global__');
    assert.ok(globalCfg.route.rules.some(r => r.clash_mode === 'global' && r.outbound === '__pp_global__'));
    const globalSelector = globalCfg.outbounds.find(o => o.tag === '__pp_global__');
    assert.ok(globalSelector && globalSelector.type === 'selector' && globalSelector.default === 'proxy');
    assert.deepEqual(globalSelector.outbounds, ['proxy', 'backup']);
    assert.ok(globalCfg.route.rules.some(r => r.clash_mode === 'direct' && r.outbound === 'direct'));

    // Explicit globalOutbound selects backup in __pp_global__ selector default for hot-switching.
    const backupRes = deriveSingBox(multiRuleProfile, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'backup' });
    const backupCfg = optionsOf(backupRes.config);
    const backupSelector = backupCfg.outbounds.find(o => o.tag === '__pp_global__');
    assert.ok(backupSelector && backupSelector.default === 'backup');
    assert.ok(backupCfg.route.rules.some(r => r.clash_mode === 'global' && r.outbound === '__pp_global__'));
    assert.equal(backupCfg.dns.strategy, 'prefer_ipv4');

    // Invalid/non-proxy globalOutbound refused.
    assert.throws(() => deriveSingBox(multiRuleProfile, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'direct' }),
      e => e instanceof DerivationError && e.code === 'unsupported:policy.global_outbound');

    // Direct mode sets default_mode=direct while keeping safety deny rules active in all modes.
    const directRes = deriveSingBox(multiRuleProfile, { routingMode: 'direct', dnsStrategy: 'prefer_ipv6', globalOutbound: '' });
    const directCfg = optionsOf(directRes.config);
    assert.equal(directCfg.experimental.clash_api.default_mode, 'direct');
    assert.equal(directCfg.dns.strategy, 'prefer_ipv6');
    const directBlockRule = directCfg.route.rules.find(r => r.outbound === 'block');
    assert.equal(directBlockRule.clash_mode, undefined);
    assert.equal(directCfg.route.auto_detect_interface, true);
    assert.ok(directCfg.route.rules.some(r => r.clash_mode === 'direct' && r.outbound === 'direct'));

    // Logical rules are wrapped safely under clash_mode=rule without mutating user boolean logic.
    const logicalProfile = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [outbound, { type: 'direct', tag: 'direct' }],
      route: {
        rules: [
          { type: 'logical', mode: 'or', rules: [{ domain: ['a.example'] }, { domain: ['b.example'] }], action: 'route', outbound: 'direct' }
        ],
        final: 'proxy'
      }
    });
    const logicalCfg = optionsOf(deriveSingBox(logicalProfile).config);
    const logicalRule = logicalCfg.route.rules.find(r => r.type === 'logical');
    assert.equal(logicalRule.mode, 'and');
    assert.equal(logicalRule.rules[0].clash_mode, 'rule');
    assert.equal(logicalRule.rules[1].type, 'logical');
    assert.equal(logicalRule.rules[1].mode, 'or');

    // Inverted rules keep invert inside an unscoped inner sub-rule so global/direct modes do not match !clash_mode.
    const invertProfile = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [outbound, { type: 'direct', tag: 'direct' }],
      route: {
        rules: [
          { domain_suffix: ['.cn'], invert: true, action: 'route', outbound: 'proxy' }
        ],
        final: 'direct'
      }
    });
    const invertCfg = optionsOf(deriveSingBox(invertProfile).config);
    const invertRule = invertCfg.route.rules.find(r => r.type === 'logical');
    assert.equal(invertRule.mode, 'and');
    assert.equal(invertRule.invert, undefined);
    assert.equal(invertRule.action, 'route');
    assert.equal(invertRule.outbound, 'proxy');
    assert.equal(invertRule.rules[0].clash_mode, 'rule');
    assert.equal(invertRule.rules[1].invert, true);
    assert.equal(invertRule.rules[1].action, undefined);

    // Explicit user clash_mode rules are preserved untouched and default_mode matches case-insensitively.
    const explicitClashProfile = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [outbound, { type: 'direct', tag: 'direct' }],
      route: {
        rules: [
          { clash_mode: 'Global', action: 'route', outbound: 'proxy' },
          { clash_mode: 'Direct', action: 'route', outbound: 'direct' }
        ],
        final: 'proxy'
      }
    });
    const explicitCfg = optionsOf(deriveSingBox(explicitClashProfile, {
      routingMode: 'global', dnsStrategy: 'profile', globalOutbound: ''
    }).config);
    assert.equal(explicitCfg.experimental.clash_api.default_mode, 'Rule');
    assert.equal(explicitCfg.route.rules.length, 3); // hijack-dns + 2 user clash_mode rules

    // Direct-only profile refuses global mode cleanly without fabricating groups.
    const directOnly = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [{ type: 'direct', tag: 'direct' }]
    });
    assert.throws(() => deriveSingBox(directOnly, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' }),
      e => e instanceof DerivationError && e.code === 'unsupported:policy.global_no_proxy');
    const directOnlyCaps = analyzeSingBoxRouting(directOnly);
    assert.equal(directOnlyCaps.globalSupported, false);
    assert.equal(directOnlyCaps.globalReason, 'policy_global_no_proxy');
    assert.equal(directOnlyCaps.directSupported, true);

    // Ambiguous multi-proxy profile without route.final refuses global when globalOutbound=''.
    const ambiguous = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [outbound, { type: 'vless', tag: 'backup', server: '192.0.2.11', server_port: 443, uuid: 'placeholder-2' }]
    });
    assert.throws(() => deriveSingBox(ambiguous, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' }),
      e => e instanceof DerivationError && e.code === 'unsupported:policy.global_ambiguous');
    const ambCaps = analyzeSingBoxRouting(ambiguous);
    assert.equal(ambCaps.globalSupported, true);
    assert.equal(ambCaps.defaultGlobalOutbound, '');
    assert.deepEqual(ambCaps.globalCandidates, ['proxy', 'backup']);
    const ambRuleRes = deriveSingBox(ambiguous, { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' });
    assert.equal(ambRuleRes.globalSelectorTag, '__pp_global__');
    const ambRuleCfg = optionsOf(ambRuleRes.config);
    assert.ok(ambRuleCfg.outbounds.some(o => o.tag === '__pp_global__' && o.type === 'selector'));
    assert.ok(ambRuleCfg.route.rules.some(r => r.clash_mode === 'global' && r.outbound === '__pp_global__'));

    // Direct mode synthesizes protected __pp_direct when no direct outbound exists.
    const proxyOnly = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [outbound]
    });
    const synthDirect = deriveSingBox(proxyOnly, { routingMode: 'direct', dnsStrategy: 'profile', globalOutbound: '' });
    const synthCfg = optionsOf(synthDirect.config);
    assert.equal(synthCfg.experimental.clash_api.default_mode, 'direct');
    assert.ok(synthCfg.route.rules.some(r => r.clash_mode === 'direct' && r.outbound === '__pp_direct'));
    assert.ok(synthCfg.outbounds.some(o => o.type === 'direct' && o.tag === '__pp_direct'));
    assert.ok(synthDirect.notes.includes('note:policy.direct_synthesized'));

    // Compare only identical inputs. Import uses defaults, a running session may override them.
    for (const policy of [undefined, { routingMode: 'direct', dnsStrategy: 'ipv6_only', globalOutbound: '' }]) {
      const { config, ...summary } = deriveProfileCheck(multiRuleProfile, policy);
      assert.equal(summary.ok, true);
      assert.deepEqual(checkProfile(multiRuleProfile, policy), summary);
      const f = preparationFixture(multiRuleProfile);
      const prepared = await f.preparation.prepare(ref, live, policy);
      const reload = await f.preparation.prepareReload(ref, live, policy);
      assert.deepEqual(f.calls, [`read:${ref}`, `dir:${ref}`, `read:${ref}`, `dir:${ref}`]);
      assert.deepEqual(f.preparation.notes(), summary.notes);
      assert.deepEqual(reload.plan, prepared.plan);
      assert.equal(reload.globalSelectorTag, prepared.globalSelectorTag);
      assert.deepEqual(JSON.parse(config).policy, { mode: policy?.routingMode ?? 'rule' });
      assert.equal(reload.config, config);
      await prepared.core.start(5, live, { protect: async () => {} });
      assert.equal(f.binding.config, config);
      if (policy) {
        assert.ok(summary.notes.includes('policy:routing_mode=direct'));
        assert.ok(summary.notes.includes('policy:dns_strategy=ipv6_only'));
        assert.equal(f.preparation.globalSelectorTag(), '__pp_global__');
      }
    }

    // Collision-safe __pp_global___1 when user profile already defines __pp_global__.
    const collisionProfile = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [
        { type: 'selector', tag: '__pp_global__', outbounds: ['proxy', 'backup'] },
        outbound,
        { type: 'vless', tag: 'backup', server: '192.0.2.11', server_port: 443, uuid: 'placeholder-2' },
        { type: 'direct', tag: 'direct' }
      ],
      route: { final: '__pp_global__' }
    });
    const colCaps = analyzeSingBoxRouting(collisionProfile);
    assert.equal(colCaps.globalSelectorTag, '__pp_global___1');
    const colDerived = deriveSingBox(collisionProfile, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'backup' });
    assert.equal(colDerived.globalSelectorTag, '__pp_global___1');
    const colCfg = optionsOf(colDerived.config);
    assert.ok(colCfg.route.rules.some(r => r.clash_mode === 'global' && r.outbound === '__pp_global___1'));

    // A pending reload may need a different selector. Only the owner can commit it.
    {
      const f = preparationFixture(multiRuleProfile);
      await f.preparation.prepare(ref, live);
      const next = ref.replace(':r3', ':r4');
      f.source.readBody = async value => {
        assert.equal(value, next);
        return collisionProfile;
      };
      const pending = await f.preparation.prepareReload(next, live);
      assert.equal(pending.globalSelectorTag, '__pp_global___1');
      assert.equal(f.preparation.globalSelectorTag(), '__pp_global__');
      f.preparation.commitGlobalSelectorTag(pending.globalSelectorTag, pending.sharedGlobalSelector);
      assert.equal(f.preparation.globalSelectorTag(), '__pp_global___1');
      assert.equal(f.preparation.globalSelectorTag('shared'), '');
    }

    // Explicit clash_mode rules with 1 proxy yield empty globalSelectorTag; with user selector reuse it; with static >1 proxies inject __pp_global__.
    const explicitCaps = analyzeSingBoxRouting(explicitClashProfile);
    assert.equal(explicitCaps.globalSelectorTag, '');
    assert.equal(explicitCaps.globalSelection, 'none');

    const explicitSelectorProfile = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [
        { type: 'selector', tag: 'GLOBAL', outbounds: ['proxy', 'backup'], default: 'proxy' },
        outbound,
        { type: 'vless', tag: 'backup', server: '192.0.2.11', server_port: 443, uuid: 'placeholder-2' },
        { type: 'direct', tag: 'direct' }
      ],
      route: {
        rules: [
          { clash_mode: 'Global', action: 'route', outbound: 'GLOBAL' },
          { clash_mode: 'Direct', action: 'route', outbound: 'direct' }
        ],
        final: 'GLOBAL'
      }
    });
    const repeated = JSON.parse(explicitSelectorProfile);
    repeated.outbounds[0].outbounds = ['proxy', 'proxy', 'backup', 'proxy'];
    assert.deepEqual(analyzeSingBoxGroups(body(repeated))[0].members.map(m => m.id), ['proxy', 'backup']);
    assert.deepEqual(analyzeSingBoxRouting(body(repeated)).globalCandidates, ['proxy', 'backup']);
    const expSelCaps = analyzeSingBoxRouting(explicitSelectorProfile);
    assert.equal(expSelCaps.globalSelectorTag, 'GLOBAL');
    assert.equal(expSelCaps.globalSelection, 'shared');
    {
      const f = preparationFixture(explicitSelectorProfile);
      await f.preparation.prepare(ref, live);
      assert.equal(f.preparation.globalSelectorTag('shared'), 'GLOBAL');
      f.source.readBody = async () => multiRuleProfile;
      const pending = await f.preparation.prepareReload(ref.replace(':r3', ':r4'), live);
      assert.equal(f.preparation.globalSelectorTag('shared'), 'GLOBAL');
      f.preparation.commitGlobalSelectorTag(pending.globalSelectorTag, pending.sharedGlobalSelector);
      assert.equal(f.preparation.globalSelectorTag('shared'), '');
    }
    assert.deepEqual(expSelCaps.globalCandidates, ['proxy', 'backup']);
    assert.equal(expSelCaps.defaultGlobalOutbound, 'proxy');
    const expSelDerived = deriveSingBox(explicitSelectorProfile, {
      routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'backup'
    });
    assert.equal(expSelDerived.globalSelectorTag, 'GLOBAL');
    {
      const f = preparationFixture(explicitSelectorProfile);
      const driver = new ResourceSessionDriver(f.preparation);
      const requests = [];
      const lateWrites = [];
      f.binding.sessionStart = f.binding.sessionReload = async (_, config) => requests.push(JSON.parse(config));
      f.binding.sessionSetMode = f.binding.sessionSelectNode = async value => lateWrites.push(value);
      const global = { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'backup' };
      await driver.start(ref, live, global);
      await driver.reload(ref, live, { ...global, routingMode: 'direct' });
      await driver.reload(ref, live, { ...global, globalOutbound: '' });
      await driver.reload(ref, live, global);
      assert.deepEqual(requests.map(r => r.policy), [
        { mode: 'global', selector: 'GLOBAL', outbound: 'backup' },
        { mode: 'direct' }, { mode: 'global' },
        { mode: 'global', selector: 'GLOBAL', outbound: 'backup' }
      ]);
      assert.ok(requests.every(r => r.options.experimental.clash_api.default_mode === 'Rule'));
      assert.deepEqual(lateWrites, [], 'policy must be applied by the time the native call returns');
      await driver.release();
    }
    const expSelCfg = optionsOf(expSelDerived.config);
    assert.equal(expSelCfg.experimental.clash_api.default_mode, 'Rule');
    assert.equal(expSelCfg.outbounds.some(o => o.tag === '__pp_global__'), false);
    assert.equal(expSelCfg.outbounds.find(o => o.tag === 'GLOBAL').default, 'backup');

    const explicitStaticMulti = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [
        outbound,
        { type: 'vless', tag: 'backup', server: '192.0.2.11', server_port: 443, uuid: 'placeholder-2' },
        { type: 'direct', tag: 'direct' }
      ],
      route: {
        rules: [
          { clash_mode: 'Global', action: 'route', outbound: 'proxy' },
          { clash_mode: 'Direct', action: 'route', outbound: 'direct' }
        ],
        final: 'proxy'
      }
    });
    const expStaticCaps = analyzeSingBoxRouting(explicitStaticMulti);
    assert.equal(expStaticCaps.globalSelectorTag, '__pp_global__');
    assert.equal(expStaticCaps.globalSelection, 'dedicated');
    const expStaticDerived = deriveSingBox(explicitStaticMulti, {
      routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: ''
    });
    assert.equal(expStaticDerived.globalSelectorTag, '__pp_global__');
    const expStaticCfg = optionsOf(expStaticDerived.config);
    assert.equal(expStaticCfg.experimental.clash_api.default_mode, 'Rule');
    assert.ok(expStaticCfg.route.rules.some(r => r.clash_mode === 'Global' && r.outbound === '__pp_global__'));

    // Offline group extraction & checkProfile summary metadata.
    const groupedProfile = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      inbounds: [{ type: 'tun', include_package: ['com.example.a', 'com.example.b'] }],
      outbounds: [
        { type: 'selector', tag: 'Select', outbounds: ['Auto', 'proxy', 'direct'], default: 'proxy' },
        { type: 'urltest', tag: 'Auto', outbounds: ['proxy'] },
        outbound,
        { type: 'direct', tag: 'direct' }
      ]
    });
    // The selected implementation supplies both projections, including malformed input fallbacks.
    for (const text of [groupedProfile, 'not-json']) {
      assert.deepEqual(analyzeProfileGroups(text), analyzeSingBoxGroups(text));
      assert.deepEqual(analyzeProfileRouting(text), analyzeSingBoxRouting(text));
      const { config, ...summary } = deriveProfileCheck(text);
      assert.deepEqual(checkProfile(text), summary);
      assert.equal(config.length > 0, summary.ok);
    }
    const offlineGroups = analyzeProfileGroups(groupedProfile);
    assert.equal(offlineGroups.length, 2);
    assert.equal(offlineGroups[0].selectable, true);
    assert.equal(offlineGroups[0].selected, 'proxy');
    assert.equal(offlineGroups[1].selectable, false);
    assert.deepEqual(analyzeSingBoxGroups('not-json'), []);
    const summaryCheck = checkProfile(groupedProfile);
    assert.equal(summaryCheck.ok, true);
    assert.equal(summaryCheck.nodeCount, 1);
    assert.equal(summaryCheck.appScope, 'only');
    assert.equal(summaryCheck.appCount, 2);

    // sameTunnelPlan checks equality across ipv4, ipv6, mtu, routes, dnsServers, and apps.
    const { sameTunnelPlan } = contract;
    const p1 = deriveSingBox(body(profile({ inbounds: [{ type: 'tun', include_package: ['com.example.a'] }] }))).plan;
    const p2 = deriveSingBox(body(profile({ inbounds: [{ type: 'tun', include_package: ['com.example.a'] }] }))).plan;
    const p3 = deriveSingBox(body(profile({ inbounds: [{ type: 'tun', include_package: ['com.example.b'] }] }))).plan;
    const p4 = deriveSingBox(body(profile({ inbounds: [{ type: 'tun', exclude_package: ['com.example.a'] }] }))).plan;
    assert.equal(sameTunnelPlan(p1, p2), true);
    assert.equal(sameTunnelPlan(p1, p3), false);
    assert.equal(sameTunnelPlan(p1, p4), false);

    // R34: route.rules and logical sub-rules validation before derivation.
    refused(profile({ route: { rules: ['not-an-object'] } }), 'invalid:route.rules[0]');
    refused(profile({ route: { rules: [{ type: 'logical', mode: 'and', rules: 'not-an-array' }] } }),
      'invalid:route.rules[0].rules');
    refused(profile({ route: { rules: [{ type: 'logical', mode: 123, rules: [{ domain: ['a.test'], outbound: 'proxy' }] }] } }),
      'invalid:route.rules[0].mode');
    refused(profile({ route: { rules: [{ type: 'logical', mode: 'or', rules: [null] }] } }),
      'invalid:route.rules[0].rules[0]');
    refused(profile({ route: { rules: [{ type: 'logical', mode: 'or', rules: [{ type: 'logical', mode: 'and', rules: [42] }] }] } }),
      'invalid:route.rules[0].rules[0].rules[0]');
    const validLogical = deriveSingBox(body(profile({
      route: { rules: [{ type: 'logical', mode: 'or', rules: [{ domain: ['a.test'] }], action: 'route', outbound: 'proxy' }] }
    })));
    const validLogicalRules = optionsOf(validLogical.config).route.rules;
    assert.equal(validLogicalRules[1].type, 'logical');
    assert.equal(validLogicalRules[1].mode, 'and');
    assert.equal(validLogicalRules[1].rules[1].mode, 'or');

    // R12: dhcp_lease_files refusal, *_directory/*_file/*_files, $, and rule_set {tag} expansion.
    refused(profile({ route: { dhcp_lease_files: 'dhcp.leases' } }), 'unsupported:route.dhcp_lease_files');
    refused(profile({ route: { dhcp_lease_files: ['dhcp.leases'] } }), 'unsupported:route.dhcp_lease_files');
    refused(profile({ outbounds: [{ ...outbound, data_directory: '/var/lib/example' }] }),
      'unsupported_path:$.outbounds[0].data_directory');
    refused(profile({ outbounds: [{ type: 'wireguard', tag: 'wg', mesh_psk_file: '$HOME/psk' }] }),
      'unsupported_path:$.outbounds[0].mesh_psk_file');
    refused(profile({ route: { rule_set: [{ type: 'local', tag: '../secret', path: 'rules/{tag}.srs' }] } }),
      'unsupported_path:$.route.rule_set[0].path');
    refused(profile({ route: { rule_set: [{ type: 'remote', tag: '../../escape', url: 'https://example.com/a.srs', initial_path: 'rules/{tag}.srs' }] } }),
      'unsupported_path:$.route.rule_set[0].initial_path');
    refused(profile({ route: { rule_set: [{ type: 'remote', tag: 'safe', url: 'https://example.com/a.srs', initial_path: '/tmp/a.srs' }] } }),
      'unsupported_path:$.route.rule_set[0].unknown_path');
    // experimental.cache_file is an object and must not trigger false-positive path refusal.
    const cacheFileOk = deriveSingBox(body(profile({ experimental: { cache_file: { enabled: true } } })));
    assert.equal(optionsOf(cacheFileOk.config).experimental.cache_file.enabled, true);

    // R21: app bundles are sorted on derivation and compared as sets in sameTunnelPlan.
    const unsortedBundlesPlan = deriveSingBox(body(profile({
      inbounds: [{ type: 'tun', include_package: ['com.example.z', 'com.example.a', 'com.example.z'] }]
    }))).plan;
    assert.deepEqual(unsortedBundlesPlan.apps.bundles, ['com.example.a', 'com.example.z']);
    const reorderedPlanA = {
      ...unsortedBundlesPlan,
      apps: { mode: 'only', bundles: ['com.example.z', 'com.example.a'] }
    };
    const reorderedPlanB = {
      ...unsortedBundlesPlan,
      apps: { mode: 'only', bundles: ['com.example.a', 'com.example.z'] }
    };
    assert.equal(sameTunnelPlan(reorderedPlanA, reorderedPlanB), true);
    const diffRoutesOrder = {
      ...reorderedPlanA,
      routes: reorderedPlanA.routes.slice().reverse()
    };
    assert.equal(sameTunnelPlan(reorderedPlanA, diffRoutesOrder), false);

    // R01: fixed-point reachesProxy & defaultReachesProxy (nested direct, cycles, mixed selector).
    const nestedDirectAndCycle = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [
        { type: 'selector', tag: 'SelDirect', outbounds: ['AutoDirect'] },
        { type: 'urltest', tag: 'AutoDirect', outbounds: ['direct'] },
        { type: 'selector', tag: 'CycA', outbounds: ['CycB'] },
        { type: 'selector', tag: 'CycB', outbounds: ['CycA'] },
        { type: 'direct', tag: 'direct' }
      ]
    });
    const ndcCaps = analyzeSingBoxRouting(nestedDirectAndCycle);
    assert.equal(ndcCaps.globalSupported, false);
    assert.equal(ndcCaps.globalReason, 'policy_global_no_proxy');
    assert.deepEqual(ndcCaps.globalCandidates, []);

    const mixedDefaultDirect = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [
        { type: 'selector', tag: 'Mixed', outbounds: ['direct', 'proxy'], default: 'direct' },
        outbound,
        { type: 'direct', tag: 'direct' }
      ],
      route: { final: 'Mixed' }
    });
    const mixedCaps = analyzeSingBoxRouting(mixedDefaultDirect);
    assert.equal(mixedCaps.globalSupported, true);
    assert.equal(mixedCaps.defaultGlobalOutbound, '');
    assert.equal(mixedCaps.globalReason, 'policy_global_ambiguous_select_required');
    assert.throws(() => deriveSingBox(mixedDefaultDirect, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' }),
      e => e instanceof DerivationError && e.code === 'unsupported:policy.global_ambiguous');

    const explicitMixedSel = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [
        { type: 'selector', tag: 'GLOBAL', outbounds: ['direct', 'proxy'] },
        outbound,
        { type: 'direct', tag: 'direct' }
      ],
      route: {
        rules: [
          { clash_mode: 'Global', action: 'route', outbound: 'GLOBAL' },
          { clash_mode: 'Direct', action: 'route', outbound: 'direct' }
        ]
      }
    });
    const expMixedCaps = analyzeSingBoxRouting(explicitMixedSel);
    assert.equal(expMixedCaps.globalSelectorTag, '__pp_global__');
    assert.equal(expMixedCaps.globalSelection, 'dedicated');
    assert.deepEqual(expMixedCaps.globalCandidates, ['proxy']); // rejects: selector filters out non-proxy members via proxyOnly
    assert.equal(expMixedCaps.defaultGlobalOutbound, '');
    assert.equal(expMixedCaps.globalReason, 'policy_global_ambiguous_select_required');
    // Resolve actual adapter outputs without promoting a preview into a cache override.
    for (const [caps, requested, mode, member] of [
      [expSelCaps, '', 'global', ''],
      [expSelCaps, 'removed', 'global', ''],
      [expSelCaps, 'proxy', 'global', 'proxy'],
      [expStaticCaps, 'removed', 'global', 'proxy'],
      [expMixedCaps, '', 'rule', ''],
      [expMixedCaps, 'proxy', 'global', 'proxy']
    ]) {
      const input = Object.freeze({ routingMode: 'global', globalOutbound: requested,
        dnsStrategy: 'prefer_ipv6', appProxyMode: 'only', appProxyBundles: Object.freeze(['com.example.reader']) });
      const resolved = contract.resolvePolicyForRouting(input, caps);
      assert.deepEqual(resolved, { ...input, routingMode: mode, globalOutbound: member });
      assert.notEqual(resolved.appProxyBundles, input.appProxyBundles);
    }

    assert.throws(() => deriveSingBox(explicitMixedSel, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' }),
      e => e instanceof DerivationError && e.code === 'unsupported:policy.global_ambiguous');
    const expMixedOk = deriveSingBox(explicitMixedSel, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'proxy' });
    const mixedCfg = optionsOf(expMixedOk.config);
    assert.deepEqual(mixedCfg.outbounds[0], JSON.parse(explicitMixedSel).outbounds[0]);
    assert.equal(mixedCfg.route.rules[1].outbound, '__pp_global__');
    assert.deepEqual(mixedCfg.outbounds.find(o => o.tag === '__pp_global__').outbounds, ['proxy']);

    // R02: non-explicit ruleFallback follows sing-box route.final -> outbounds[0].tag -> directTarget.
    const directFirstProfile = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [
        { type: 'direct', tag: 'direct' },
        outbound
      ]
    });
    const directFirstCfg = optionsOf(deriveSingBox(directFirstProfile).config);
    const ruleFallbackDirect = directFirstCfg.route.rules.find(r => r.clash_mode === 'rule');
    assert.equal(ruleFallbackDirect.outbound, 'direct');

    const blockFirstProfile = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [
        { type: 'block', tag: 'block' },
        outbound
      ]
    });
    const blockFirstCfg = optionsOf(deriveSingBox(blockFirstProfile).config);
    const ruleFallbackBlock = blockFirstCfg.route.rules.find(r => r.clash_mode === 'rule');
    assert.equal(ruleFallbackBlock.outbound, 'block');

    // R03: explicit clash_mode across dns.rules, missing direct/global mode, Case 2 & Case 3.
    const dnsClashOnly = body({
      dns: {
        servers: [{ type: 'udp', server: '223.5.5.5', tag: 'dns-main' }],
        rules: [{ clash_mode: 'Direct', server: 'dns-main' }]
      },
      outbounds: [outbound, { type: 'direct', tag: 'direct' }],
      route: { rules: [{ domain: ['example.com'], action: 'route', outbound: 'proxy' }] }
    });
    const dnsClashCaps = analyzeSingBoxRouting(dnsClashOnly);
    assert.equal(dnsClashCaps.directSupported, false);
    assert.equal(dnsClashCaps.directReason, 'policy_direct_unsupported');
    assert.equal(dnsClashCaps.globalSupported, false);
    assert.equal(dnsClashCaps.globalReason, 'policy_global_unsupported');
    assert.throws(() => deriveSingBox(dnsClashOnly, { routingMode: 'direct', dnsStrategy: 'profile', globalOutbound: '' }),
      e => e instanceof DerivationError && e.code === 'unsupported:policy.direct_mode');
    assert.throws(() => deriveSingBox(dnsClashOnly, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' }),
      e => e instanceof DerivationError && e.code === 'unsupported:policy.global_mode');

    // Case 2: single pure Global rule overrides route.final for defaultGlobalOutbound.
    const explicitCase2 = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [
        outbound,
        { type: 'vless', tag: 'backup', server: '192.0.2.11', server_port: 443, uuid: 'placeholder-2' },
        { type: 'direct', tag: 'direct' }
      ],
      route: {
        rules: [
          { clash_mode: 'Global', action: 'route', outbound: 'proxy' },
          { clash_mode: 'Direct', action: 'route', outbound: 'direct' }
        ],
        final: 'backup'
      }
    });
    const case2Caps = analyzeSingBoxRouting(explicitCase2);
    assert.equal(case2Caps.defaultGlobalOutbound, 'proxy');
    assert.equal(case2Caps.globalSelectorTag, '__pp_global__');

    // Case 3a: conditional + static fallback Global rules never rewrite route.rules.
    const explicitCase3Static = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [
        outbound,
        { type: 'vless', tag: 'backup', server: '192.0.2.11', server_port: 443, uuid: 'placeholder-2' },
        { type: 'direct', tag: 'direct' }
      ],
      route: {
        rules: [
          { clash_mode: 'Global', domain: ['cn.test'], action: 'route', outbound: 'direct' },
          { clash_mode: 'Global', action: 'route', outbound: 'proxy' },
          { clash_mode: 'Direct', action: 'route', outbound: 'direct' }
        ]
      }
    });
    const case3Caps = analyzeSingBoxRouting(explicitCase3Static);
    assert.equal(case3Caps.globalSupported, true);
    assert.equal(case3Caps.globalSelectorTag, '');
    assert.deepEqual(case3Caps.globalCandidates, ['proxy']);
    assert.equal(case3Caps.defaultGlobalOutbound, 'proxy');
    const case3Derived = deriveSingBox(explicitCase3Static, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' });
    assert.equal(case3Derived.globalSelectorTag, '');
    const case3Cfg = optionsOf(case3Derived.config);
    assert.equal(case3Cfg.outbounds.some(o => o.tag === '__pp_global__'), false);
    assert.equal(case3Cfg.route.rules[2].outbound, 'proxy');
    assert.throws(() => deriveSingBox(explicitCase3Static, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'backup' }),
      e => e instanceof DerivationError && e.code === 'unsupported:policy.global_outbound');

    // Case 3b: conditional-only Global rule has no unconditional proxy fallback.
    const explicitCase3NoFallback = body({
      dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
      outbounds: [outbound, { type: 'direct', tag: 'direct' }],
      route: {
        rules: [
          { clash_mode: 'Global', domain: ['example.com'], action: 'route', outbound: 'proxy' },
          { clash_mode: 'Direct', action: 'route', outbound: 'direct' }
        ]
      }
    });
    const case3NoFallbackCaps = analyzeSingBoxRouting(explicitCase3NoFallback);
    assert.equal(case3NoFallbackCaps.globalSupported, false);
    assert.equal(case3NoFallbackCaps.globalReason, 'policy_global_no_proxy');
    assert.throws(() => deriveSingBox(explicitCase3NoFallback, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' }),
      e => e instanceof DerivationError && e.code === 'unsupported:policy.global_no_proxy');

    // Per-app proxy policy overrides (profile / all / except / only).
    const profileWithAppScope = body(profile({ inbounds: [{ type: 'tun', exclude_package: ['com.profile.bypass'] }] }));
    assert.deepEqual(
      deriveSingBox(profileWithAppScope, { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '', appProxyMode: 'profile', appProxyBundles: [] }).plan.apps,
      { mode: 'except', bundles: ['com.profile.bypass'] }
    );
    const overrideAll = deriveSingBox(profileWithAppScope, {
      routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '', appProxyMode: 'all', appProxyBundles: []
    });
    assert.deepEqual(overrideAll.plan.apps, { mode: 'all', bundles: [] });
    assert.ok(overrideAll.notes.includes('overridden:apps.policy_all'));
    assert.deepEqual(
      deriveSingBox(profileWithAppScope, {
        routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '',
        appProxyMode: 'only', appProxyBundles: ['com.example.z', 'com.example.a']
      }).plan.apps,
      { mode: 'only', bundles: ['com.example.a', 'com.example.z'] }
    );
    for (const appProxyMode of ['except', 'only']) {
        assert.deepEqual(
          deriveSingBox(profileWithAppScope, {
            routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '',
            appProxyMode, appProxyBundles: []
          }).plan.apps,
          { mode: 'all', bundles: [] }
        );
      }

    // Prototype-named outbound tags ("constructor", "toString") cannot bypass global proxy intent or corrupt group types.
    const protoSelectorProfile = body(profile({
      outbounds: [
        { type: 'selector', tag: 'constructor', outbounds: ['direct', 'proxy'], default: 'direct' },
        { type: 'selector', tag: 'toString', outbounds: ['direct', 'proxy'], default: 'direct' },
        { type: 'socks', tag: 'proxy', server: '198.51.100.1', server_port: 1080 },
        { type: 'direct', tag: 'direct' }
      ],
      route: {
        rules: [{ domain: ['example.com'], outbound: 'constructor' }],
        final: 'constructor'
      }
    }));
    const protoRouting = analyzeSingBoxRouting(protoSelectorProfile);
    assert.equal(protoRouting.defaultGlobalOutbound, '');
    assert.equal(protoRouting.globalReason, 'policy_global_ambiguous_select_required');
    assert.throws(
      () => deriveSingBox(protoSelectorProfile, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' }),
      e => e instanceof DerivationError && e.code === 'unsupported:policy.global_ambiguous'
    );
    const protoGroups = analyzeSingBoxGroups(body(profile({
      outbounds: [{ type: 'selector', tag: 'g', outbounds: ['constructor', 'toString', 'direct'] }, { type: 'direct', tag: 'direct' }]
    })));
    assert.deepEqual(protoGroups[0].members.map(m => [m.id, m.type]), [['constructor', ''], ['toString', ''], ['direct', 'direct']]);

    // Pure-block selectors (and nested pure-block selectors) are preserved across modes; mixed/cyclic/empty selectors are not.
    const blockSelectorsProfile = body(profile({
      outbounds: [
        { type: 'socks', tag: 'proxy', server: '198.51.100.1', server_port: 1080 },
        { type: 'direct', tag: 'direct' },
        { type: 'block', tag: 'block' },
        { type: 'selector', tag: 'ad-block', outbounds: ['block'] },
        { type: 'selector', tag: 'ad-outer', outbounds: ['ad-block', 'block'] },
        { type: 'selector', tag: 'ad-mixed', outbounds: ['block', 'direct'], default: 'block' },
        { type: 'selector', tag: 'block-loop', outbounds: ['block-loop'] },
        { type: 'selector', tag: 'block-empty', outbounds: [] }
      ],
      route: {
        rules: [
          { domain_suffix: ['ad1.example'], outbound: 'ad-block' },
          { domain_suffix: ['ad2.example'], outbound: 'ad-outer' },
          { domain_suffix: ['ad3.example'], outbound: 'ad-mixed' },
          { domain_suffix: ['ad4.example'], outbound: 'block-loop' },
          { domain_suffix: ['ad5.example'], outbound: 'block-empty' }
        ],
        final: 'proxy'
      }
    }));
    const derivedBlockRules = optionsOf(
      deriveSingBox(blockSelectorsProfile, { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'proxy' }).config
    ).route.rules;
    const ruleFor = suffix => derivedBlockRules.find(r => Array.isArray(r.domain_suffix) && r.domain_suffix.includes(suffix));
    assert.equal(ruleFor('ad1.example').clash_mode, undefined);
    assert.equal(ruleFor('ad2.example').clash_mode, undefined);
    assert.equal(ruleFor('ad3.example').clash_mode, 'rule');
    assert.equal(ruleFor('ad4.example').clash_mode, 'rule');
    assert.equal(ruleFor('ad5.example').clash_mode, 'rule');
  }
  console.log('PASS: profile derivation, platform mapping and preparation with fakes; core start NOT RUN here');
}
main().catch(require('../mutation_failure.cjs'));
