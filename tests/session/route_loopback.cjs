// Optional native routing regression. Only synthetic inputs and loopback listeners.
// Keep the derived outbounds, rule order and mode configuration. Substitute a local
// HTTP inbound for HarmonyOS TUN and enable a temporary authenticated test controller.
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { deriveSingBox } = require('@proxypane/vpn');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const host = '127.0.0.1';

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

function request(port, path, method = 'GET', headers = {}, data = '') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path, method, headers, agent: false }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.setTimeout(2000, () => req.destroy(new Error('timeout')));
    req.end(data);
  });
}

async function run(cli, body, target, blocked, mode, cache = '', seed = false) {
  const policy = { routingMode: mode, globalOutbound: mode === 'global' ? 'proxy' : '', dnsStrategy: 'profile' };
  const config = JSON.parse(deriveSingBox(JSON.stringify(body), policy).config).options;
  if (cache) config.experimental.cache_file = { enabled: true, path: cache };
  const input = http.createServer();
  const control = http.createServer();
  const port = await listen(input);
  const api = await listen(control);
  const secret = randomUUID();
  config.inbounds = [{ type: 'http', tag: config.inbounds[0].tag, listen: host, listen_port: port }];
  delete config.route.auto_detect_interface;
  config.experimental.clash_api.external_controller = host + ':' + api;
  config.experimental.clash_api.secret = secret;
  const headers = { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' };
  input.close();
  control.close();
  const child = spawn(cli, ['run', '-c', 'stdin'], { stdio: ['pipe', 'ignore', 'pipe'] });
  const done = once(child, 'exit');
  let logs = '';
  child.stderr.on('data', chunk => { logs += chunk; });
  child.stdin.end(JSON.stringify(config));
  try {
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) throw new Error(logs);
      try {
        const result = await request(api, '/configs', 'GET', headers);
        assert.equal(result.status, 200);
        assert.equal(JSON.parse(result.body).mode.toLowerCase(), mode);
        break;
      } catch (err) {
        if (err.code !== 'ECONNREFUSED' || i === 59) throw err;
        await delay(50);
      }
    }
    if (cache) {
      if (seed) {
        const result = await request(api, '/proxies/choice', 'PUT', headers, JSON.stringify({ name: 'direct' }));
        assert.equal(result.status, 204);
        return;
      }
      const choice = await request(api, '/proxies/choice', 'GET', headers);
      assert.equal(JSON.parse(choice.body).now, 'direct');
    }
    for (const [index, next] of [mode, 'global', 'direct', 'rule'].entries()) {
      if (index > 0) {
        const result = await request(api, '/configs', 'PATCH', headers, JSON.stringify({ mode: next }));
        assert.equal(result.status, 204);
      }
      const result = await request(port, 'http://' + host + ':' + target + '/check');
      assert.equal(result.body, next === 'global' ? 'proxy' : 'direct', mode + ' -> ' + next + ' ' + logs.slice(-400));
      try {
        const denied = await request(port, 'http://' + host + ':' + blocked + '/deny');
        assert.ok(denied.status >= 400, 'reject bypassed in ' + next);
      } catch (err) {
        if (err.code !== 'ECONNRESET') throw err;
      }
    }
  } finally {
    child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
    await done;
    clearTimeout(timer);
  }
}

async function verifyLoopback(cli) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-routing-'));
  const denied = http.createServer((req, res) => res.end('unexpected'));
  const origin = http.createServer((req, res) => res.end('direct'));
  const proxy = http.createServer((req, res) => res.end('proxy'));
  proxy.on('connect', (req, socket) => {
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nproxy'));
    socket.on('error', () => socket.destroy());
  });
  try {
    const blocked = await listen(denied);
    const target = await listen(origin);
    const upstream = await listen(proxy);
    const body = {
      dns: { servers: [{ type: 'udp', server: host }] },
      outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'http', tag: 'proxy', server: host, server_port: upstream }],
      route: { rules: [{ port: blocked, action: 'reject' }, { port: 53, invert: true, action: 'route', outbound: 'direct' }], final: 'proxy' }
    };
    for (const mode of ['rule', 'global', 'direct']) {
      await run(cli, body, target, blocked, mode);
    }
    body.route.rules[1] = { port: 53, port_range: [target + ':' + target], outbound: 'direct' };
    await run(cli, body, target, blocked, 'rule');
    body.outbounds.push({ type: 'selector', tag: 'choice', outbounds: ['proxy', 'direct'], default: 'proxy' });
    body.route.rules = [body.route.rules[0], { clash_mode: 'rule', outbound: 'choice' },
      { clash_mode: 'global', outbound: 'choice' }, { clash_mode: 'direct', outbound: 'direct' }];
    const cache = path.join(dir, 'cache.db');
    await run(cli, body, target, blocked, 'rule', cache, true);
    await run(cli, body, target, blocked, 'rule', cache);
    console.log('PASS: native loopback routing after start and mode switches');
  } finally {
    denied.close();
    fs.rmSync(dir, { recursive: true, force: true });
    origin.close();
    proxy.close();
  }
}
module.exports = verifyLoopback;
