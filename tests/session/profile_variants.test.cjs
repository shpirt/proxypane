// Exercise the same public entry points as capability preview and VPN preparation.
const assert = require('node:assert/strict');
require('./resolve.cjs');
const { analyzeSingBoxRouting, deriveSingBox } = require('@proxypane/vpn');

// Optional integration check using a locally built CLI. Feed only these synthetic inputs.
const cli = process.env.PP_SING_BOX_CHECK;
let checked = 0;
function checkCore(config) {
  if (!cli) return;
  require('node:child_process').execFileSync(cli, ['check', '-c', 'stdin'], { input: config, timeout: 5000 });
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
      checkCore(result.config);
      const config = JSON.parse(result.config);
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
      const cfg = JSON.parse(deriveSingBox(body, policy(mode, 'proxy')).config);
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
  assert.deepEqual(JSON.parse(deriveSingBox(explicitAuto).config).route.rules.slice(1), [globalRule('auto')]);

  for (const mode of ['global', 'rule', 'direct']) {
    checkCore(deriveSingBox(profile([auto], 'auto'), policy(mode, 'proxy')).config);
  }

  const explicitSelector = profile([group('selector', 'choice', 'auto', 'proxy'), auto], 'choice', [globalRule('choice')]);
  const explicitCaps = analyzeSingBoxRouting(explicitSelector);
  assert.deepEqual(explicitCaps.globalCandidates, ['proxy']);
  assert.equal(explicitCaps.defaultGlobalOutbound, '');
  assert.throws(() => deriveSingBox(explicitSelector, policy('global')), { code: 'unsupported:policy.global_ambiguous' });
  assert.throws(() => deriveSingBox(explicitSelector, policy('global', 'auto')), { code: 'unsupported:policy.global_outbound' });
  const isolated = JSON.parse(deriveSingBox(explicitSelector, policy('global', 'proxy')).config);
  checkCore(JSON.stringify(isolated));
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
  console.log(cli ? 'PASS: sing-box check on ' + checked + ' derived profiles' : 'NOT RUN: optional sing-box CLI check');
  console.log('PASS: profile variants across transports, DNS, mixed groups and routing modes');
}
main().catch(require('../mutation_failure.cjs'));
