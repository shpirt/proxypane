const assert = require('node:assert/strict');
const path = require('node:path');
const { SessionCoordinator } = require(process.argv[2]);
const { ResourceSessionDriver, ReloadError } = require(path.join(path.dirname(process.argv[2]), 'ResourceSessionDriver.js'));
const { ProfilePreparation } = require(path.join(path.dirname(process.argv[2]), 'ProfilePreparation.js'));
const tick = () => new Promise(resolve => setImmediate(resolve));
const planA = {
  ipv4: { address: '172.19.0.1', prefixLength: 30 },
  ipv6: { address: 'fdfe:dcba:9876::1', prefixLength: 126 },
  routes: [{ address: '0.0.0.0', prefixLength: 0 }, { address: '::', prefixLength: 0 }],
  dnsServers: ['172.19.0.2'],
  mtu: 1500,
  apps: { mode: 'all', bundles: [] }
};

function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
function fixture() {
  const events = [];
  let protector;
  const resources = {
    tunnel: {
      async open() { events.push('open'); return 23; },
      async protect(fd) { events.push(`protect:${fd}`); },
      async close() { events.push('close'); }
    },
    core: {
      async start(fd, token, callback) { events.push(`start:${fd}`); protector = callback; },
      async stop() { events.push('stop'); },
      async drainCallbacks() { events.push('drain'); }
    }
  };
  const driver = new ResourceSessionDriver({ async prepare() { events.push('prepare'); return resources; } });
  return { resources, events, driver, coordinator: new SessionCoordinator(driver), protector: () => protector };
}
async function main() {
  {
    // A changed platform plan is a normal decision, without touching the existing resources.
    const f = fixture();
    const plan = planA;
    f.resources.plan = plan;
    const policy = { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' };
    const token = { cancelled: false, whenCancelled: new Promise(() => {}) };
    let next = plan;
    const driver = new ResourceSessionDriver({
      async prepare() { return f.resources; },
      async prepareReload() { return { plan: next, config: '{}', workDir: '/w' }; }
    });
    await driver.start('p1', token, policy);
    f.resources.core.reload = async () => { f.events.push('reload'); };
    for (next of [{ ...plan, mtu: 1400 }, { ...plan, dnsServers: ['172.19.0.3'] },
      { ...plan, routes: [...plan.routes, { address: '192.0.2.0', prefixLength: 24 }] },
      { ...plan, ipv6: { address: 'fdfe:dcba:9876::2', prefixLength: 126 } }]) {
      assert.equal(await driver.reload('p1', token, policy, policy), 'rebuild');
    }
    next = plan;
    delete f.resources.core.reload;
    assert.equal(await driver.reload('p2', token, policy), 'rebuild');
    assert.deepEqual(f.events, ['open', 'start:23']);
    await driver.release();
  }
  // Global with an empty shared choice lets the core restore the member.
  // A settings request already in flight must not reload or erase that discovery.
  for (const sharedGlobalSelector of [true, false]) {
    const f = fixture();
    f.resources.plan = planA;
    f.resources.core.reload = async () => { f.events.push('reload'); };
    const c = new SessionCoordinator(new ResourceSessionDriver({
      async prepare() { return f.resources; },
      async prepareReload() { return { plan: planA, globalSelectorTag: 'Proxy', sharedGlobalSelector }; }
    }));
    const policy = { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: '' };
    c.start('initial', 'p:r1', policy);
    await tick();
    c.setPolicy({ ...policy, globalOutbound: 'first' });
    const result = await c.applyChange('edit', 'p:r1', { ...policy, appProxyMode: 'all' });
    assert.equal(result, sharedGlobalSelector ? 'unchanged' : 'applied');
    assert.equal(f.events.includes('reload'), !sharedGlobalSelector);
    assert.equal(c.policy().globalOutbound, sharedGlobalSelector ? 'first' : '');
    assert.equal(c.policy().appProxyMode, 'all');
    await c.stop();
  }
  {
    // The current policy includes successful hot mode/selection writes since the last reload.
    const f = fixture();
    const initial = { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' };
    const hot = { ...initial, routingMode: 'global', globalOutbound: 'first' };
    const manual = { ...hot, appProxyMode: 'all', appProxyBundles: [] };
    let plan = planA;
    f.resources.plan = plan;
    f.resources.core.reload = async fd => { f.events.push(`reload:${fd}`); };
    const c = new SessionCoordinator(new ResourceSessionDriver({
      async prepare() { return f.resources; },
      async prepareReload() { return { plan, config: '{}', workDir: '/w' }; }
    }));
    c.start('initial', 'p:r1', initial);
    await tick();
    c.setPolicy(hot);
    const notices = [];
    c.setObserver(snapshot => notices.push([snapshot.operationId, c.profileRef(), c.policy()]));
    assert.equal(await c.applyChange('manual', 'p:r1', manual), 'unchanged');
    assert.equal(await c.applyChange('manual', 'p:r1', manual), 'unchanged');
    assert.deepEqual(notices, [['initial', 'p:r1', manual]]);
    assert.deepEqual(f.events, ['open', 'start:23']);

    plan = { ...planA, apps: { mode: 'except', bundles: ['com.example.browser'] } };
    const scoped = { ...manual, appProxyMode: 'except', appProxyBundles: plan.apps.bundles };
    assert.equal(await c.applyChange('scope', 'p:r1', scoped), 'rebuild');
    assert.deepEqual(c.policy(), manual);
    assert.equal(c.snapshot().operationId, 'initial');
    assert.equal(notices.length, 1);
    assert.deepEqual(f.events, ['open', 'start:23']);
    plan = planA;

    const selected = { ...manual, globalOutbound: 'second' };
    const direct = { ...selected, routingMode: 'direct' };
    assert.equal(await c.applyChange('member', 'p:r1', selected), 'applied');
    assert.equal(await c.applyChange('mode', 'p:r1', direct), 'applied');
    // The selector keeps its last member outside global mode. The UI omits it in policy edits.
    const equal = { ...direct, globalOutbound: '', appProxyMode: 'profile' };
    assert.equal(await c.applyChange('equivalent', 'p:r1', equal), 'unchanged');
    assert.equal(c.policy().globalOutbound, 'second');
    assert.equal(c.snapshot().operationId, 'mode');
    assert.equal(await c.applyChange('revision', 'p:r2', direct), 'applied');
    assert.deepEqual(f.events, ['open', 'start:23', 'reload:23', 'reload:23', 'reload:23']);
    assert.deepEqual(notices.at(-1), ['revision', 'p:r2', direct]);
    for (const stale of ['manual', 'scope', 'mode']) {
      await assert.rejects(c.applyChange(stale, 'p:r1', manual), /busy/);
    }
    assert.equal(c.snapshot().state, 'Connected');
    assert.equal(c.profileRef(), 'p:r2');
    await c.stop();
  }
  {
    const f = fixture(); f.coordinator.start('one', 'profile'); await tick();
    assert.equal(f.coordinator.snapshot().state, 'Connected');
    const old = f.protector(); await old.protect(25);
    for (const fd of [-1, 1.2, NaN, Infinity, 2147483648]) await assert.rejects(old.protect(fd), /invalid_protect_fd/);
    await f.coordinator.stop();
    assert.deepEqual(f.events, ['prepare', 'open', 'start:23', 'protect:25', 'stop', 'drain', 'close']);
    f.coordinator.start('two', 'profile'); await tick();
    await assert.rejects(old.protect(26), /protection_closed/);
    assert(!f.events.includes('protect:26')); await f.coordinator.stop();
  }
  {
    const f = fixture(), open = deferred();
    f.resources.tunnel.open = () => { f.events.push('open'); return open.promise; };
    f.coordinator.start('op', 'profile'); await tick(); const stopped = f.coordinator.stop();
    assert.deepEqual(f.events, ['prepare', 'open']);
    open.resolve(23); await stopped;
    assert.deepEqual(f.events, ['prepare', 'open', 'stop', 'drain', 'close']);
  }
  {
    const f = fixture(), protect = deferred();
    f.resources.tunnel.protect = () => { f.events.push('protect'); return protect.promise; };
    f.coordinator.start('op', 'profile'); await tick();
    const pending = assert.rejects(f.protector().protect(40), /protection_closed/);
    const stopped = f.coordinator.stop();
    await assert.rejects(f.protector().protect(41), /protection_closed/);
    await tick(); assert.deepEqual(f.events, ['prepare', 'open', 'start:23', 'protect', 'stop']);
    assert.equal(f.coordinator.snapshot().state, 'Stopping');
    protect.resolve(); await pending; await stopped;
    assert.deepEqual(f.events.slice(-2), ['drain', 'close']);
  }
  for (const failure of ['open', 'start']) {
    const f = fixture();
    if (failure === 'open') f.resources.tunnel.open = async () => { throw new Error('open failed'); };
    else f.resources.core.start = async () => { throw new Error('partial core failed'); };
    f.coordinator.start('op', 'profile'); await tick();
    assert.equal(f.coordinator.snapshot().state, 'Idle');
    assert.equal(f.coordinator.snapshot().error, 'start_failed');
    assert.deepEqual(f.events.slice(-3), ['stop', 'drain', 'close']);
  }
  for (const fd of [-1, NaN, 1.1, 2147483648]) {
    const f = fixture(); f.resources.tunnel.open = async () => fd;
    f.coordinator.start('op', 'profile'); await tick();
    assert.equal(f.coordinator.snapshot().error, 'start_failed');
    assert(!f.events.some(value => value.startsWith('start:')));
    assert.equal(f.events.at(-1), 'close');
  }
  for (const failure of ['stop', 'drain', 'close']) {
    const f = fixture(); f.coordinator.start('op', 'profile'); await tick();
    const owner = failure === 'close' ? f.resources.tunnel : f.resources.core;
    const method = failure === 'drain' ? 'drainCallbacks' : failure;
    const original = owner[method];
    owner[method] = async () => { f.events.push('failed:' + failure); throw new Error('failure'); };
    assert.equal((await f.coordinator.stop()).state, 'Failed');
    assert.throws(() => f.coordinator.start('next', 'profile'), /busy/);
    const before = f.events.slice();
    assert(!before.includes('close')); // no later phase runs after a failed release
    owner[method] = original;
    assert.equal((await f.coordinator.stop()).state, 'Idle');
    assert.equal(f.events.filter(x => x === 'stop').length, 1);
    assert.equal(f.events.filter(x => x === 'drain').length, 1);
    assert.equal(f.events.filter(x => x === 'close').length, 1);
  }
  {
    const f = fixture(); f.resources.tunnel.protect = async () => { throw new Error('platform rejected'); };
    f.coordinator.start('op', 'profile'); await tick();
    await assert.rejects(f.protector().protect(24), /platform rejected/);
    assert.equal((await f.coordinator.stop()).state, 'Idle');
  }
  {
    const prepared = deferred(), f = fixture();
    const driver = new ResourceSessionDriver({ prepare: () => prepared.promise });
    const c = new SessionCoordinator(driver); c.start('op', 'profile'); await tick();
    await assert.rejects(driver.release(), /acquisition_pending/);
    const stopped = c.stop(); prepared.resolve(f.resources); await stopped;
    assert.deepEqual(f.events, ['stop', 'drain', 'close']);
  }
  {
    const driver = new ResourceSessionDriver({ async prepare() { throw new Error('invalid profile'); } });
    const c = new SessionCoordinator(driver); c.start('op', 'profile'); await tick();
    assert.equal(c.snapshot().state, 'Idle'); assert.equal(c.snapshot().error, 'start_failed');
  }
  {
    // ProfilePreparation.prepareReload classifies derivation/store errors as non-destructive ReloadError.
    const customSelf = 'org.custom.signed.app';
    const prep = new ProfilePreparation(
      {
        async readBody(ref) {
          if (ref === 'missing') throw Object.assign(new Error('nope'), { code: 'not_found' });
          if (ref === 'self-excluded') {
            return JSON.stringify({
              dns: { servers: [{ type: 'udp', server: '223.5.5.5' }] },
              inbounds: [{ type: 'tun', exclude_package: [customSelf] }],
              outbounds: [{ type: 'direct', tag: 'direct' }]
            });
          }
          return 'not-json';
        }
      },
      { async workDir() { return '/tmp/work'; } },
      () => ({ async open() { return 1; }, async protect() {}, async close() {} }),
      { async sessionStart() {}, sessionCancel() {}, async sessionStop() {}, async sessionDrain() {}, sessionSettle() { return true; } },
      customSelf
    );
    const token = { cancelled: false, whenCancelled: new Promise(() => {}) };
    await assert.rejects(prep.prepareReload('missing', token),
      err => err instanceof ReloadError && err.nonDestructive === true && err.code === 'store_not_found');
    await assert.rejects(prep.prepareReload('bad-json', token),
      err => err instanceof ReloadError && err.nonDestructive === true && err.code.startsWith('profile_'));
    await assert.rejects(prep.prepareReload('self-excluded', token),
      err => err instanceof ReloadError && err.nonDestructive === true &&
        err.code === 'profile_unsupported:apps.self_excluded');
  }
  {
    // ResourceSessionDriver.reload classifies pre-close errors as nonDestructive and core swap failures as destructive.
    const planB = { ...planA, mtu: 1400 };
    const events = [];
    let reloadErr = null;
    let nextPlan = planA;
    const modes = [];
    let prepErr = null;
    const resources = {
      plan: planA, logMode: 'info',
      tunnel: { async open() { return 11; }, async protect() {}, async close() { events.push('close'); } },
      core: {
        async start() { events.push('start'); },
        async stop() { events.push('stop'); },
        async drainCallbacks() { events.push('drain'); },
        async reload() { if (reloadErr) throw reloadErr; }
      }
    };
    const driver = new ResourceSessionDriver({
      async prepare() { return resources; },
      async prepareReload() {
        if (prepErr) throw prepErr;
        return { plan: nextPlan, config: '{}', workDir: '/w', logMode: 'disabled' };
      },
      commitLogMode(mode) { modes.push(mode); }
    });
    const c = new SessionCoordinator(driver);
    c.start('op-1', 'p1');
    await tick();
    assert.equal(c.snapshot().state, 'Connected');

    prepErr = new ReloadError('store_not_found', true);
    await assert.rejects(c.applyChange('op-r1', 'p1'), err => err instanceof ReloadError && err.nonDestructive === true && err.code === 'store_not_found');
    assert.equal(c.snapshot().state, 'Connected');
    prepErr = null;

    nextPlan = planB;
    assert.equal(await c.applyChange('op-r2', 'p2'), 'rebuild');
    assert.equal(c.snapshot().operationId, 'op-1');
    assert.equal(c.profileRef(), 'p1');
    assert.equal(c.snapshot().state, 'Connected');
    nextPlan = planA;

    for (const code of ['invalid_config', 'not_running', 'invalid_argument', 'allocation_failed', 'work_unavailable']) {
      reloadErr = Object.assign(new Error('native error'), { code });
      await assert.rejects(c.applyChange(`op-${code}`, 'p1'), err => err instanceof ReloadError && err.nonDestructive === true && err.code === code);
      assert.equal(c.snapshot().state, 'Connected');
    }

    reloadErr = new Error('reload_unsupported');
    assert.equal(await c.applyChange('no-reuse', 'p2'), 'rebuild');
    assert.deepEqual(modes, ['info']);
    reloadErr = null;
    await c.applyChange('op-good', 'p2');
    assert.deepEqual(modes, ['info', 'disabled']);
    reloadErr = Object.assign(new Error('swap failed'), { code: 'core_start_failed' });
    await assert.rejects(c.applyChange('op-fatal', 'p2'), err => err instanceof ReloadError && err.nonDestructive === false && err.code === 'core_start_failed');
    await tick();
    assert.equal(c.snapshot().state, 'Idle');
    assert.equal(c.snapshot().error, 'start_failed');
    assert.deepEqual(events, ['start', 'stop', 'drain', 'close']);
  }
  {
    // applyPolicy failure during start runs reverse cleanup and never publishes Connected;
    // applyPolicy failure after core.reload() is destructive.
    const states = [];
    const events = [];
    let failApply = new Error('mode_not_found');
    const policy = { routingMode: 'global', dnsStrategy: 'profile', globalOutbound: 'node-1' };
    const resources = {
      plan: planA,
      globalSelectorTag: '__pp_global__',
      tunnel: { async open() { events.push('open'); return 12; }, async protect() {}, async close() { events.push('close'); } },
      core: {
        async start() { events.push('start'); },
        async stop() { events.push('stop'); },
        async drainCallbacks() { events.push('drain'); },
        async reload() { events.push('core_reload'); },
        async applyPolicy(p, tag) {
          events.push(`apply:${p.routingMode}:${tag}:${p.globalOutbound}`);
          if (failApply) throw failApply;
        }
      }
    };
    const driver = new ResourceSessionDriver({
      async prepare() { return resources; },
      async prepareReload() { return { plan: planA, config: '{}', workDir: '/w', globalSelectorTag: '__pp_global__' }; }
    });
    const c = new SessionCoordinator(driver);
    c.setObserver(s => states.push(s.state));
    c.start('op-fail-policy', 'p1', policy);
    await tick();
    assert(!states.includes('Connected'));
    assert.equal(c.snapshot().state, 'Idle');
    assert.equal(c.snapshot().error, 'start_failed');
    assert.deepEqual(events, ['open', 'start', 'apply:global:__pp_global__:node-1', 'stop', 'drain', 'close']);

    events.length = 0;
    failApply = undefined;
    c.start('op-ok-policy', 'p1', policy);
    await tick();
    assert.equal(c.snapshot().state, 'Connected');
    assert.deepEqual(events, ['open', 'start', 'apply:global:__pp_global__:node-1']);

    events.length = 0;
    // Even a busy response cannot preserve the old policy once the core has been swapped.
    failApply = new ReloadError('busy', true);
    await assert.rejects(c.applyChange('op-reload-policy-fail', 'p1', { ...policy, dnsStrategy: 'ipv6_only' }),
      err => err instanceof ReloadError && err.nonDestructive === false && err.code === 'busy');
    await tick();
    assert.equal(c.snapshot().state, 'Idle');
    assert.equal(c.snapshot().error, 'start_failed');
    assert.deepEqual(events, ['core_reload', 'apply:global:__pp_global__:node-1', 'stop', 'drain', 'close']);
  }
  console.log('PASS: resource acquisition, protection admission/drain, stale callbacks, ordered cleanup/retry');
}
const watchdog = setTimeout(() => { console.error('FAIL: resource tests did not settle'); process.exit(1); }, 5000);
main().then(() => clearTimeout(watchdog), error => {
  clearTimeout(watchdog); console.error(error); process.exitCode = 1;
});
