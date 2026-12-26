// ControlSessionClient: byte framing, stale-epoch/out-of-order events, unsolicited reply
// rejection, EOF/timeout recovery with fresh transport instances and backoff, auto-resubscribe,
// stop priority, and attach-existing-session.
const assert = require('node:assert/strict');
const { mock } = require('node:test');
require('./resolve.cjs');
const {
  CONTROL_PROTOCOL, ControlSessionClient, encodeFrame, isEndpointGoneError, MAX_RESPONSE_BYTES, parseRequest, parseServerMessage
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
  async close() {
    this.closed = true;
    if (this.behavior.close) return this.behavior.close();
  }
  emitText(text) { this.dataHandler(new TextEncoder().encode(text)); }
  emitClose(reason = 'eof') { this.closeHandler(reason); }
}

// Recovery tests control the reply and close order on each successive transport.
function recoveryClient(behavior) {
  const transports = [], statuses = [], ended = [];
  const client = new ControlSessionClient(() => {
    const transport = new FakeTransport(behavior(transports.length));
    transports.push(transport);
    return transport;
  }, { onStatus: status => statuses.push(status), onServiceEnded: abnormal => ended.push(abnormal) },
  { reconnectMinMs: 500 });
  return { client, transports, statuses, ended };
}

function recoveryReply(req, epoch = EPOCH1, snapshot = snap()) {
  const reply = { v: CONTROL_PROTOCOL, id: req.id, epoch, ok: true, snapshot };
  if (req.m === 'hello') reply.rev = REV;
  if (req.m === 'subscribe') reply.subscribed = req.subscribe;
  return reply;
}

async function checkHelloGate() {
  const { client, transports } = recoveryClient(() => ({
    onSend(tr, data) {
      const req = JSON.parse(data);
      if (req.m !== 'hello') tr.emitText(encodeFrame(recoveryReply(req, req.epoch || EPOCH1)));
    }
  }));
  try {
    for (const epoch of [EPOCH1, EPOCH2]) {
      const opening = epoch === EPOCH1 ? client.attach('/tmp/sock', REV) : client.verifyConnection();
      await new Promise(resolve => setImmediate(resolve));
      const tr = transports.at(-1);
      const hello = parseRequest(tr.sent[0]);
      assert.equal(hello.m, 'hello');
      // Even a valid old epoch cannot be used on the new socket.
      const calls = await Promise.allSettled([
        client.getMode(), client.setMode('direct'), client.start(OP, REF), client.subscribe({ state: true, traffic: true })
      ]);
      tr.emitText(encodeFrame(recoveryReply(hello, epoch)));
      await opening;
      assert.deepEqual(calls.map(c => c.reason?.message), Array(4).fill('not connected'));
      assert.equal(client.currentEpoch, epoch);
      assert.equal(tr.sent.length, 1); // rejected subscription was not retained
      if (epoch === EPOCH1) tr.emitClose();
    }
  } finally {
    await client.close();
  }
}

async function checkSendFailure(sync) {
  const { client, transports } = recoveryClient(index => ({
    onSend(tr, data) { tr.emitText(encodeFrame(recoveryReply(parseRequest(data), index ? EPOCH2 : EPOCH1))); }
  }));
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    await client.attach('/tmp/sock', REV);
    transports[0].send = () => {
      if (sync) throw new Error('socket failure');
      return Promise.reject(new Error('socket failure'));
    };
    await assert.rejects(client.getMode(), /send failed/);
    assert.equal(transports[0].closed, true);
    assert.equal(client.connectionStatus, 'syncing');
    await client.verifyConnection();
    // A valid reply can arrive before the platform reports a send error.
    transports[1].send = data => {
      transports[1].emitText(encodeFrame(recoveryReply(parseRequest(data), EPOCH2)));
      return Promise.reject(new Error('late failure'));
    };
    await client.subscribe({ state: true, traffic: false });
    mock.timers.tick(10000);
    assert.equal(client.connected, true);
    assert.equal(client.currentEpoch, EPOCH2);
    assert.equal(transports.length, 2);
  } finally {
    mock.timers.reset();
    await client.close();
  }
}

async function checkPageBudget() {
  const row = { id: OP, domain: '', destination: '', source: '', network: 'tcp', protocol: '',
    ipVersion: 4, inbound: '', inboundType: '', rule: '', outbound: '', outboundType: '', chain: [],
    uploadBytes: '0', downloadBytes: '0', uploadRate: '0', downloadRate: '0', createdAtMs: 1, closedAtMs: null };
  let pages = 0, total = 33, invalidCursor = false;
  const { client, transports } = recoveryClient(() => ({
    onSend(tr, data) {
      const req = parseRequest(data);
      const reply = recoveryReply(req);
      if (req.m === 'connections') {
        const index = req.connections.page ?? 0;
        pages++;
        reply.connections = { cursor: invalidCursor && index ? EPOCH2 : OP, next: index + 1 === total ? -1 : index + 1,
          records: total === 33 && index > 0 ? [] : [{ ...row, createdAtMs: index }] };
      }
      tr.emitText(encodeFrame(reply));
    }
  }));
  try {
    await client.attach('/tmp/sock', REV);
    await assert.rejects(client.listConnections(), /connections_too_large/);
    assert.equal(pages, 32); // empty pages count too, no extra request or partial snapshot
    total = 32;
    const records = await client.listConnections();
    assert.deepEqual(records.map(r => r.createdAtMs), Array.from({ length: total }, (_, i) => i));
    invalidCursor = true;
    await assert.rejects(client.listConnections(), /invalid_cursor/);
    assert.equal(transports.length, 1);
  } finally {
    await client.close();
  }
}

