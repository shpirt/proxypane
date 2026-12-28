const assert = require('node:assert/strict');
const { fake, load } = require('./resolve.cjs');

let open;
fake('@kit.BasicServicesKit', { pasteboard: {
  getSystemPasteboard: () => open(),
  MIMETYPE_TEXT_PLAIN: 'text/plain',
  ShareOption: { LOCALDEVICE: 1 },
  createData: (mime, value) => ({
    mime, value, getProperty: () => ({ shareOption: 2, tag: 'original' }),
    setProperty(property) { this.property = property; }
  })
} });
const { SubscriptionPaste, copySubscriptionUrl } = load('SubscriptionPaste');

async function run() {
  const link = 'https://example.invalid/path?q=%2F%2B&inline=true#part';
  const writes = [];
  open = () => ({ setData: async data => { writes.push(data); } });
  assert.equal(await copySubscriptionUrl(''), '');
  assert.equal(writes.length, 0);
  assert.equal(await copySubscriptionUrl(link), '已复制');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].mime, 'text/plain');
  assert.equal(writes[0].value, link);
  assert.deepEqual(writes[0].property, { shareOption: 1, tag: 'original' });
  open = () => ({ setData: async () => { throw new Error(link); } });
  assert.equal(await copySubscriptionUrl(link), '复制订阅链接失败');

  const paste = new SubscriptionPaste();
  const urls = [], errors = [];
  let current = true;
  const click = (allowed = true) => paste.read(allowed, () => current, s => urls.push(s), s => errors.push(s));
  const data = text => ({ getPrimaryText: () => text });
  const fail = () => { throw new Error('private platform detail'); };
  const failed = '未能读取剪贴板，请长按输入框手动粘贴';
  for (const getBoard of [fail, () => ({ getData: fail }), () => ({ getData: async () => fail() }),
    () => ({ getData: async () => ({ getPrimaryText: fail }) })]) {
    open = getBoard;
    await click();
    assert.deepEqual(errors.splice(0), [failed]);
  }
  open = () => ({ getData: async () => data('  ') });
  await click();
  assert.deepEqual(errors.splice(0), ['剪贴板中没有文本内容']);
  for (const action of ['deny', 'invalidate', 'replace', 'retry']) {
    for (const reject of [false, true]) {
      let finish;
      current = true;
      open = () => ({ getData: () => new Promise((resolve, refuse) => {
        finish = () => reject ? refuse(new Error('late')) : resolve(data('late'));
      }) });
      const prior = click();
      assert.equal(typeof finish, 'function'); // read starts during the authorized click
      if (action === 'deny') {
        let reads = 0;
        open = () => { reads++; return { getData: fail }; };
        await click(false);
        assert.equal(reads, 0);
      }
      if (action === 'invalidate') paste.invalidate();
      if (action === 'replace') current = false;
      if (action === 'retry') {
        open = () => ({ getData: async () => data(' new ') });
        await click();
      }
      finish();
      await prior;
      assert.deepEqual(urls.splice(0), action === 'retry' ? ['new'] : []);
      assert.deepEqual(errors.splice(0), action === 'retry' ? [''] : action === 'deny' ? [failed] : []);
    }
  }
  // The child may still show the previous generation when its parent reopens the same editor.
  for (const reject of [false, true]) {
    let ownerGeneration = 1;
    const childGeneration = ownerGeneration;
    open = () => ({ getData: async () => reject ? fail() : data('late') });
    const pending = paste.read(true, () => childGeneration === ownerGeneration,
      s => urls.push(s), s => errors.push(s));
    ownerGeneration++;
    await pending;
    assert.deepEqual(urls, []);
    assert.deepEqual(errors, []);
  }
  console.log('PASS local subscription copy, paste authorization, platform failures and stale callbacks');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
