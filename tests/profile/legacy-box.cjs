// PPS1 writer from the pre-ADR 0011 store, used only to generate synthetic upgrade fixtures.
const { SecretBox } = require(process.argv[2]);
module.exports = class LegacyBox extends SecretBox {
  async seal(kind, id, rev, plaintext) {
    const kek = await this.keys.ensureKey();
    const aad = Buffer.from(`proxypane-secret/v1/${kind}/${id}/${rev}`);
    const key = this.aead.random(32);
    try {
      const nonce = this.aead.random(12);
      const sealed = await this.aead.seal(key, nonce, aad, plaintext);
      const header = Buffer.from(JSON.stringify({
        v: 2, kind, id, rev, kek,
        nonce: Buffer.from(nonce).toString('base64'),
        key: Buffer.from(await this.keys.wrap(key, aad)).toString('base64')
      }));
      const prefix = Buffer.alloc(8);
      prefix.write('PPS1');
      prefix.writeUInt32BE(header.length, 4);
      return new Uint8Array(Buffer.concat([prefix, header, sealed]));
    } finally {
      key.fill(0);
    }
  }
};
