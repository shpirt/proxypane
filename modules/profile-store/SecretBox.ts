import { Aead, KeyWrapper, StoreError, TextCodec } from './Ports';

// Legacy envelope encryption for one secret (ADR 0009 decision 3): a fresh 256-bit data key seals the
// body with AES-256-GCM, and the keystore key wraps the data key. Both use the same additional
// authenticated data, which binds format, kind, profile and revision, so files cannot be swapped.
//
// Layout: "PPS1" | u32 header length (big endian) | header JSON | sealed body.
// Header: {"v":2,"kind":..,"id":..,"rev":..,"kek":key id,"nonce":base64,"key":base64 wrapped data key}.
// The key id lets a secret sealed under a lost key fail as key_unavailable without asking the keystore,
// whose failure codes do not distinguish a wrong key from a transient error.

export type SecretKind = 'body' | 'url';

const PLAIN_MAGIC = 0x50505031; // PPP1
const MAGIC = [0x50, 0x50, 0x53, 0x31];
const MAX_HEADER = 1024;

class Header {
  v: number = 2;
  kind: string = '';
  id: string = '';
  rev: number = 0;
  kek: string = '';
  nonce: string = '';
  key: string = '';
}

export function secretAad(kind: SecretKind, id: string, revision: number): string {
  return `proxypane-secret/v1/${kind}/${id}/${revision}`;
}

// ADR 0011. PPP1 | checksum (big endian) | UTF-8 slot and byte count | raw UTF-8.
// FNV-1a detects accidental corruption only. It does not authenticate the file.
function checksum(data: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (let i = 8; i < data.length; i++) {
    hash = Math.imul(hash ^ data[i], 0x01000193);
  }
  return hash >>> 0;
}

export class SecretBox {
  private readonly keys: KeyWrapper;
  private readonly aead: Aead;
  private readonly text: TextCodec;

  constructor(keys: KeyWrapper, aead: Aead, text: TextCodec) {
    this.keys = keys;
    this.aead = aead;
    this.text = text;
  }

  plain(kind: SecretKind, id: string, revision: number, value: Uint8Array): Uint8Array {
    const slot = this.text.encode(`${kind}/${id}/${revision}/${value.length}\n`);
    const out = new Uint8Array(8 + slot.length + value.length);
    new DataView(out.buffer).setUint32(0, PLAIN_MAGIC);
    out.set(slot, 8);
    out.set(value, 8 + slot.length);
    new DataView(out.buffer).setUint32(4, checksum(out));
    return out;
  }

  // The expected kind, profile and revision come from the caller, never from the file.
  async open(kind: SecretKind, id: string, revision: number, data: Uint8Array): Promise<Uint8Array> {
    if (data.length >= 8 && new DataView(data.buffer, data.byteOffset).getUint32(0) === PLAIN_MAGIC) {
      const end = data.indexOf(10, 8);
      const length = data.length - end - 1;
      const slot = this.text.encode(`${kind}/${id}/${revision}/${length}\n`);
      if (length === 0 || end !== 7 + slot.length ||
        slot.some((value: number, index: number) => data[8 + index] !== value) ||
        new DataView(data.buffer, data.byteOffset).getUint32(4) !== checksum(data)) {
        throw new StoreError('integrity', 'invalid plaintext profile file');
      }
      return data.subarray(end + 1);
    }
    if (data.length < 8 || MAGIC.some((value: number, index: number) => data[index] !== value)) {
      throw new StoreError('integrity', 'secret file has no valid signature');
    }
    const headerLength = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(4);
    if (headerLength === 0 || headerLength > MAX_HEADER || 8 + headerLength > data.length) {
      throw new StoreError('integrity', 'secret header length is out of range');
    }
    let header: Header;
    try {
      header = parseHeader(this.text.decode(data.subarray(8, 8 + headerLength)));
    } catch (error) {
      throw new StoreError('integrity', 'invalid legacy profile header');
    }
    if (header.kind !== kind || header.id !== id || header.rev !== revision) {
      throw new StoreError('integrity', 'secret file belongs to another slot');
    }
    const current = await this.keys.currentKeyId();
    if (current === '' || current !== header.kek) {
      throw new StoreError('key_unavailable', 'secret was sealed under a key that is no longer available');
    }
    const aad = this.text.encode(secretAad(kind, id, revision));
    const dataKey = await this.keys.unwrap(fromBase64(header.key), aad);
    try {
      return await this.aead.open(dataKey, fromBase64(header.nonce), aad, data.subarray(8 + headerLength));
    } finally {
      dataKey.fill(0);
    }
  }
}

function parseHeader(text: string): Header {
  let value: object;
  try {
    value = JSON.parse(text) as object;
  } catch (error) {
    throw new StoreError('integrity', 'secret header is not JSON');
  }
  const header = value as Header;
  if (header === null || typeof header !== 'object' || header.v !== 2 || typeof header.kek !== 'string' || typeof header.kind !== 'string' ||
    typeof header.id !== 'string' || typeof header.rev !== 'number' || typeof header.nonce !== 'string' ||
    typeof header.key !== 'string') {
    throw new StoreError('integrity', 'secret header has an unknown format');
  }
  return header;
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function fromBase64(text: string): Uint8Array {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    throw new StoreError('integrity', 'invalid base64 field');
  }
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const out = new Uint8Array(text.length / 4 * 3 - padding);
  let index = 0;
  for (let i = 0; i < text.length; i += 4) {
    let n = 0;
    for (let j = 0; j < 4; j++) {
      const position = text[i + j] === '=' ? 0 : ALPHABET.indexOf(text[i + j]);
      n = (n << 6) | position;
    }
    for (let shift = 16; shift >= 0 && index < out.length; shift -= 8) {
      out[index++] = (n >> shift) & 255;
    }
  }
  return out;
}
