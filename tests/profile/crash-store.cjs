// POSIX host-only process-death fixture. Real files/rename, not a power-loss or HUKS test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

class DiskFiles {
  constructor(root) { this.root = root; this.crashAt = null; }
  async read(name, limit) {
    const file = path.join(this.root, name);
    try {
      assert.ok(fs.statSync(file).size <= limit);
      return fs.readFileSync(file);
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  async writeAtomic(name, data) {
    const file = path.join(this.root, name), tmp = file + '.tmp';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    if (name === 'index.json' && this.crashAt === 'before') this.killWriter();
    fs.renameSync(tmp, file);
    if (name === 'index.json' && this.crashAt === 'after') this.killWriter();
  }
  killWriter() {
    // Signal at the actual boundary. No timer, no rejected Promise, no store catch/finally.
    fs.writeSync(1, `index-rename:${this.crashAt}\n`);
    process.kill(process.pid, 'SIGKILL');
  }
  async remove(name) { fs.rmSync(path.join(this.root, name), { force: true }); }
  async removeTree(name) { fs.rmSync(path.join(this.root, name), { recursive: true, force: true }); }
  async list(name) {
    try { return fs.readdirSync(path.join(this.root, name)).sort(); }
    catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  }
}

async function writer(setup, root, cut, profile, accept) {
  const { store, files } = setup(new DiskFiles(root));
  const meta = await store.create(profile('v1'), accept);
  await store.select(meta.id);
  await store.update(meta.id, 'v2', accept);
  files.crashAt = cut;
  await store.update(meta.id, 'v3', accept);
  throw new Error('writer did not reach crash point');
}

async function verify(setup) {
  for (const cut of ['before', 'after']) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-profile-death-'));
    try {
      const result = spawnSync(process.execPath, [process.argv[1], process.argv[2], '--crash-writer', root, cut],
        { timeout: 5000, encoding: 'utf8' });
      if (result.error) throw result.error;
      assert.equal(result.signal, 'SIGKILL', result.stderr);
      assert.equal(result.stdout.trim(), `index-rename:${cut}`);

      // No store or reader in this process has ever seen the writer's in-memory state.
      const { files, store, reader } = setup(new DiskFiles(root));
      const rows = await store.list();
      assert.equal(rows.length, 1);
      const { id, current, previous } = rows[0];
      const rev = cut === 'before' ? 2 : 3;
      assert.equal(await store.selected(), id);
      assert.deepEqual([current.rev, previous.rev], [rev, rev - 1]);
      const dir = `profiles/${id}`;
      assert.deepEqual(await files.list(dir), ['r1.body', 'r2.body', 'r3.body'], 'test must capture an actual orphan');
      assert.equal(await store.sweep(['sing-box']), 1);
      assert.deepEqual(await files.list(dir), [`r${rev - 1}.body`, `r${rev}.body`]);
      assert.equal(await store.sweep(['sing-box']), 0);
      for (const n of [rev, rev - 1]) assert.equal(await reader.readBody(`${id}:r${n}`), `v${n}`);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
}

module.exports = { writer, verify };
