// Exercise the actual adapter with controlled short writes. No device or user files.
const assert = require('node:assert/strict');
const path = require('node:path');
const { fake } = require('../session/resolve.cjs');

let fault, calls, bytes, closes, pending, official, synced;
const warnings = [];
fake('@kit.PerformanceAnalysisKit', { hilog: { warn: (...args) => warnings.push(args) } });
const { hilog } = require('@kit.PerformanceAnalysisKit');
fake('@kit.CoreFileKit', { fileIo: {
  OpenMode: { CREATE: 1, TRUNC: 2, WRITE_ONLY: 4 },
  openSync(name) {
    assert.equal(name, 'temp');
    pending = true;
    return { fd: 7 };
  },
  writeSync(fd, chunk) {
    assert.equal(fd, 7);
    assert.ok(chunk.byteLength <= 65536);
    if (++calls > 12) throw new Error('stalled writer');
    if (fault === 'zero') return 0;
    if (fault === 'oversize') return chunk.byteLength + 1;
    if (fault.startsWith('write')) throw new Error('write');
    const written = Math.min(chunk.byteLength, 17003);
    bytes.push(Buffer.from(chunk, 0, written));
    return written;
  },
  fsyncSync() {
    if (fault === 'sync') throw new Error(fault);
    synced = true;
  },
  closeSync() {
    closes++;
    if (fault.includes('close')) throw new Error('close');
  },
  renameSync(from, to) {
    assert.deepEqual([from, to, synced, closes], ['temp', 'destination', true, 1]);
    if (fault === 'rename') throw new Error(fault);
    official = Buffer.concat(bytes);
    pending = false;
  },
  accessSync(name) { return name === 'temp' && pending; },
  unlinkSync(name) {
    assert.equal(name, 'temp');
    if (fault.includes('unlink')) throw new Error('private path');
    pending = false;
  }
} });
const { writeAtomicBytesSync } = require(path.join(path.dirname(process.argv[2]), 'harmony/HarmonyFileIo.js'));
const data = Uint8Array.from({ length: 131073 }, (_, i) => i % 251);
const now = Date.now;
let clock = 10000;
Date.now = () => clock;
for (fault of ['zero', 'oversize', 'write', 'sync', 'close', 'rename', 'write+close', 'write+unlink', 'write+close+unlink', '']) {
  clock += 5000;
  warnings.length = 0;
  calls = closes = 0;
  bytes = [];
  synced = pending = false;
  official = 'old';
  const write = () => writeAtomicBytesSync('destination', 'temp', data);
  if (fault) {
    const expected = fault === 'zero' || fault === 'oversize' ? 'invalid_write_count' : fault.split('+')[0];
    assert.throws(write, { message: expected });
    assert.equal(official, 'old');
  } else {
    write();
    assert.deepEqual(official, Buffer.from(data));
  }
  assert.equal(closes, 1);
  assert.equal(pending, fault.includes('unlink'));
  assert.equal(warnings.length, fault.split('+').length - 1);
  if (fault === 'write+close+unlink') {
    // Independent cleanup events each log once, then suppress their own repeats.
    assert.notEqual(warnings[0][3], warnings[1][3]);
    assert.throws(write, { message: 'write' });
    assert.equal(warnings.length, 2);
  }
  for (const warning of warnings) assert.deepEqual(warning.slice(0, 2), [0xD403, 'PPProfile']);
  assert.ok(!JSON.stringify(warnings).includes('private path'));
}
// A fault in level checking or logging must never hide the write error or skip unlink.
clock += 5000;
try {
  for (const failure of ['off', 'level', 'sink', 'ok']) {
    let writes = 0, checked;
    hilog.isLoggable = (...args) => {
      checked = args;
      if (failure === 'level') throw new Error('level failed');
      return failure !== 'off';
    };
    hilog.warn = () => {
      writes++;
      if (failure === 'sink') throw new Error('sink failed');
    };
    fault = 'write+close';
    calls = closes = 0;
    assert.throws(() => writeAtomicBytesSync('destination', 'temp', data), { message: 'write' });
    assert.equal(closes, 1);
    assert.equal(pending, false);
    assert.deepEqual(checked, [0xD403, 'PPProfile', 5]);
    assert.equal(writes, failure === 'ok' || failure === 'sink' ? 1 : 0);
    clock += 5000;
  }
} finally {
  Date.now = now;
}
console.log('PASS: Harmony file adapter short writes, sync, close, rename and cleanup');
