const assert = require('node:assert/strict');
const { fake, load } = require('./resolve.cjs');
let socket;
const logs = [];
fake('@kit.PerformanceAnalysisKit', { hilog: {
  info: (...args) => logs.push(args), warn: (...args) => logs.push(args)
} });
fake('@kit.NetworkKit', { socket: { constructLocalSocketInstance: () => socket } });
const { LocalSocketTransport } = load('LocalSocketTransport');

function harness(faults = []) {
  const calls = [], handlers = {}, delivered = [];
  const failure = new Error('private path');
  const step = key => {
    calls.push(key);
    if (faults.includes(key)) throw new Error('private detail');
  };
  socket = {
    on(key, handler) { step('on-' + key); handlers[key] = handler; },
    off(key) { step('off-' + key); },
    async connect() { if (faults.includes('connect')) throw failure; },
    close() { step('close'); return faults.includes('reject') ? Promise.reject(Error('private rejection')) : Promise.resolve(); }
  };
  const adapter = new LocalSocketTransport();
  adapter.onData(bytes => delivered.push(bytes[0]));
  adapter.onClose(reason => delivered.push(reason));
  return { adapter, handlers, calls, delivered, failure };
}

async function run() {
  for (const key of ['message', 'close', 'error']) {
    const { adapter, calls, handlers, delivered } = harness(['off-' + key]);
    await adapter.connect('/sandbox', 20);
    handlers.message({ message: Uint8Array.of(1).buffer });
    await adapter.close();
    await adapter.close();
    assert.deepEqual(calls.slice(-4), ['off-message', 'off-close', 'off-error', 'close']);
    assert.equal(calls.filter(k => k === 'close').length, 1);
    handlers.message({ message: Uint8Array.of(2).buffer });
    handlers.close();
    handlers.error({ code: 1 });
    assert.deepEqual(delivered, [1]);
    await assert.rejects(adapter.send('a'), /not connected/);
    await assert.rejects(adapter.connect('/sandbox', 20));
  }
  for (const failureMode of ['close', 'reject']) {
    const { adapter, calls, failure } = harness(['connect', 'off-close', failureMode]);
    await assert.rejects(adapter.connect('/sandbox', 20), e => e === failure);
    assert.equal(calls.at(-1), 'close');
    const second = harness([failureMode]);
    await second.adapter.connect('/sandbox', 20);
    await assert.rejects(second.adapter.close());
  }
  const pending = harness();
  let complete;
  socket.connect = () => new Promise(resolve => { complete = resolve; });
  const connecting = pending.adapter.connect('/sandbox', 20);
  const closing = pending.adapter.close();
  assert.equal(pending.adapter.close(), closing);
  complete();
  await closing;
  await assert.rejects(connecting, /closed during connect/);
  assert.equal(pending.calls.filter(k => k === 'close').length, 1);
  const partial = harness(['on-close']);
  await assert.rejects(partial.adapter.connect('/sandbox', 20), /private detail/);
  assert.equal(partial.calls.at(-1), 'close');
  const peer = harness();
  await peer.adapter.connect('/sandbox', 20);
  peer.handlers.close();
  peer.handlers.error({ code: 1 });
  await peer.adapter.close();
  assert.deepEqual(peer.delivered, ['server closed']);
  assert.equal(peer.calls.at(-1), 'close');
  assert.ok(!JSON.stringify(logs).includes('private'));
  console.log('PASS local socket setup, independent detach, close, primary error and late events');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
