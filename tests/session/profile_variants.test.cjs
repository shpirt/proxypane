// Exercise the same public entry points as capability preview and VPN preparation.
const assert = require('node:assert/strict');
require('./resolve.cjs');
const { analyzeSingBoxRouting, deriveSingBox } = require('@proxypane/vpn');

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
  dns, outbounds: [...groups, { ...server, ...protocol }, direct], route: { final, rules }
});

for (const protocol of protocols) {
  const auto = group('urltest', 'auto', 'proxy');
  const body = profile([auto], 'auto', [deny], protocol);
  const caps = analyzeSingBoxRouting(body);
  assert.deepEqual(caps.globalCandidates, ['auto', 'proxy']);
  assert.equal(caps.defaultGlobalOutbound, 'auto');
  for (const mode of ['rule', 'global', 'direct']) {
    const result = deriveSingBox(body, policy(mode));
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
console.log('PASS: profile variants across transports, DNS and routing modes');
