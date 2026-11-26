// ControlSessionClient: byte framing, stale-epoch/out-of-order events, unsolicited reply
// rejection, EOF/timeout recovery with fresh transport instances and backoff, auto-resubscribe,
// stop priority, and attach-existing-session.
const assert = require('node:assert/strict');
require('./resolve.cjs');
const {
  CONTROL_PROTOCOL, ControlSessionClient, encodeFrame, isEndpointGoneError, MAX_RESPONSE_BYTES, parseServerMessage
} = require('@proxypane/contract');

const EPOCH1 = '11111111-2222-4333-8444-555555555555';
const EPOCH2 = '22222222-2222-4333-8444-555555555555';
const REV = 'pp-control-2/1/1';
const OP = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const REF = '0b5f2a8e-1c3d-4e5f-8a9b-0c1d2e3f4a5b:r1';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function snap(phase = 'session', state = 'Connected', error = 'none', reason = '') {
  return { phase, session: { operationId: phase === 'waiting' ? '' : OP, state, error }, reason };
}

class FakeTransport {
  constructor(behavior) {
    this.behavior = behavior;
    this.sent = [];
    this.closed = false;
    this.dataHandler = () => {};
    this.closeHandler = () => {};
  }
  onData(handler) { this.dataHandler = handler; }
  onClose(handler) { this.closeHandler = handler; }
  async connect(path, timeoutMs) {
    if (this.behavior.onConnect) return this.behavior.onConnect(this, path, timeoutMs);
  }
  async send(data) {
    this.sent.push(data);
    if (this.behavior.onSend) return this.behavior.onSend(this, data);
  }
  async close() { this.closed = true; }
  emitText(text) { this.dataHandler(new TextEncoder().encode(text)); }
  emitClose(reason = 'eof') { this.closeHandler(reason); }
}

