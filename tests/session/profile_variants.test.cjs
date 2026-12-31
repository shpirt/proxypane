// Exercise the same public entry points as capability preview and VPN preparation.
const assert = require('node:assert/strict');
require('./resolve.cjs');
const { analyzeSingBoxRouting, deriveProfileCheck, deriveSingBox } = require('@proxypane/vpn');

// Optional integration check using a locally built CLI. Feed only these synthetic inputs.
const optionsOf = config => JSON.parse(config).options;
const cli = process.env.PP_SING_BOX_CHECK;
let checked = 0;
function checkCore(config) {
  if (!cli) return;
  require('node:child_process').execFileSync(cli, ['check', '-c', 'stdin'], { input: JSON.stringify(optionsOf(config)), timeout: 5000 });
  checked++;
}

const direct = { type: 'direct', tag: 'direct' };
const server = { tag: 'proxy', server: '192.0.2.1', server_port: 443 };
const uuid = '00000000-0000-4000-8000-000000000001';
const tls = { enabled: true, server_name: 'proxy.example' };
const protocols = [
  { type: 'socks' },
  { type: 'shadowsocks', method: 'aes-128-gcm', password: 'placeholder' },
  { type: 'vmess', uuid, security: 'auto', transport: { type: 'ws', path: '/socket' } },
  { type: 'vless', uuid, tls, transport: { type: 'httpupgrade', path: '/upgrade' } },
  { type: 'trojan', password: 'placeholder', tls, transport: { type: 'grpc', service_name: 'example' } },
  { type: 'hysteria2', password: 'placeholder', tls },
  { type: 'tuic', uuid, password: 'placeholder', tls }
];
const deny = { domain: ['blocked.example'], action: 'reject' };
const dns = { servers: [{ type: 'udp', tag: 'bootstrap', server: '192.0.2.53' },
  { type: 'https', tag: 'secure', server: '192.0.2.54', path: '/dns-query', detour: 'proxy' }] };
const policy = (routingMode, globalOutbound = '') => ({ routingMode, globalOutbound, dnsStrategy: 'profile' });
const group = (type, tag, ...outbounds) => ({ type, tag, outbounds });
const profile = (groups, final, rules = [deny], protocol = protocols[0]) => JSON.stringify({
  dns, outbounds: [...groups, { ...server, ...protocol }, direct], route: { final, rules, default_domain_resolver: 'bootstrap' }
});

