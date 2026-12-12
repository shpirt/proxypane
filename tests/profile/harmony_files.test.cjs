// Exercise the actual adapter with controlled short writes. No device or user files.
const assert = require('node:assert/strict');
const path = require('node:path');
const { fake } = require('../session/resolve.cjs');

let fault, calls, bytes, closes, pending, official, synced;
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
    if (fault === 'write') throw new Error(fault);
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
    if (fault === 'close') throw new Error(fault);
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
    pending = false;
  }
} });
const { writeAtomicBytesSync } = require(path.join(path.dirname(process.argv[2]), 'harmony/HarmonyFileIo.js'));
const data = Uint8Array.from({ length: 131073 }, (_, i) => i % 251);
for (fault of ['zero', 'oversize', 'write', 'sync', 'close', 'rename', '']) {
  calls = closes = 0;
  bytes = [];
  synced = pending = false;
  official = 'old';
  const write = () => writeAtomicBytesSync('destination', 'temp', data);
  if (fault) {
    const expected = fault === 'zero' || fault === 'oversize' ? 'invalid_write_count' : fault;
    assert.throws(write, { message: expected });
    assert.equal(official, 'old');
  } else {
    write();
    assert.deepEqual(official, Buffer.from(data));
  }
  assert.equal(closes, 1);
  assert.equal(pending, false);
}
console.log('PASS: Harmony file adapter short writes, sync, close, rename and cleanup');
