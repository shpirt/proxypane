// Exercise the actual adapter with controlled short writes. No device or user files.
const assert = require('node:assert/strict');
const path = require('node:path');
const { fake } = require('../session/resolve.cjs');

let fault, calls, bytes, closes, pending, official, synced;
const warnings = [];
fake('@kit.PerformanceAnalysisKit', { hilog: { warn: (...args) => warnings.push(args) } });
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
for (fault of ['zero', 'oversize', 'write', 'sync', 'close', 'rename', 'write+close', 'write+unlink', 'write+close+unlink', '']) {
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
  assert.ok(!JSON.stringify(warnings).includes('private path'));
}
console.log('PASS: Harmony file adapter short writes, sync, close, rename and cleanup');