async function main() {
  for (const protocol of protocols) {
    const auto = group('urltest', 'auto', 'proxy');
    const body = profile([auto], 'auto', [deny], protocol);
    const caps = analyzeSingBoxRouting(body);
    assert.deepEqual(caps.globalCandidates, ['auto', 'proxy']);
    assert.equal(caps.defaultGlobalOutbound, 'auto');
    for (const mode of ['rule', 'global', 'direct']) {
      const result = deriveSingBox(body, policy(mode));
      const checked = deriveProfileCheck(body, policy(mode));
      assert.equal(checked.ok, true);
      assert.equal(checked.config, result.config);
      checkCore(checked.config);
      const config = optionsOf(result.config);
      assert.equal(result.nodeCount, 1);
      assert.deepEqual(config.outbounds.slice(0, 3), JSON.parse(body).outbounds);
      assert.deepEqual(config.dns, dns);
      assert.equal(config.route.rules[0].action, 'hijack-dns');
      assert.deepEqual(config.route.rules[1], deny);
      assert.equal(config.route.final, 'auto');
      assert.equal(config.experimental.clash_api.default_mode, mode);
      const target = config.route.rules.find(r => r.clash_mode === 'global').outbound;
      assert.equal(config.outbounds.find(o => o.tag === target).default, caps.defaultGlobalOutbound);
    }
  }

  const auto = group('urltest', 'auto', 'direct', 'proxy');
  const globalRule = outbound => ({ action: 'route', clash_mode: 'Global', outbound });
  for (const groups of [
    [auto],
    [group('urltest', 'auto', 'proxy', 'direct')],
    [group('urltest', 'outer', 'inner'), group('selector', 'inner', 'proxy', 'direct')],
    [group('selector', 'outer', 'proxy', 'auto'), auto],
    [group('urltest', 'auto', 'proxy', 'missing')],
    [group('urltest', 'auto', 'proxy', 'loop'), group('selector', 'loop', 'auto')],
    [group('urltest', 'auto', 'proxy', 'deny'), { type: 'block', tag: 'deny' }]
  ]) {
    const tag = groups[0].tag;
    const body = profile(groups, tag);
    const caps = analyzeSingBoxRouting(body);
    assert.deepEqual(caps.globalCandidates, ['proxy'], tag); // rejects: mixed group accepted after first proxy
    assert.notEqual(caps.defaultGlobalOutbound, tag);
    assert.throws(() => deriveSingBox(body, policy('global', tag)), { code: 'unsupported:policy.global_outbound' });
    for (const mode of ['rule', 'direct', 'global']) {
      const cfg = optionsOf(deriveSingBox(body, policy(mode, 'proxy')).config);
      assert.deepEqual(cfg.outbounds.slice(0, groups.length), groups);
      assert.equal(cfg.route.final, tag);
      assert.deepEqual(cfg.route.rules.find(r => r.clash_mode === 'global'), { ...globalRule('proxy'), clash_mode: 'global' });
    }
  }

  const nested = profile([group('urltest', 'outer', 'inner'), group('selector', 'inner', 'proxy')], 'outer');
  assert.equal(analyzeSingBoxRouting(nested).defaultGlobalOutbound, 'outer');
  const explicitAuto = profile([auto], 'auto', [globalRule('auto')]);
  assert.equal(analyzeSingBoxRouting(explicitAuto).globalSupported, false);
  assert.throws(() => deriveSingBox(explicitAuto, policy('global')), { code: 'unsupported:policy.global_no_proxy' });
  assert.deepEqual(optionsOf(deriveSingBox(explicitAuto).config).route.rules.slice(1), [globalRule('auto')]);

  for (const mode of ['global', 'rule', 'direct']) {
    checkCore(deriveSingBox(profile([auto], 'auto'), policy(mode, 'proxy')).config);
  }

  const explicitSelector = profile([group('selector', 'choice', 'auto', 'proxy'), auto], 'choice', [globalRule('choice')]);
  const explicitCaps = analyzeSingBoxRouting(explicitSelector);
  assert.deepEqual(explicitCaps.globalCandidates, ['proxy']);
  assert.equal(explicitCaps.defaultGlobalOutbound, '');
  assert.throws(() => deriveSingBox(explicitSelector, policy('global')), { code: 'unsupported:policy.global_ambiguous' });
  assert.throws(() => deriveSingBox(explicitSelector, policy('global', 'auto')), { code: 'unsupported:policy.global_outbound' });
  const request = deriveSingBox(explicitSelector, policy('global', 'proxy')).config;
  const isolated = optionsOf(request);
  checkCore(request);
  assert.deepEqual(isolated.outbounds[0], JSON.parse(explicitSelector).outbounds[0]);
  assert.equal(isolated.route.rules[1].outbound, explicitCaps.globalSelectorTag);
  assert.deepEqual(isolated.outbounds.find(o => o.tag === explicitCaps.globalSelectorTag).outbounds, ['proxy']);
  const multiple = profile([auto], 'proxy', [globalRule('auto'), globalRule('proxy')]);
  assert.equal(analyzeSingBoxRouting(multiple).globalSupported, false);
  assert.throws(() => deriveSingBox(multiple, policy('global')), { code: 'unsupported:policy.global_no_proxy' });

  for (const duplicate of [{ tag: 'proxy' }, { tag: '0' }]) {
    const body = JSON.parse(profile([], 'proxy'));
    if (duplicate.tag === '0') delete body.outbounds[0].tag;
    body.endpoints = [{ type: 'wireguard', ...duplicate }];
    assert.throws(() => deriveSingBox(JSON.stringify(body)), { code: 'invalid:endpoints[0].tag' });
  }
  const choices = [group('selector', 'choice', 'proxy', 'second'), { ...server, type: 'socks', tag: 'second' }];
  for (const rules of [[], [globalRule('choice'), { clash_mode: 'Direct', outbound: 'direct' }]]) {
    const body = profile(choices, 'choice', rules);
    for (const mode of ['rule', 'direct']) {
      const baseline = deriveSingBox(body, policy(mode)).config;
      for (const stale of ['missing', 'second']) {
        assert.equal(deriveSingBox(body, policy(mode, stale)).config, baseline);
      }
    }
    assert.throws(() => deriveSingBox(body, policy('global', 'missing')), { code: 'unsupported:policy.global_outbound' });
  }

  const directRule = { clash_mode: 'Direct', outbound: 'direct' };
  for (const rules of [[{ ...directRule, domain: 'local.example' }], [{ ...directRule, invert: true }],
    [{ ...directRule, outbound: 'proxy' }], [directRule, directRule]]) {
    const body = profile([], 'proxy', rules);
    assert.equal(analyzeSingBoxRouting(body).directSupported, false);
    assert.throws(() => deriveSingBox(body, policy('direct')), { code: 'unsupported:policy.direct_mode' });
  }
  checkCore(deriveSingBox(profile([], 'proxy', [directRule]), policy('direct')).config);
  const anonymous = JSON.stringify({ dns: { servers: [dns.servers[0]] }, outbounds: [{ ...protocols[0], server: server.server, server_port: 443 }, direct] });
  const fallback = deriveSingBox(anonymous).config;
  assert.equal(optionsOf(fallback).route.rules.find(r => r.clash_mode === 'rule').outbound, '0');
  checkCore(fallback);
  // Anonymous outbounds are classified by their section-local index tag, while staying out of the Global picker UI.
  {
    const anonDirect = JSON.stringify({
      dns: { servers: [dns.servers[0]] },
      outbounds: [{ type: 'direct' }, { ...protocols[0], tag: 'proxy', server: server.server, server_port: 443 }],
      route: { rules: [{ clash_mode: 'Direct', outbound: '0' }, { clash_mode: 'Global', outbound: 'proxy' }], final: 'proxy' }
    });
    assert.equal(analyzeSingBoxRouting(anonDirect).directSupported, true);
    const derivedDirect = deriveSingBox(anonDirect, policy('direct')).config;
    checkCore(derivedDirect);

    const anonImplicitDirect = JSON.stringify({
      dns: { servers: [dns.servers[0]] },
      outbounds: [{ type: 'direct' }, { ...protocols[0], tag: 'proxy', server: server.server, server_port: 443 }],
      route: { final: 'proxy' }
    });
    const derivedImplicit = deriveSingBox(anonImplicitDirect, policy('direct'));
    assert.ok(!derivedImplicit.notes.includes('note:policy.direct_synthesized'));
    assert.equal(optionsOf(derivedImplicit.config).route.rules.find(r => r.clash_mode === 'direct').outbound, '0');

    const anonBlock = JSON.stringify({
      dns: { servers: [dns.servers[0]] },
      outbounds: [{ ...protocols[0], tag: 'proxy', server: server.server, server_port: 443 }, { type: 'block' }],
      route: { rules: [{ domain: 'ads.example', outbound: '1' }], final: 'proxy' }
    });
    const blockRule = optionsOf(deriveSingBox(anonBlock, policy('global')).config).route.rules[1];
    assert.equal(blockRule.outbound, '1');
    assert.equal(blockRule.clash_mode, undefined);

    const anonProxy = JSON.stringify({
      dns: { servers: [dns.servers[0]] },
      outbounds: [
        { ...protocols[0], server: server.server, server_port: 443 },
        { type: 'selector', tag: 'wrap', outbounds: ['0'] }
      ],
      route: { final: '0' }
    });
    const anonPlan = analyzeSingBoxRouting(anonProxy);
    assert.deepEqual(anonPlan.globalCandidates, ['wrap']);
    assert.equal(anonPlan.defaultGlobalOutbound, 'wrap');

    // Explicit Global pointing directly to an anonymous proxy keeps the route rule
    // intact without exposing the index tag in the Global picker UI.
    const explicitAnonProxy = JSON.stringify({
      dns: { servers: [dns.servers[0]] },
      outbounds: [
        { ...protocols[0], server: server.server, server_port: 443 },
        { ...protocols[0], tag: 'named', server: server.server, server_port: 443 }
      ],
      route: { rules: [{ clash_mode: 'Global', outbound: '0' }], final: 'named' }
    });
    const explicitAnonPlan = analyzeSingBoxRouting(explicitAnonProxy);
    assert.deepEqual(explicitAnonPlan.globalCandidates, []);
    assert.equal(explicitAnonPlan.globalSupported, false);
    const explicitAnonRule = optionsOf(deriveSingBox(explicitAnonProxy, policy('rule')).config)
      .route.rules.find(r => r.clash_mode === 'Global');
    assert.equal(explicitAnonRule.outbound, '0');

    // Explicit Global pointing to a named selector containing an anonymous proxy
    // hides the anonymous index from globalCandidates without changing default.
    const explicitSelWithAnon = (extra) => JSON.stringify({
      dns: { servers: [dns.servers[0]] },
      outbounds: [
        { ...protocols[0], server: server.server, server_port: 443 },
        { ...protocols[0], tag: 'named', server: server.server, server_port: 443 },
        { type: 'selector', tag: 'S', outbounds: ['0', 'named'], ...extra }
      ],
      route: { rules: [{ clash_mode: 'Global', outbound: 'S' }], final: 'S' }
    });
    const selDefaultNamed = analyzeSingBoxRouting(explicitSelWithAnon({ default: 'named' }));
    assert.deepEqual(selDefaultNamed.globalCandidates, ['named']);
    assert.equal(selDefaultNamed.defaultGlobalOutbound, 'named');
    const selNoDefault = analyzeSingBoxRouting(explicitSelWithAnon({}));
    assert.deepEqual(selNoDefault.globalCandidates, ['named']);
    assert.equal(selNoDefault.defaultGlobalOutbound, '');

    // Explicit Global pointing to a named selector wrapping only an anonymous proxy.
    const explicitWrapAnon = JSON.stringify({
      dns: { servers: [dns.servers[0]] },
      outbounds: [
        { ...protocols[0], server: server.server, server_port: 443 },
        { type: 'selector', tag: 'wrap', outbounds: ['0'] }
      ],
      route: { rules: [{ clash_mode: 'Global', outbound: 'wrap' }], final: 'wrap' }
    });
    const wrapAnonPlan = analyzeSingBoxRouting(explicitWrapAnon);
    assert.deepEqual(wrapAnonPlan.globalCandidates, ['wrap']);
    assert.equal(wrapAnonPlan.defaultGlobalOutbound, 'wrap');
  }
  // Destination ports and ranges form one OR predicate in sing-box.
  for (const port of [53, [53]]) {
    for (const port_range of ['8000:9000', ['8000:9000']]) {
      const rule = { port, port_range, outbound: 'direct' };
      const cfg = optionsOf(deriveSingBox(profile([], 'proxy', [rule]), policy('global')).config);
      assert.equal(cfg.route.rules[1].clash_mode, 'rule'); // rejects: mixed port range treated as DNS
    }
    for (const extra of [{}, { port_range: [] }, { source_port_range: '8000:9000' }]) {
      const rule = { port, ...extra, outbound: 'direct' };
      const cfg = optionsOf(deriveSingBox(profile([], 'proxy', [rule]), policy('global')).config);
      assert.deepEqual(cfg.route.rules[1], rule);
    }
  }
  const scoped = deriveSingBox(profile([], 'proxy', [
    { protocol: ['dns', 'http'], outbound: 'direct' },
    { port: [53], invert: true, override_port: 8080, outbound: 'direct' },
    { protocol: ['dns'], outbound: 'direct' }
  ]), policy('global')).config;
  const [, mixed, inverted, dnsOnly] = optionsOf(scoped).route.rules;
  assert.equal(mixed.clash_mode, 'rule');
  assert.equal(inverted.override_port, 8080);
  assert.equal(inverted.rules[1].override_port, undefined);
  assert.equal(dnsOnly.clash_mode, undefined);
  checkCore(scoped);
  if (cli) await require('./route_loopback.cjs')(cli);
  console.log(cli ? 'PASS: sing-box check on ' + checked + ' derived profiles' : 'NOT RUN: optional sing-box CLI check');
  console.log('PASS: profile variants across transports, DNS, mixed groups and routing modes');
}
main().catch(require('../mutation_failure.cjs'));