async function main() {
  // 1. isEndpointGoneError recognizes refused/missing endpoint errors; parseServerMessage rejects mixed frames.
  assert.equal(isEndpointGoneError(new Error('connect ECONNREFUSED')), true);
  assert.equal(isEndpointGoneError({ code: 2301111, message: 'refused' }), true);
  assert.equal(isEndpointGoneError(new Error('timed out')), false);
  assert.throws(() => parseServerMessage(JSON.stringify({
    v: CONTROL_PROTOCOL, id: 1, ok: true, ev: 'state', epoch: EPOCH1, seq: 1, snapshot: snap()
  })), /invalid_response/);

  // 2. Split chunks, stale-epoch/out-of-order events, and unsolicited replies are handled strictly.
  {
    const transports = [];
    const snapshots = [];
    const traffics = [];
    const client = new ControlSessionClient(() => {
      const t = new FakeTransport({
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'hello') {
            // Deliver hello in two chunks.
            const frame = encodeFrame({ v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('waiting', 'Idle') });
            const mid = Math.floor(frame.length / 2);
            setTimeout(() => { tr.emitText(frame.slice(0, mid)); tr.emitText(frame.slice(mid)); }, 1);
          } else if (req.m === 'subscribe') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1,
              subscribed: req.subscribe, snapshot: snap('session', 'Starting')
            })), 1);
          }
        }
      });
      transports.push(t);
      return t;
    }, {
      onSnapshot: s => snapshots.push(s),
      onTraffic: tr => traffics.push(tr)
    }, { requestTimeoutMs: 80, reconnectMinMs: 20, reconnectMaxMs: 60 });

    const attached = await client.attach('/tmp/sock', REV);
    assert.equal(attached.phase, 'waiting');
    await client.subscribe({ state: true, traffic: true });

    const t0 = transports[0];
    // Unsolicited reply without matching pending id is ignored.
    t0.emitText(encodeFrame({ v: CONTROL_PROTOCOL, id: 999, ok: true, epoch: EPOCH1, snapshot: snap('ending', 'Idle') }));
    assert.equal(client.snapshot.session.state, 'Starting');

    // Stale epoch event is ignored.
    t0.emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH2, seq: 1, snapshot: snap('session', 'Failed') }));
    assert.equal(client.snapshot.session.state, 'Starting');

    // Valid event seq=2 accepted; out-of-order seq=1 ignored.
    t0.emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 2, snapshot: snap('session', 'Connected') }));
    assert.equal(client.snapshot.session.state, 'Connected');
    t0.emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 1, snapshot: snap('session', 'Failed') }));
    assert.equal(client.snapshot.session.state, 'Connected');

    // Traffic event accepted.
    t0.emitText(encodeFrame({
      v: CONTROL_PROTOCOL, ev: 'traffic', epoch: EPOCH1, seq: 3,
      traffic: { rxBytes: '123', txBytes: '456', rxRateBps: '10', txRateBps: '20', uptimeMs: 1000, available: true }
    }));
    assert.equal(traffics.length, 1);
    assert.equal(traffics[0].rxBytes, '123');
    await client.close();
  }

  // 3. Request timeout discards old transport, enters syncing, reconnects with fresh instance,
  //    resets event seq on new epoch, and auto-resubscribes.
  {
    const transports = [];
    const statuses = [];
    let attempt = 0;
    const client = new ControlSessionClient(() => {
      const idx = attempt++;
      const t = new FakeTransport({
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'hello') {
            const ep = idx === 0 ? EPOCH1 : EPOCH2;
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: ep, rev: REV, snapshot: snap('session', 'Connected')
            })), 1);
          } else if (req.m === 'subscribe') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: idx === 0 ? EPOCH1 : EPOCH2,
              subscribed: req.subscribe, snapshot: snap('session', 'Connected')
            })), 1);
          } else if (req.m === 'logs') {
            // Timeout on first transport; never reply!
          }
        }
      });
      transports.push(t);
      return t;
    }, {
      onStatus: s => statuses.push(s)
    }, { requestTimeoutMs: 40, reconnectMinMs: 25, reconnectMaxMs: 100 });

    await client.attach('/tmp/sock', REV);
    await client.subscribe({ state: true, traffic: true });
    // Advance event seq on EPOCH1.
    transports[0].emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 10, snapshot: snap('session', 'Connected') }));

    await assert.rejects(client.pullLogs(0, 10), /timed out; state unknown/);
    assert.equal(transports[0].closed, true);
    assert(statuses.includes('syncing'));

    // Wait for backoff reconnect + auto-resubscribe on fresh transport[1] with EPOCH2.
    await sleep(80);
    assert.equal(transports.length >= 2, true);
    assert.equal(client.connectionStatus, 'connected');
    assert.equal(client.currentEpoch, EPOCH2);
    assert(transports[1].sent.some(s => JSON.parse(s.trim()).m === 'subscribe'));
    // seq=1 on EPOCH2 is accepted because lastEventSeq reset on epoch change.
    transports[1].emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH2, seq: 1, snapshot: snap('session', 'Stopping') }));
    assert.equal(client.snapshot.session.state, 'Stopping');
    await client.close();
  }

  // 4. Unexpected EOF enters syncing (never service_ended), then ECONNREFUSED on reconnect marks service_ended(abnormal=true).
  {
    let attempt = 0;
    const ended = [];
    const statuses = [];
    const transports = [];
    const client = new ControlSessionClient(() => {
      const idx = attempt++;
      const t = new FakeTransport({
        onConnect() {
          if (idx >= 1) throw new Error('connect ECONNREFUSED');
        },
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'hello') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('session', 'Connected')
            })), 1);
          }
        }
      });
      transports.push(t);
      return t;
    }, {
      onStatus: s => statuses.push(s),
      onServiceEnded: (abnormal, last) => ended.push({ abnormal, last })
    }, { requestTimeoutMs: 50, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    transports[0].emitClose('server closed');
    assert.equal(client.connectionStatus, 'syncing');
    assert.equal(ended.length, 0);

    await sleep(60);
    assert.equal(client.connectionStatus, 'service_ended');
    assert.equal(ended.length, 1);
    assert.equal(ended[0].abnormal, true);
    await client.close();
  }

  // 5. Stop priority: stop while disconnected reconnects to existing endpoint; stop timeout stays unknown (not service_ended).
  {
    let mode = 'timeout';
    const client = new ControlSessionClient(() => new FakeTransport({
      onConnect() {
        if (mode === 'gone') throw new Error('ENOENT');
      },
      onSend(tr, data) {
        const req = JSON.parse(data.trim());
        if (req.m === 'hello') {
          setTimeout(() => tr.emitText(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('session', 'Connected')
          })), 1);
        }
        // stop times out when mode === 'timeout'.
      }
    }), {}, { requestTimeoutMs: 35, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    await assert.rejects(client.stop(), /stop timed out; state unknown/);
    assert.notEqual(client.connectionStatus, 'service_ended');

    // Now endpoint is gone -> stop confirms service_ended.
    mode = 'gone';
    const res = await client.stop();
    assert.equal(res.ended, true);
    assert.equal(client.connectionStatus, 'service_ended');
  }

  // 6. Multi-byte UTF-8 split across chunks decodes cleanly.
  {
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend(tr, data) {
        const req = JSON.parse(data.trim());
        if (req.m === 'hello') {
          setTimeout(() => tr.emitText(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('waiting', 'Idle')
          })), 1);
        } else if (req.m === 'logs') {
          const bytes = new TextEncoder().encode(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1,
            logs: { nextSeq: 1, dropped: 0, entries: [{ seq: 1, tsMs: 1000, level: 'info', text: '中文' }] }
          }));
          // Split right inside the 3-byte UTF-8 character '中'.
          const idx = bytes.indexOf(0xe4);
          setTimeout(() => {
            tr.dataHandler(bytes.subarray(0, idx + 1));
            tr.dataHandler(bytes.subarray(idx + 1));
          }, 1);
        }
      }
    }), {}, { requestTimeoutMs: 80, reconnectMinMs: 20, reconnectMaxMs: 60 });
    await client.attach('/tmp/sock', REV);
    const page = await client.pullLogs(0, 10);
    assert.equal(page.entries[0].text, '中文');
    await client.close();
  }

  // 7. hello timeout closes transport and leaves connected=false.
  {
    const transports = [];
    const client = new ControlSessionClient(() => {
      const t = new FakeTransport({});
      transports.push(t);
      return t;
    }, {}, { requestTimeoutMs: 30, reconnectMinMs: 20, reconnectMaxMs: 60 });
    await assert.rejects(client.attach('/tmp/sock', REV), /hello timed out/);
    assert.equal(transports[0].closed, true);
    assert.equal(client.connected, false);
  }

  // 8. stop(path, revision) on a fresh unattached client probes the socket rather than assuming ended.
  {
    let probed = 0;
    const client = new ControlSessionClient(() => new FakeTransport({
      onConnect() { probed++; throw new Error('ENOENT'); }
    }), {}, { requestTimeoutMs: 40, reconnectMinMs: 20, reconnectMaxMs: 60 });
    const res = await client.stop('/tmp/sock', REV);
    assert.equal(probed, 1);
    assert.equal(res.ended, true);
    assert.equal(client.connectionStatus, 'service_ended');
  }

  // 9. tryReconnect seeing terminal ending/Idle snapshot transitions to service_ended without subscribing.
  {
    let attempt = 0;
    const transports = [];
    const ended = [];
    const client = new ControlSessionClient(() => {
      const idx = attempt++;
      const t = new FakeTransport({
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'hello') {
            const s = idx === 0 ? snap('session', 'Connected') : snap('ending', 'Idle');
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: s
            })), 1);
          } else if (req.m === 'subscribe' && idx === 0) {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1,
              subscribed: req.subscribe, snapshot: snap('session', 'Connected')
            })), 1);
          }
        }
      });
      transports.push(t);
      return t;
    }, {
      onServiceEnded: (abnormal, last) => ended.push({ abnormal, last })
    }, { requestTimeoutMs: 50, reconnectMinMs: 20, reconnectMaxMs: 60 });
    await client.attach('/tmp/sock', REV);
    await client.subscribe({ state: true, traffic: false });
    transports[0].emitClose('eof');
    await sleep(60);
    assert.equal(client.connectionStatus, 'service_ended');
    assert.equal(ended.length, 1);
    assert.equal(ended[0].abnormal, false);
    assert.equal(transports[1].sent.some(s => JSON.parse(s.trim()).m === 'subscribe'), false);
    await client.close();
  }

  // 10. Oversize frame drops connection.
  {
    const transports = [];
    const client = new ControlSessionClient(() => {
      const t = new FakeTransport({
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'hello') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('waiting', 'Idle')
            })), 1);
          }
        }
      });
      transports.push(t);
      return t;
    }, {}, { requestTimeoutMs: 80, reconnectMinMs: 20, reconnectMaxMs: 60 });
    await client.attach('/tmp/sock', REV);
    transports[0].emitText('x'.repeat(MAX_RESPONSE_BYTES + 10));
    assert.equal(transports[0].closed, true);
    await client.close();
  }

  console.log('PASS: ControlSessionClient framing, events, recovery, stop priority and limits');
}

main().catch(error => { console.error(error); process.exit(1); });