async function main() {
  await checkHelloGate(); // rejects: client sends requests before hello
  await checkSendFailure(true);
  await checkSendFailure(false);
  await checkPageBudget();
  // 1. isEndpointGoneError recognizes refused/missing endpoint errors; parseServerMessage rejects mixed frames.
  assert.equal(isEndpointGoneError(new Error('connect ECONNREFUSED')), true);
  assert.equal(isEndpointGoneError(new Error('ENOENT: no such file or directory')), true);
  assert.equal(isEndpointGoneError({ code: 2301111, message: 'refused' }), true);
  assert.equal(isEndpointGoneError({ code: 2301002, message: 'missing' }), true);
  assert.equal(isEndpointGoneError({ code: 'ENOENT', message: '' }), true);
  assert.equal(isEndpointGoneError({ code: 'ECONNREFUSED' }), true);
  assert.equal(isEndpointGoneError({ code: '2301111' }), true);
  assert.equal(isEndpointGoneError('connect failed: 2301002'), true);
  assert.equal(isEndpointGoneError({ code: 23010020 }), false);
  assert.equal(isEndpointGoneError({ code: 23010020, message: 'ENOENT' }), false);
  assert.equal(isEndpointGoneError({ code: 'EOTHER', message: 'not ENOENT' }), false);
  assert.equal(isEndpointGoneError(new Error('not ENOENT')), false);
  assert.equal(isEndpointGoneError(new Error('non-ECONNREFUSED')), false);
  assert.equal(isEndpointGoneError(new Error('code 23010020')), false);
  assert.equal(isEndpointGoneError(Object.create(null)), false);
  assert.equal(isEndpointGoneError({}), false);
  assert.equal(isEndpointGoneError(undefined), false);
  assert.equal(isEndpointGoneError(new Error('timed out')), false);
  assert.throws(() => parseServerMessage(JSON.stringify({
    v: CONTROL_PROTOCOL, id: 1, ok: true, ev: 'state', epoch: EPOCH1, seq: 1, snapshot: snap()
  })), /invalid_response/);

  // 1b. Attach receiving a non-matching numeric code enters syncing rather than service_ended.
  {
    const client = new ControlSessionClient(() => new FakeTransport({
      onConnect() { throw Object.assign(new Error('other socket error'), { code: 23010020 }); }
    }), {}, { reconnectMinMs: 20, reconnectMaxMs: 40 });
    await assert.rejects(client.attach('/tmp/sock', REV), /other socket error/);
    assert.equal(client.connectionStatus, 'syncing');
    await client.close();
  }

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
    // A live channel must not serve a new identity via snapshot or stop without hello.
    const other = REV + '/foreign';
    const sent = transports[0].sent.length;
    await assert.rejects(client.attach('/tmp/sock', other), /control identity mismatch/);
    await assert.rejects(client.stop('/tmp/sock', other), /control identity mismatch/);
    await assert.rejects(client.connectWithRetry('/tmp/sock', other, 500), /control identity mismatch/);
    assert.equal(transports[0].sent.length, sent);
    assert.equal(transports.length, 1);
    assert.equal(client.connected, true);
    await client.subscribe({ state: true, traffic: true });

    const t0 = transports[0];
    // Unsolicited reply without matching pending id is ignored.
    t0.emitText(encodeFrame({ v: CONTROL_PROTOCOL, id: 999, ok: true, epoch: EPOCH1, snapshot: snap('ending', 'Idle') }));
    assert.equal(client.snapshot.session.state, 'Starting'); // rejects: client accepts unsolicited reply

    // Stale epoch event is ignored.
    t0.emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH2, seq: 1, snapshot: snap('session', 'Failed') }));
    assert.equal(client.snapshot.session.state, 'Starting'); // rejects: client accepts stale-epoch events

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

  // A start ACK is admission. Newer state in the same transport batch must not be rewound
  // by the start() promise continuation, including terminal failure.
  const states = [snap(), snap('ending', 'Failed', 'start_failed'), snap('session', 'Failed', 'start_failed'),
    snap('session', 'Stopping'), snap('ending', 'Idle')];
  for (const finalState of states) for (const ackState of ['Starting', 'Connected']) for (const ackFirst of [true, false]) {
    const state = finalState.session.state;
    const nextOp = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    const observed = [];
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend(tr, data) {
        const req = JSON.parse(data.trim());
        if (req.m === 'hello') {
          tr.emitText(encodeFrame({ v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('waiting', 'Idle') }));
        } else if (req.m === 'start') {
          const ackSnapshot = snap('session', ackState);
          ackSnapshot.session.operationId = req.start.op;
          const ack = encodeFrame({ v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, snapshot: ackSnapshot });
          if (req.start.op === nextOp) { tr.emitText(ack); return; }
          const event = encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 1, snapshot: finalState });
          tr.emitText(ackFirst ? ack + event : event + ack);
        }
      }
    }), { onSnapshot: s => observed.push(s.session.state) });
    try {
      await client.attach('/tmp/sock', REV);
      assert.equal((await client.start(OP, REF)).session.state, ackState);
      assert.deepEqual(client.snapshot, finalState, 'the admission ACK must not overwrite newer service state');
      assert.equal(observed.at(-1), state);
      await client.start(nextOp, REF);
      assert.equal(client.snapshot.session.operationId, nextOp);
      assert.equal(client.snapshot.session.state, ackState);
    } finally { await client.close(); }
  }

  // Coalesced subscribe reply + newer state event in the same batch must preserve the newer event.
  {
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend(tr, data) {
        const req = JSON.parse(data.trim());
        if (req.m === 'hello') {
          tr.emitText(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('waiting', 'Idle')
          }));
        } else if (req.m === 'subscribe') {
          const ack = encodeFrame({ v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, snapshot: snap('session', 'Starting') });
          const ev = encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 1, snapshot: snap('session', 'Connected') });
          tr.emitText(ack + ev);
        }
      }
    }));
    try {
      await client.attach('/tmp/sock', REV);
      await client.subscribe({ state: true, traffic: false });
      assert.equal(client.snapshot.session.state, 'Connected');
    } finally { await client.close(); }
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
    let attempts = 0;
    const statusesAfterStop = [];
    let completedProbes = 0;
    let subscribeCallsAfterStop = 0;
    let stopIssued = false;
    const client = new ControlSessionClient(() => new FakeTransport({
      onConnect() {
        attempts++;
        if (mode === 'gone') throw new Error('ENOENT');
      },
      onSend(tr, data) {
        const req = JSON.parse(data.trim());
        if (req.m === 'subscribe') {
          if (stopIssued) {
            subscribeCallsAfterStop++;
          } else {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1,
              subscribed: req.subscribe, snapshot: snap('session', 'Connected')
            })), 1);
          }
        }
        if (req.m === 'hello') {
          setTimeout(() => tr.emitText(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('session', 'Connected')
          })), 1);
        }
        // stop times out when mode === 'timeout'.
      }
    }), {
      onStatus: (s, detail) => {
        if (stopIssued) statusesAfterStop.push(s);
        if (detail === 'stop still pending') completedProbes++;
      }
    }, { requestTimeoutMs: 35, stopTimeoutMs: 45, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    await client.subscribe({ state: true, traffic: false }).catch(() => {});
    stopIssued = true;
    await assert.rejects(client.stop(), /stop timed out; state unknown/);
    // Bounded stop-verification probes (max 4) run, never restore 'connected', never send 'subscribe',
    // and stop probing once exhausted.
    // The backoff is a lower bound. A busy host may deliver the fourth probe after 220 ms.
    for (let i = 0; i < 100 && completedProbes < 4 && !statusesAfterStop.includes('connected'); i++) {
      await sleep(10);
    }
    // Count completed handshakes, then observe beyond the maximum retry delay.
    await sleep(80);
    assert.equal(statusesAfterStop.includes('connected'), false, 'stop timeout must never restore connected'); // rejects: client connectWithRetry ignores stopIntent
    assert.equal(subscribeCallsAfterStop, 0, 'stop timeout must never send subscribe');
    assert.equal(client.connectionStatus, 'syncing');
    assert.equal(completedProbes, 4);
    assert.equal(attempts, 5, 'initial attach plus four stop-verification probes');

    // Now endpoint is gone -> an explicit stop can still probe and confirm service_ended.
    mode = 'gone';
    const res = await client.stop();
    assert.equal(res.ended, true);
    assert.equal(client.connectionStatus, 'service_ended');

    // N2: stopTimeoutMs (80 ms) > requestTimeoutMs (20 ms) lets a 35 ms stop reply succeed.
    const slowClient = new ControlSessionClient(() => new FakeTransport({
      onSend(tr, data) {
        const req = JSON.parse(data.trim());
        if (req.m === 'hello') {
          setTimeout(() => tr.emitText(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('session', 'Connected')
          })), 1);
        } else if (req.m === 'stop') {
          setTimeout(() => tr.emitText(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, snapshot: snap('ending', 'Idle')
          })), 35);
        }
      }
    }), {}, { requestTimeoutMs: 20, stopTimeoutMs: 80, reconnectMinMs: 20, reconnectMaxMs: 60 });
    await slowClient.attach('/tmp/sock', REV);
    const slowStop = await slowClient.stop();
    assert.equal(slowStop.ended, true);
  }

  // Automatic stops belong to one process and operation across EOF, retry,
  // stop verification and replies that race with a replacement state event.
  {
    const expected = { epoch: EPOCH1, operationId: OP };
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend(tr, data) {
        const req = parseRequest(data);
        tr.emitText(encodeFrame({ v: CONTROL_PROTOCOL, id: req.id, ok: true,
          epoch: EPOCH2, rev: REV, snapshot: snap() }));
      }
    }));
    await assert.rejects(client.stop(undefined, undefined, expected), /stale_operation/);
    assert.equal(client.connectionStatus, 'disconnected');
    const launching = client.connectWithRetry('/tmp/sock', REV, 1000);
    await assert.rejects(client.stop('/tmp/sock', REV, expected), /stale_operation/);
    assert.deepEqual(await launching, snap());
    assert.equal(client.currentEpoch, EPOCH2);
    await client.close();
  }

  for (const scenario of ['knownEpoch', 'knownOp', 'reconnectEpoch', 'reconnectOp',
    'lateReply', 'wrongAck', 'refused', 'verify', 'match', 'retry', 'terminalEof', 'manual']) {
    const otherOp = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const expected = { epoch: EPOCH1, operationId: OP };
    const replacement = { ...snap(), session: { ...snap().session, operationId: otherOp } };
    const requests = [], ended = [];
    let transport, epoch = EPOCH1, active = snap();
    const client = new ControlSessionClient(() => {
      transport = new FakeTransport({
        onSend(tr, data) {
          const req = parseRequest(data);
          requests.push(req);
          const reply = { v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch };
          if (req.m === 'hello') Object.assign(reply, { rev: REV, snapshot: active });
          if (req.m === 'subscribe') reply.snapshot = active;
          if (req.m === 'stop') {
            reply.snapshot = snap('ending', 'Idle');
            if (scenario === 'verify') reply.snapshot = snap('session', 'Stopping');
            if (scenario === 'wrongAck') reply.snapshot.session.operationId = otherOp;
            if (scenario === 'refused') Object.assign(reply, { ok: false, error: 'stale_operation', snapshot: replacement });
            if (scenario === 'lateReply') {
              tr.emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch, seq: 1, snapshot: replacement }));
            }
          }
          tr.emitText(encodeFrame(reply));
          if (req.m === 'stop' && scenario === 'terminalEof') tr.emitClose('server closed');
        }
      });
      return transport;
    }, { onServiceEnded: abnormal => ended.push(abnormal) }, { reconnectMinMs: 3000 });
    try {
      await client.attach('/tmp/sock', REV);
      await client.subscribe({ state: true, traffic: false });
      if (scenario === 'knownEpoch') expected.epoch = EPOCH2;
      if (scenario === 'knownOp') expected.operationId = otherOp;
      if (scenario === 'retry') transport.emitClose('server closed');
      if (scenario.startsWith('reconnect')) {
        transport.emitClose('server closed');
        if (scenario === 'reconnectEpoch') epoch = EPOCH2;
        else active = replacement;
      }
      const result = client.stop('/tmp/sock', REV, scenario === 'manual' ? undefined : expected);
      if (['match', 'retry', 'terminalEof', 'manual'].includes(scenario)) {
        assert.equal((await result).ended, true);
        assert.equal(requests.at(-1).expectedOp, scenario === 'manual' ? undefined : OP);
        assert.deepEqual(ended, [false]);
        continue;
      }
      if (scenario === 'verify') {
        assert.equal((await result).ended, false);
        epoch = EPOCH2;
        active = replacement;
        await client.verifyConnection();
      } else {
        await assert.rejects(result, /stale_operation/, scenario);
      }
      if (scenario === 'lateReply' || scenario === 'refused') active = replacement;
      const stops = requests.filter(req => req.m === 'stop');
      assert.deepEqual(stops.map(req => req.expectedOp),
        ['lateReply', 'wrongAck', 'refused', 'verify'].includes(scenario) ? [OP] : [], scenario);
      assert.deepEqual(ended, [], scenario);
      assert.equal(client.connected, true, scenario);
      assert.equal(client.currentEpoch, epoch, scenario);
      assert.deepEqual(client.snapshot, active, scenario);
      if (scenario.startsWith('reconnect') || scenario === 'verify') {
        assert.equal(requests.filter(req => req.m === 'subscribe').length, 2, scenario);
      }
      await client.setMode('direct', active.session.operationId);
    } finally {
      await client.close();
    }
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

  // 9. Recovery seeing terminal ending/Idle transitions to service_ended without subscribing.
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

  // EOF owns the terminal notification even if a foreground probe or a
  // resubscription is still settling. Neither continuation may reopen the channel.
  for (const scenario of ['snapshot', 'stop', 'resubscribed', 'refused']) {
    const restoring = scenario === 'resubscribed' || scenario === 'refused';
    const terminal = snap('ending', 'Idle');
    const event = encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 1, snapshot: terminal });
    const { client, transports, statuses, ended } = recoveryClient(index => ({
      onConnect() {
        if (index >= (restoring ? 2 : 1)) throw Error('ENOENT');
      },
      onSend(tr, data) {
        const req = parseRequest(data);
        if (req.m === 'snapshot') return; // Pending until EOF.
        const reply = recoveryReply(req);
        const resubscribe = req.m === 'subscribe' && index === 1;
        if (req.m === 'stop') reply.snapshot = terminal;
        if (resubscribe && scenario === 'refused') {
          Object.assign(reply, { ok: false, error: 'ending', snapshot: terminal });
          delete reply.subscribed;
        }
        tr.emitText(encodeFrame(reply));
        if (req.m === 'stop' || resubscribe) {
          if (scenario === 'resubscribed') tr.emitText(event);
          tr.emitClose('server closed');
        }
      }
    }));
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      await client.attach('/tmp/sock', REV);
      await client.subscribe({ state: true, traffic: false });
      if (restoring) transports[0].emitClose();
      const verify = client.verifyConnection();
      if (!restoring) assert.equal(parseRequest(transports[0].sent.at(-1)).m, 'snapshot');
      if (scenario === 'snapshot') {
        transports[0].emitText(event);
        transports[0].emitClose('server closed');
      }
      if (scenario === 'stop') assert.equal((await client.stop()).ended, true);
      await verify;
      mock.timers.tick(10000);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(ended, [false], scenario);
      assert.deepEqual(statuses.slice(statuses.indexOf('service_ended')), ['service_ended'], scenario);
      assert.equal(transports.length, restoring ? 2 : 1, scenario); // rejects: client retries after terminal EOF
      assert.equal(client.currentEpoch, '', scenario);
    } finally {
      mock.timers.reset();
      await client.close();
    }
  }

  // A terminal event can survive a lost stop reply. Only the stopped operation
  // can settle the command, and a cleanup failure must reach the caller intact.
  for (const outcome of ['idle', 'failed', 'replacement']) {
    const terminal = outcome === 'failed' ? snap('ending', 'Failed', 'cleanup_failed') : snap('ending', 'Idle');
    if (outcome === 'replacement') terminal.session.operationId = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const { client, transports, ended } = recoveryClient(() => ({
      onSend(tr, data) {
        const req = parseRequest(data);
        if (req.m !== 'stop') return tr.emitText(encodeFrame(recoveryReply(req)));
        tr.emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 1, snapshot: terminal }));
        tr.emitClose('server closed');
      }
    }));
    try {
      await client.attach('/tmp/sock', REV);
      await client.subscribe({ state: true, traffic: false });
      const result = client.stop();
      if (outcome === 'replacement') await assert.rejects(result);
      else assert.deepEqual(await result, { ended: true, snapshot: terminal });
      assert.deepEqual(ended, [false]);
      assert.equal(transports.length, 1);
    } finally {
      await client.close();
    }
  }

  // A foreground probe joins the timer's pending hello and returns its new snapshot.
  {
    const replacement = snap();
    replacement.session.operationId = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    let answer;
    const { client, transports } = recoveryClient(index => ({
      onSend(tr, data) {
        const req = parseRequest(data);
        if (index === 1 && req.m === 'hello') {
          answer = () => tr.emitText(encodeFrame(recoveryReply(req, EPOCH2, replacement)));
          return;
        }
        tr.emitText(encodeFrame(recoveryReply(req)));
      }
    }));
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      await client.attach('/tmp/sock', REV);
      transports[0].emitClose();
      mock.timers.tick(500);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(typeof answer, 'function');
      const probe = client.verifyConnection();
      answer();
      assert.deepEqual(await probe, replacement);
      assert.equal(client.currentEpoch, EPOCH2);
      assert.equal(client.connected, true);
      assert.equal(transports.length, 2);
    } finally {
      mock.timers.reset();
      await client.close();
    }
  }

  // A replacement can attach while the old reconnect awaits asynchronous socket close.
  for (const scenario of ['terminalHello', 'terminalSubscribe', 'failedSubscribe']) {
    const release = Promise.withResolvers();
    const { client, transports, ended } = recoveryClient(index => ({
      close: () => index === 1 ? release.promise : undefined,
      onSend(tr, data) {
        const req = parseRequest(data);
        const reply = recoveryReply(req, index === 2 ? EPOCH2 : EPOCH1);
        if (req.m === 'hello' && index === 1 && scenario === 'terminalHello') reply.snapshot = snap('ending', 'Idle');
        if (req.m === 'subscribe' && index === 1) {
          reply.ok = false;
          reply.error = scenario === 'terminalSubscribe' ? 'ending' : 'busy';
          if (reply.error === 'ending') reply.snapshot = snap('ending', 'Idle');
          delete reply.subscribed;
        }
        tr.emitText(encodeFrame(reply));
      }
    }));
    try {
      await client.attach('/tmp/sock', REV);
      await client.subscribe({ state: true, traffic: false });
      transports[0].emitClose();
      const old = client.verifyConnection();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(transports[1].closed, true, scenario);
      await client.attach('/tmp/sock', REV);
      const before = ended.length;
      release.resolve();
      await old;
      assert.equal(ended.length, before, scenario);
      assert.equal(client.connected, true, scenario);
      assert.equal(client.currentEpoch, EPOCH2, scenario);
      assert.deepEqual(await client.verifyConnection(), snap(), scenario);
    } finally {
      release.resolve();
      await client.close();
    }
  }

  // 10. B1: onClose during hello via attach/connectWithRetry does not leak reconnectTimer or fire stale service_ended.
  {
    let connects = 0;
    const ended = [];
    const client = new ControlSessionClient(() => {
      connects++;
      const t = new FakeTransport({
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'hello') {
            if (connects === 1) {
              setTimeout(() => tr.emitText(encodeFrame({
                v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('session', 'Connected')
              })), 1);
            } else {
              // Session 2: server closes immediately during hello.
              setTimeout(() => tr.emitClose('service_ending'), 1);
            }
          } else if (req.m === 'stop') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, snapshot: snap('ending', 'Idle')
            })), 1);
          }
        }
      });
      return t;
    }, {
      onServiceEnded: (abnormal) => ended.push(abnormal)
    }, { requestTimeoutMs: 50, reconnectMinMs: 25, reconnectMaxMs: 60 });

    // Session 1 connects and stops cleanly.
    await client.attach('/tmp/sock', REV);
    await client.stop();
    assert.equal(ended.length, 1);

    // attach() hitting onClose during hello enters syncing with bounded retries (max 3) and stops without leaking timers.
    await assert.rejects(client.attach('/tmp/sock', REV), /service_ending; state unknown/);
    assert.equal(ended.length, 1);
    assert.equal(client.connectionStatus, 'syncing');
    const connectsAfterAttach = connects;
    await sleep(180); // 25 + 50 + 60 = 135 ms for 3 bounded retries
    assert.equal(connects, connectsAfterAttach + 3);
    assert.equal(client.connectionStatus, 'syncing');
    await sleep(100);
    assert.equal(connects, connectsAfterAttach + 3);

    // connectWithRetry() hitting onClose during hello must not leak reconnectTimer after deadline.
    await assert.rejects(client.connectWithRetry('/tmp/sock', REV, 60), /no service:/);
    const connectsAfterDeadline = connects;
    await sleep(60);
    assert.equal(connects, connectsAfterDeadline);
    await client.close();
  }

  // Permission denied while waiting for the extension must wake the retry loop.
  {
    let attempts = 0;
    const client = new ControlSessionClient(() => new FakeTransport({
      onConnect() { attempts++; throw new Error('starting'); }
    }), {}, { reconnectMinMs: 500, reconnectMaxMs: 500 });
    const pending = client.connectWithRetry('/tmp/sock', REV, 2000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 1);
    client.cancelConnectRetry();
    await assert.rejects(pending, /no service/);
    assert.equal(client.connectionStatus, 'disconnected');
    assert.equal(attempts, 1);
    await client.close();
  }

  // Cancellation before socket creation or during hello must not publish a session.
  for (const duringHello of [false, true]) {
    const transports = [];
    const client = new ControlSessionClient(() => {
      const transport = new FakeTransport({});
      transports.push(transport);
      return transport;
    }, {}, { requestTimeoutMs: 1000 });
    const pending = client.connectWithRetry('/tmp/sock', REV, 2000);
    if (duringHello) {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(transports[0].sent.length, 1);
    }
    client.cancelConnectRetry();
    await assert.rejects(pending, /no service/);
    assert.equal(transports.length, duringHello ? 1 : 0);
    assert.ok(transports.every(t => t.closed));
    assert.equal(client.connectionStatus, 'disconnected');
    await client.close();
  }

  // 11. B2: stop() during connectWithRetry() sleep aborts retry and is never clobbered.
  {
    let connects = 0;
    let mode = 'refuse_first';
    const client = new ControlSessionClient(() => {
      connects++;
      return new FakeTransport({
        onConnect() {
          if (mode === 'refuse_first' && connects === 1) throw new Error('starting');
          if (mode === 'gone') throw new Error('ENOENT');
        }
      });
    }, {}, { requestTimeoutMs: 40, reconnectMinMs: 60, reconnectMaxMs: 120 });

    const connecting = client.connectWithRetry('/tmp/sock', REV, 500);
    await sleep(15); // Now sleeping in retryTimer.
    mode = 'gone';
    const stopped = await client.stop('/tmp/sock', REV);
    assert.equal(stopped.ended, true);
    assert.equal(client.connectionStatus, 'service_ended');
    await assert.rejects(connecting, /no service:/);
    await sleep(80);
    assert.equal(client.connectionStatus, 'service_ended');
  }

  // 12. B3: attach() failing with timeout while syncing restores syncing and re-arms reconnect.
  {
    let attempt = 0;
    const transports = [];
    const client = new ControlSessionClient(() => {
      const idx = attempt++;
      const t = new FakeTransport({
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'hello' && idx === 0) {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('session', 'Connected')
            })), 1);
          }
          // idx === 1 (attach probe) times out; idx === 2 (scheduled reconnect) succeeds.
          if (req.m === 'hello' && idx >= 2) {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('session', 'Connected')
            })), 1);
          }
        }
      });
      transports.push(t);
      return t;
    }, {}, { requestTimeoutMs: 30, reconnectMinMs: 25, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    transports[0].emitClose('eof');
    assert.equal(client.connectionStatus, 'syncing');
    await assert.rejects(client.attach('/tmp/sock', REV), /hello timed out/);
    assert.equal(client.connectionStatus, 'syncing');
    await sleep(90);
    assert.equal(client.connectionStatus, 'connected');
    await client.close();
  }

  // 13. N1, N2, N3, N6: tryReconnect subscribe failure drops & retries; invalid options; start/unsubscribe; malformed UTF-8.
  {
    assert.throws(() => new ControlSessionClient(() => new FakeTransport({}), {}, { reconnectMinMs: 0 }),
      /invalid_client_options/);
    assert.equal(isEndpointGoneError(null), false);

    let attempt = 0;
    const transports = [];
    const client = new ControlSessionClient(() => {
      const idx = attempt++;
      const t = new FakeTransport({
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'hello') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('waiting', 'Idle')
            })), 1);
          } else if (req.m === 'start') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, snapshot: snap('session', 'Connected')
            })), 1);
          } else if (req.m === 'subscribe') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: idx !== 1, error: idx === 1 ? 'temporary' : undefined,
              epoch: EPOCH1, subscribed: req.subscribe, snapshot: snap('session', 'Connected')
            })), 1);
          } else if (req.m === 'unsubscribe') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, snapshot: snap('session', 'Connected')
            })), 1);
          } else if (req.m === 'logs') {
            // Malformed UTF-8 byte (0xff) before valid ASCII text must not swallow JSON delimiter.
            const prefix = new TextEncoder().encode('{"v":2,"id":' + req.id + ',"ok":true,"epoch":"' + EPOCH1 +
              '","logs":{"nextSeq":1,"dropped":0,"entries":[{"seq":1,"tsMs":10,"level":"info","text":"');
            const suffix = new TextEncoder().encode('ok"}]}}\n');
            const frame = new Uint8Array(prefix.length + 1 + suffix.length);
            frame.set(prefix, 0);
            frame[prefix.length] = 0xff;
            frame.set(suffix, prefix.length + 1);
            setTimeout(() => tr.dataHandler(frame), 1);
          }
        }
      });
      transports.push(t);
      return t;
    }, {}, { requestTimeoutMs: 50, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    await client.start(OP, REF);
    await client.subscribe({ state: true, traffic: false });
    const page = await client.pullLogs(0, 5);
    assert.equal(page.entries[0].text, '\ufffdok');

    // Trigger EOF -> idx=1 fails subscribe -> drops & retries -> idx=2 succeeds.
    transports[0].emitClose('eof');
    const deadline = Date.now() + 1000;
    while ((transports.length < 3 || client.connectionStatus !== 'connected') && Date.now() < deadline) {
      await sleep(5);
    }
    assert.equal(client.connectionStatus, 'connected');
    assert.equal(transports.length >= 3, true);
    await client.unsubscribe();
    await client.close();
  }

  // 14. B4: slow in-flight tryReconnect() superseded by attach() must not drop attach()'s transport or clear epoch.
  {
    let attempt = 0;
    let rejectSlowConnect;
    const transports = [];
    const client = new ControlSessionClient(() => {
      const idx = attempt++;
      const t = new FakeTransport({
        onConnect() {
          if (idx === 1) {
            // In-flight tryReconnect(): hangs until attach() has already connected.
            return new Promise((_resolve, reject) => { rejectSlowConnect = reject; });
          }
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
    }, {}, { requestTimeoutMs: 50, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    transports[0].emitClose('eof');
    await sleep(30); // tryReconnect() is now hanging inside transport[1].connect().
    assert.equal(attempt, 2);

    // User clicks Connect -> attach() supersedes tryReconnect() with transport[2].
    await client.attach('/tmp/sock', REV);
    assert.equal(client.connected, true);
    assert.equal(client.connectionStatus, 'connected');
    assert.equal(transports[2].closed, false);

    // Superseded tryReconnect() rejects with ECONNREFUSED: must not wipe epoch or close transport[2].
    rejectSlowConnect(new Error('connect ECONNREFUSED'));
    await sleep(20);
    assert.equal(client.connected, true);
    assert.equal(client.connectionStatus, 'connected');
    assert.equal(client.currentEpoch, EPOCH1);
    assert.equal(transports[2].closed, false);
    await client.close();
  }

  // 15. Oversize frame drops connection.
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

  // A stale list must not send the next cursor into a replacement session.
  {
    const pages = [];
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend(tr, data) {
        const req = JSON.parse(data.trim());
        const ack = { v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV };
        if (req.m === 'hello') ack.snapshot = snap();
        else {
          pages.push(req.connections.page ?? 0);
          ack.connections = { cursor: OP, records: [], next: req.connections.page === 1 ? -1 : 1 };
        }
        setTimeout(() => tr.emitText(encodeFrame(ack)), 1);
      }
    }), {}, { requestTimeoutMs: 100 });
    await client.attach('/tmp/sock', REV);
    await assert.rejects(client.listConnections(() => false), /connections_cancelled/);
    assert.deepEqual(pages, [0]);
    assert.deepEqual(await client.listConnections(() => true), []);
    assert.deepEqual(pages, [0, 0, 1]);
    await client.close();
  }

  // 16. listGroups, selectNode, and probeNodes (probe uses extended timeout > requestTimeoutMs).
  {
    const transports = [];
    const client = new ControlSessionClient(() => {
      const t = new FakeTransport({
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'hello') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, rev: REV, snapshot: snap('session', 'Connected')
            })), 1);
          } else if (req.m === 'connections') {
            assert.deepEqual(req.connections, { action: 'counts' });
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, connectionCounts: { active: 2, closed: 1000, all: 1002 }
            })), 1);
          } else if (req.m === 'groups') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1,
              groups: {
                total: 1, offset: 0, hasMore: false, nextOffset: 1,
                groups: [{
                  id: 'proxy', type: 'selector', selectable: true, selected: 'direct-a',
                  members: [{ id: 'direct-a', type: 'direct', delayMs: 18 }]
                }]
              }
            })), 1);
          } else if (req.m === 'select') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, snapshot: snap('session', 'Connected')
            })), 1);
          } else if (req.m === 'probe') {
            // Reply after requestTimeoutMs (30 ms) to verify extended probe timeout.
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1,
              probe: { results: [{ id: 'direct-a', ok: true, delayMs: 22 }] }
            })), 45);
          } else if (req.m === 'get_mode') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1,
              modeState: { current: 'rule', modes: ['rule', 'global', 'direct'] }
            })), 1);
          } else if (req.m === 'set_mode') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1
            })), 1);
          } else if (req.m === 'reload') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1, change: 'applied',
              snapshot: {
                phase: 'session',
                session: { operationId: req.reload.op, state: 'Connected', error: 'none' },
                profileRef: req.reload.profileRef, policy: req.reload.policy,
                reason: ''
              }
            })), 1);
          }
        }
      });
      transports.push(t);
      return t;
    }, {}, { requestTimeoutMs: 30, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    assert.deepEqual(await client.connectionCounts(), { active: 2, closed: 1000, all: 1002 });
    const groupsPage = await client.listGroups(0, 16);
    assert.equal(groupsPage.groups[0].id, 'proxy');
    const selectedSnap = await client.selectNode('proxy', 'direct-a');
    assert.equal(selectedSnap.session.state, 'Connected');
    const modeState = await client.getMode();
    assert.equal(modeState.current, 'rule');
    await client.setMode('global');
    let probePage;
    await assert.doesNotReject(async () => {
      probePage = await client.probeNodes({ nodeIds: ['direct-a'], timeoutMs: 1000, url: 'https://www.baidu.com' });
    });
    assert.equal(probePage.results[0].delayMs, 22);
    const OP2 = '22222222-2222-4222-8222-222222222222';
    const reloadedSnap = await client.reload(OP2, 'p1:r2', { routingMode: 'rule', dnsStrategy: 'ipv4_only', globalOutbound: '' });
    assert.equal(reloadedSnap.session.operationId, OP2);
    assert.equal(reloadedSnap.session.state, 'Connected');
    assert.equal(transports[0].closed, false);
    await client.close();
  }

  // The observer sees frames before the coordinator resumes from await reload().
  // Do not publish a late reply over a different operation or revision.
  for (const scenario of ['reply', 'event', 'replaced', 'revision', 'stopping', 'lateFailure',
    'wrongRef', 'wrongOp', 'wrongState', 'wrongError', 'wrongFailure']) {
    const op = '22222222-2222-4222-8222-222222222222';
    const other = '33333333-3333-4333-8333-333333333333';
    const target = REF.replace(':r1', ':r2');
    const original = { ...snap(), profileRef: REF };
    const applied = { ...snap(), profileRef: target, session: { ...snap().session, operationId: op } };
    const observed = [];
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend(tr, data) {
        const req = JSON.parse(data.trim());
        const base = { v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1 };
        if (req.m === 'hello') return tr.emitText(encodeFrame({ ...base, rev: REV, snapshot: original }));
        const event = snapshot => tr.emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 1, snapshot }));
        if (scenario === 'event') event(applied);
        if (scenario === 'replaced' || scenario === 'lateFailure') event({ ...original, session: { ...original.session, operationId: other } });
        if (scenario === 'revision') event({ ...original, profileRef: REF.replace(':r1', ':r3') });
        if (scenario === 'stopping') event(snap('session', 'Stopping'));
        if (scenario === 'lateFailure') return tr.emitText(encodeFrame({ ...base, ok: false, error: 'reload_unsupported', snapshot: original }));
        if (scenario === 'wrongFailure') return tr.emitText(encodeFrame({
          ...base, ok: false, error: 'invalid_config', snapshot: { ...snap('session', 'Stopping'), profileRef: target }
        }));
        if (scenario === 'wrongRef') applied.profileRef = REF;
        if (scenario === 'wrongOp') applied.session.operationId = other;
        if (scenario === 'wrongState') applied.session.state = 'Stopping';
        if (scenario === 'wrongError') applied.session.error = 'start_failed';
        tr.emitText(encodeFrame({ ...base, change: 'applied', snapshot: applied }));
      }
    }), { onSnapshot: snapshot => observed.push(snapshot) });
    await client.attach('/tmp/sock', REV);
    const result = client.reload(op, target);
    if (scenario === 'lateFailure') await assert.rejects(result, /reload_unsupported/);
    else if (scenario === 'wrongFailure') await assert.rejects(result, /invalid_config/);
    else if (scenario === 'reply' || scenario === 'event') assert.deepEqual(await result, applied);
    else await assert.rejects(result, /stale_operation|invalid_response/); // rejects: late reload overwrites newer event
    const last = observed.at(-1);
    const expectedOp = ['reply', 'event'].includes(scenario) ? op :
      ['replaced', 'lateFailure'].includes(scenario) ? other : OP;
    if (scenario === 'event') assert.equal(observed.length, 2);
    assert.equal(last.session.operationId, expectedOp, scenario);
    assert.equal(client.snapshot, last);
    if (scenario === 'revision') assert.equal(last.profileRef, REF.replace(':r1', ':r3'));
    if (scenario === 'stopping') assert.equal(last.session.state, 'Stopping');
    if (scenario === 'wrongFailure') assert.deepEqual(last, original);
    await client.close();
  }

  // Outside global mode a preference-only confirmation keeps the last actual
  // member, even when the UI supplied a different preview or an empty tag.
  for (const [mode, saved, requested, confirmed, accepted] of [
    ['rule', 'X', '', 'X', true], ['direct', '', 'X', '', true],
    ['rule', 'X', '', '', false], ['rule', '', 'X', 'X', false],
    ['global', 'X', 'Y', 'X', false]
  ]) {
    const policy = { routingMode: mode, dnsStrategy: 'profile', globalOutbound: saved };
    const next = { ...policy, globalOutbound: requested, appProxyMode: 'all' };
    const original = { ...snap(), profileRef: REF, policy };
    const updated = { ...original, policy: { ...next, globalOutbound: confirmed } };
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend(tr, data) {
        const req = parseRequest(data);
        const base = { v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1 };
        tr.emitText(encodeFrame(req.m === 'hello' ? { ...base, rev: REV, snapshot: original } :
          { ...base, change: 'unchanged', snapshot: updated }));
      }
    }));
    await client.attach('/tmp/sock', REV);
    const result = client.reload(EPOCH2, REF, next, OP);
    if (accepted) assert.equal(await result, 'unchanged');
    else await assert.rejects(result, /invalid_response/);
    assert.deepEqual(client.snapshot, accepted ? updated : original);
    await client.close();
  }

  // A pending groups read can discover the shared selector after reload is sent.
  // Only the previously empty member, confirmed by a state event, may be filled in.
  for (const change of ['unchanged', 'rebuild']) {
    for (const scenario of ['discovered', 'global', 'wrongMember', 'alreadyBound', 'otherPolicy']) {
      const policy = { routingMode: scenario === 'global' ? 'global' : 'rule', dnsStrategy: 'profile',
        globalOutbound: scenario === 'alreadyBound' ? 'X' : '' };
      const next = { ...policy, appProxyMode: 'all' };
      const original = { ...snap(), profileRef: REF, policy };
      const seen = { ...original, policy: { ...policy, globalOutbound: 'Y' } };
      if (scenario === 'otherPolicy') seen.policy.dnsStrategy = 'ipv4_only';
      const ack = { ...original, policy: { ...(change === 'rebuild' ? policy : next),
        globalOutbound: scenario === 'wrongMember' ? 'Z' : 'Y' } };
      const client = new ControlSessionClient(() => new FakeTransport({
        onSend(tr, data) {
          const req = parseRequest(data);
          const base = { v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1 };
          if (req.m === 'hello') return tr.emitText(encodeFrame({ ...base, rev: REV, snapshot: original }));
          tr.emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 1, snapshot: seen }));
          if (change === 'unchanged' && scenario === 'global') {
            tr.emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 2, snapshot: ack }));
          }
          tr.emitText(encodeFrame({ ...base, change, snapshot: ack }));
        }
      }));
      await client.attach('/tmp/sock', REV);
      const target = change === 'rebuild' ? REF.replace(':r1', ':r2') : REF;
      const result = client.reload(EPOCH2, target, next, OP);
      const accepted = scenario === 'discovered' || scenario === 'global';
      if (accepted) assert.equal(await result, change);
      else await assert.rejects(result, /invalid_response|stale_operation/, scenario);
      assert.deepEqual(client.snapshot, accepted && change === 'unchanged' ? ack : seen);
      await client.close();
    }
  }

  // Only a well-formed outcome from the original session may authorize a rebuild
  // or confirm a policy without advancing the operation.
  for (const scenario of ['rebuild', 'unchanged', 'unchangedEvent', 'wrongPolicy', 'wrongOrigin',
    'wrongRevision', 'missingResult', 'missingEpoch', 'staleRebuild', 'staleSelect', 'staleMode']) {
    const op = '22222222-2222-4222-8222-222222222222';
    const policy = { routingMode: 'rule', dnsStrategy: 'profile', globalOutbound: '' };
    const next = { ...policy, appProxyMode: 'only', appProxyBundles: ['com.example.app'] };
    const original = { ...snap(), profileRef: REF, policy };
    const updated = { ...original, policy: next };
    const replacement = { ...original, session: { ...original.session, operationId: op } };
    const requests = [], observed = [];
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend(tr, data) {
        const req = parseRequest(data);
        const base = { v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1 };
        if (req.m === 'hello') return tr.emitText(encodeFrame({ ...base, rev: REV, snapshot: original }));
        requests.push(req);
        const event = snapshot => tr.emitText(encodeFrame({ v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 1, snapshot }));
        if (scenario.startsWith('stale')) event(replacement);
        if (scenario === 'unchangedEvent') event(updated);
        const rebuild = ['rebuild', 'wrongOrigin', 'wrongRevision', 'staleRebuild'].includes(scenario);
        const response = { ...base, snapshot: rebuild ? original : updated, change: rebuild ? 'rebuild' : 'unchanged' };
        if (scenario === 'wrongPolicy') response.snapshot = original;
        if (scenario === 'wrongOrigin') response.snapshot = replacement;
        if (scenario === 'wrongRevision') response.snapshot = { ...original, profileRef: 'other:r1' };
        if (scenario === 'missingResult') delete response.change;
        if (scenario === 'missingEpoch') delete response.epoch;
        if (req.m !== 'reload') delete response.change;
        if (req.m === 'set_mode') delete response.snapshot;
        tr.emitText(encodeFrame(response));
      }
    }), { onSnapshot: value => observed.push(value) });
    try {
      await client.attach('/tmp/sock', REV);
      if (scenario === 'rebuild') {
        await assert.rejects(client.setMode('direct', op), /stale_operation/);
        assert.deepEqual(requests, []);
      }
      const result = scenario === 'staleSelect' ? client.selectNode('Proxy', 'Backup', OP) :
        scenario === 'staleMode' ? client.setMode('direct', OP) : client.reload(op, REF, next, OP);
      if (scenario === 'rebuild') assert.equal(await result, 'rebuild');
      else if (scenario.startsWith('unchanged')) assert.equal(await result, 'unchanged');
      else await assert.rejects(result, /invalid.response|stale_operation/, scenario);
      assert.equal(requests[0].expectedOp, OP);
      assert.deepEqual(client.snapshot, scenario.startsWith('stale') ? replacement :
        scenario.startsWith('unchanged') ? updated : original, scenario);
      assert.equal(observed.length, scenario.startsWith('stale') || scenario.startsWith('unchanged') ? 2 : 1, scenario);
      assert.equal(client.snapshot, observed.at(-1));
    } finally {
      await client.close();
    }
  }

  for (const invalid of [{ change: 'unexpected' }, { change: 'rebuild', ok: false },
    { change: 'unchanged', snapshot: undefined }, { change: 'applied', error: 'reload_failed' }]) {
    assert.throws(() => parseServerMessage(JSON.stringify({
      v: CONTROL_PROTOCOL, id: 1, ok: true, epoch: EPOCH1, snapshot: snap(), ...invalid
    })), /invalid_response/);
  }

  // 17. verifyConnection() detects silent peer death on foreground resume and fires onServiceEnded(true).
  {
    const statuses = [];
    const ended = [];
    let attempt = 0;
    const client = new ControlSessionClient(() => {
      attempt += 1;
      if (attempt === 1) {
        return new FakeTransport({
          onSend: (t, frame) => {
            const req = JSON.parse(frame.trim());
            if (req.m === 'hello') {
              setTimeout(() => t.emitText(JSON.stringify({
                v: 2, id: req.id, ok: true, rev: REV, epoch: EPOCH1,
                snapshot: snap('session', 'Connected')
              }) + '\n'), 1);
            } else if (req.m === 'snapshot') {
              throw new Error('EPIPE: broken pipe');
            }
          }
        });
      }
      return new FakeTransport({
        onConnect: () => {
          throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
        }
      });
    }, {
      onStatus: (s, detail) => statuses.push([s, detail]),
      onServiceEnded: (abnormal, s) => ended.push({ abnormal, state: s && s.session.state })
    }, { requestTimeoutMs: 50, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    assert.equal(client.connected, true);
    await client.verifyConnection();
    assert.equal(client.connectionStatus, 'service_ended');
    assert.equal(ended.length, 1);
    assert.equal(ended[0].abnormal, true);
    assert.equal(ended[0].state, 'Connected');
    assert.ok(statuses.some(([s]) => s === 'service_ended'));
    await client.close();
  }

  // 18. verifyConnection() updates snapshot when peer is still alive.
  {
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend: (t, frame) => {
        const req = JSON.parse(frame.trim());
        if (req.m === 'hello') {
          setTimeout(() => t.emitText(JSON.stringify({
            v: 2, id: req.id, ok: true, rev: REV, epoch: EPOCH2,
            snapshot: snap('session', 'Connected')
          }) + '\n'), 1);
        } else if (req.m === 'snapshot') {
          setTimeout(() => t.emitText(JSON.stringify({
            v: 2, id: req.id, ok: true, epoch: EPOCH2,
            snapshot: snap('session', 'Stopping')
          }) + '\n'), 1);
        }
      }
    }), {}, { requestTimeoutMs: 50, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    const s = await client.verifyConnection();
    assert.equal(s && s.session.state, 'Stopping');
    assert.equal(client.connected, true);
    await client.close();
  }

  // 19. Concurrent verifyConnection() calls share a single in-flight snapshot probe.
  {
    let snapshotCount = 0;
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend: (t, frame) => {
        const req = JSON.parse(frame.trim());
        if (req.m === 'hello') {
          setTimeout(() => t.emitText(JSON.stringify({
            v: 2, id: req.id, ok: true, rev: REV, epoch: EPOCH1,
            snapshot: snap('session', 'Connected')
          }) + '\n'), 1);
        } else if (req.m === 'snapshot') {
          snapshotCount += 1;
          setTimeout(() => t.emitText(JSON.stringify({
            v: 2, id: req.id, ok: true, epoch: EPOCH1,
            snapshot: snap('session', 'Connected')
          }) + '\n'), 10);
        }
      }
    }), {}, { requestTimeoutMs: 50, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    const [s1, s2] = await Promise.all([client.verifyConnection(), client.verifyConnection()]);
    assert.equal(snapshotCount, 1);
    assert.equal(s1 && s1.session.state, 'Connected');
    assert.equal(s2 && s2.session.state, 'Connected');
    // After completion, a subsequent verifyConnection() issues a fresh probe.
    await client.verifyConnection();
    assert.equal(snapshotCount, 2);
    await client.close();
  }

  // 20. R08: snapshot reply adopts synchronously and same-op terminal/Stopping states cannot regress.
  {
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend: (t, frame) => {
        const req = JSON.parse(frame.trim());
        if (req.m === 'hello') {
          setTimeout(() => t.emitText(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, rev: REV, epoch: EPOCH1,
            snapshot: snap('session', 'Connected')
          })), 1);
        } else if (req.m === 'snapshot') {
          const reply = encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1,
            snapshot: snap('session', 'Connected')
          });
          const ev = encodeFrame({
            v: CONTROL_PROTOCOL, ev: 'state', epoch: EPOCH1, seq: 1,
            snapshot: snap('ending', 'Idle')
          });
          // Even when event arrives before snapshot reply in same batch, terminal state is preserved.
          setTimeout(() => t.emitText(ev + reply), 1);
        }
      }
    }), {}, { requestTimeoutMs: 50, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    const verified = await client.verifyConnection();
    assert.equal(verified && verified.phase, 'ending');
    assert.equal(verified && verified.session.state, 'Idle');
    assert.equal(client.snapshot && client.snapshot.phase, 'ending');
    await client.close();
  }

  // 20b. R08: same-op Stopping/Failed never regresses to Starting/Connected via subscribe/snapshot/event.
  {
    let step = 0;
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend: (t, frame) => {
        const req = JSON.parse(frame.trim());
        if (req.m === 'hello') {
          setTimeout(() => t.emitText(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, rev: REV, epoch: EPOCH1,
            snapshot: snap('session', 'Stopping')
          })), 1);
        } else if (req.m === 'snapshot') {
          step++;
          const state = step === 1 ? 'Connected' : 'Failed';
          setTimeout(() => t.emitText(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1,
            snapshot: snap('session', state)
          })), 1);
        } else if (req.m === 'subscribe') {
          setTimeout(() => t.emitText(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, epoch: EPOCH1,
            subscribed: req.subscribe, snapshot: snap('session', 'Starting')
          })), 1);
        }
      }
    }), {}, { requestTimeoutMs: 50, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    assert.equal(client.snapshot.session.state, 'Stopping');
    // Stopping must not regress to Connected or Starting.
    const s1 = await client.verifyConnection();
    assert.equal(s1 && s1.session.state, 'Stopping');
    await client.subscribe({ state: true, traffic: false });
    assert.equal(client.snapshot.session.state, 'Stopping');
    // Stopping can advance to Failed, and Failed must not regress to Connected via event.
    const s2 = await client.verifyConnection();
    assert.equal(s2 && s2.session.state, 'Failed');
    await client.close();
  }

  // 21. R06: initial attach timeout enters syncing with bounded retries; verifyConnection() recovers or converges to service_ended.
  {
    let attempt = 0;
    let mode = 'timeout';
    const transports = [];
    const client = new ControlSessionClient(() => {
      attempt++;
      const t = new FakeTransport({
        onConnect() {
          if (mode === 'gone') {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          }
        },
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'hello' && mode === 'alive') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, rev: REV, epoch: EPOCH1,
              snapshot: snap('session', 'Connected')
            })), 1);
          }
        }
      });
      transports.push(t);
      return t;
    }, {}, { requestTimeoutMs: 25, reconnectMinMs: 15, reconnectMaxMs: 40 });

    await assert.rejects(client.attach('/tmp/sock', REV), /hello timed out/);
    assert.equal(client.connectionStatus, 'syncing');
    const afterAttach = attempt;
    await sleep(220); // 3 bounded retries: 15+25 + 30+25 + 40+25 = 160 ms
    assert.equal(attempt, afterAttach + 3);
    assert.equal(client.connectionStatus, 'syncing');
    await sleep(70);
    assert.equal(attempt, afterAttach + 3);

    // Foreground verifyConnection() recovers when service responds again.
    mode = 'alive';
    const recovered = await client.verifyConnection();
    assert.equal(client.connectionStatus, 'connected');
    assert.equal(recovered && recovered.session.state, 'Connected');
    await client.close();

    // Second client: initial attach timeout -> exhausted syncing -> verifyConnection() converges to service_ended on ENOENT.
    let mode2 = 'timeout';
    const ended2 = [];
    const client2 = new ControlSessionClient(() => new FakeTransport({
      onConnect() {
        if (mode2 === 'gone') {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        }
      }
    }), { onServiceEnded: (abnormal) => ended2.push(abnormal) }, { requestTimeoutMs: 20, reconnectMinMs: 15, reconnectMaxMs: 30 });
    await assert.rejects(client2.attach('/tmp/sock', REV), /hello timed out/);
    assert.equal(client2.connectionStatus, 'syncing');
    mode2 = 'gone';
    await client2.verifyConnection();
    assert.equal(client2.connectionStatus, 'service_ended');
    assert.equal(ended2.length, 1);
    assert.equal(ended2[0], true);
    await client2.close();
  }

  // 22. R09: bounded stop-verification converges automatically on terminal hello, and verifyConnection() probes under stopIntent.
  {
    // 22a. Automatic convergence when stop-verify sees ending/Idle.
    let attempt = 0;
    const ended = [];
    const statuses = [];
    let stopIssued = false;
    let subscribesAfterStop = 0;
    const client = new ControlSessionClient(() => {
      const idx = attempt++;
      return new FakeTransport({
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'subscribe' && stopIssued) {
            subscribesAfterStop++;
          }
          if (req.m === 'hello') {
            const s = idx === 0 ? snap('session', 'Connected') :
              idx === 1 ? snap('session', 'Stopping') : snap('ending', 'Idle');
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, rev: REV, epoch: EPOCH1, snapshot: s
            })), 1);
          }
        }
      });
    }, {
      onStatus: (s) => { if (stopIssued) statuses.push(s); },
      onServiceEnded: (abnormal) => ended.push(abnormal)
    }, { requestTimeoutMs: 30, stopTimeoutMs: 35, reconnectMinMs: 15, reconnectMaxMs: 40 });

    await client.attach('/tmp/sock', REV);
    stopIssued = true;
    await assert.rejects(client.stop(), /stop timed out/);
    await sleep(90);
    assert.equal(client.connectionStatus, 'service_ended');
    assert.deepEqual(ended, [false]);
    assert.equal(statuses.includes('connected'), false);
    assert.equal(subscribesAfterStop, 0);
    await client.close();

    // 22b. Exhausted stop-verify probes remain syncing; foreground verifyConnection() probes once and converges.
    let mode = 'stopping';
    const ended2 = [];
    const statuses2 = [];
    let stopIssued2 = false;
    const client2 = new ControlSessionClient(() => new FakeTransport({
      onConnect() {
        if (mode === 'gone') {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        }
      },
      onSend(tr, data) {
        const req = JSON.parse(data.trim());
        if (req.m === 'hello') {
          const s = !stopIssued2 ? snap('session', 'Connected') : snap('session', 'Stopping');
          setTimeout(() => tr.emitText(encodeFrame({
            v: CONTROL_PROTOCOL, id: req.id, ok: true, rev: REV, epoch: EPOCH1, snapshot: s
          })), 1);
        }
      }
    }), {
      onStatus: (s) => { if (stopIssued2) statuses2.push(s); },
      onServiceEnded: (abnormal) => ended2.push(abnormal)
    }, { requestTimeoutMs: 25, stopTimeoutMs: 30, reconnectMinMs: 15, reconnectMaxMs: 30 });

    await client2.attach('/tmp/sock', REV);
    stopIssued2 = true;
    await assert.rejects(client2.stop(), /stop timed out/);
    await sleep(160); // exhaust 4 probes: 15 + 30 + 30 + 30 = 105 ms
    assert.equal(client2.connectionStatus, 'syncing');
    assert.equal(statuses2.includes('connected'), false);
    assert.equal(ended2.length, 0);

    // Foreground verifyConnection() under stopIntent probes once and converges when endpoint is gone.
    mode = 'gone';
    await client2.verifyConnection();
    assert.equal(client2.connectionStatus, 'service_ended');
    assert.deepEqual(ended2, [false]);
    await client2.close();
  }

  // A pending stop reply may be the last frame on an otherwise silent transport.
  for (const repeated of [false, true]) {
    const calls = [];
    const ended = [];
    const waiting = snap('waiting', 'Idle');
    const replies = [snap(), snap('session', 'Stopping'), waiting, { ...waiting, phase: 'ending' }];
    const client = new ControlSessionClient(() => new FakeTransport({
      onSend(tr, data) {
        const req = JSON.parse(data.trim());
        const ack = recoveryReply(req, calls.length < 2 ? EPOCH1 : EPOCH2, replies[calls.length]);
        calls.push(req.m);
        if (repeated && req.m === 'stop') {
          ack.ok = false;
          ack.error = 'already_stopping';
        }
        setTimeout(() => tr.emitText(encodeFrame(ack)), 1);
      }
    }), { onServiceEnded: abnormal => ended.push(abnormal) },
    { requestTimeoutMs: 100, reconnectMinMs: 1000, reconnectMaxMs: 1000 });
    await client.attach('/tmp/sock', REV);
    assert.equal((await client.stop()).ended, false);
    assert.equal(client.connectionStatus, 'syncing');
    // A waiting extension is idle but still owns the endpoint.
    assert.deepEqual(await client.verifyConnection(), waiting);
    assert.equal(client.connectionStatus, 'syncing');
    assert.deepEqual(ended, []);
    await client.verifyConnection();
    assert.equal(client.connectionStatus, 'service_ended');
    assert.deepEqual(calls, ['hello', 'stop', 'hello', 'hello']);
    assert.deepEqual(ended, [false]);
    await client.close();
  }

  // 23. R15: client.close() is irreversible; attach/connectWithRetry/stop/request reject with 'client closed'.
  {
    let factoryCalls = 0;
    const client = new ControlSessionClient(() => {
      factoryCalls++;
      return new FakeTransport({
        onSend(tr, data) {
          const req = JSON.parse(data.trim());
          if (req.m === 'hello') {
            setTimeout(() => tr.emitText(encodeFrame({
              v: CONTROL_PROTOCOL, id: req.id, ok: true, rev: REV, epoch: EPOCH1,
              snapshot: snap('waiting', 'Idle')
            })), 1);
          }
        }
      });
    }, {}, { requestTimeoutMs: 40, reconnectMinMs: 20, reconnectMaxMs: 60 });

    await client.attach('/tmp/sock', REV);
    assert.equal(factoryCalls, 1);
    await client.close();

    await assert.rejects(client.attach('/tmp/sock', REV), /client closed/);
    await assert.rejects(client.connectWithRetry('/tmp/sock', REV, 50), /client closed/);
    await assert.rejects(client.stop('/tmp/sock', REV), /client closed/);
    await assert.rejects(client.start(OP, REF), /client closed/);
    assert.equal(await client.verifyConnection(), undefined);
    assert.equal(factoryCalls, 1);
  }

  console.log('PASS: ControlSessionClient framing, events, recovery, stop priority and limits');
}

main().catch(require('../mutation_failure.cjs'));
