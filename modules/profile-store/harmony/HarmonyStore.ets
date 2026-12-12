// HarmonyOS ports for the profile store (ADR 0009): HUKS key-encryption key, cryptoFramework
// AES-256-GCM for bodies, fileIo with write-sync-rename. Host tests cover the store logic; these
// adapters are verified on a device (M2-003).
import { common, contextConstant } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { huks } from '@kit.UniversalKeystoreKit';
import { ChunkedReadError } from '../ChunkedRead';
import { Aead, KeyWrapper, StoreError, StoreFiles, TextCodec } from '../Ports';
import { readAllBytesAsync, writeAtomicBytesSync } from './HarmonyFileIo';
import { SecretBox } from '../SecretBox';
import { coreDirectory, parseProfileRef, ProfileReader, ProfileStore } from '../ProfileStore';

const KEK_ALIAS = 'proxypane-kek-v1';
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const HUKS_ITEM_NOT_EXIST = 12000011;
const CRYPTO_GCM_FAILED = 17630001;

function concat(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(first.length + second.length);
  out.set(first, 0);
  out.set(second, first.length);
  return out;
}

function keyParams(purpose: number): huks.HuksParam[] {
  return [
    { tag: huks.HuksTag.HUKS_TAG_ALGORITHM, value: huks.HuksKeyAlg.HUKS_ALG_AES },
    { tag: huks.HuksTag.HUKS_TAG_KEY_SIZE, value: huks.HuksKeySize.HUKS_AES_KEY_SIZE_256 },
    { tag: huks.HuksTag.HUKS_TAG_PURPOSE, value: purpose },
    { tag: huks.HuksTag.HUKS_TAG_PADDING, value: huks.HuksKeyPadding.HUKS_PADDING_NONE },
    { tag: huks.HuksTag.HUKS_TAG_BLOCK_MODE, value: huks.HuksCipherMode.HUKS_MODE_GCM },
    { tag: huks.HuksTag.HUKS_TAG_AUTH_STORAGE_LEVEL, value: huks.HuksAuthStorageLevel.HUKS_AUTH_STORAGE_LEVEL_CE }
  ];
}

function levelOnly(): huks.HuksOptions {
  return {
    properties: [{ tag: huks.HuksTag.HUKS_TAG_AUTH_STORAGE_LEVEL,
      value: huks.HuksAuthStorageLevel.HUKS_AUTH_STORAGE_LEVEL_CE }]
  };
}

// Non-exportable AES-256-GCM key in HUKS, available after the first unlock, without user
// authentication (the Extension has no UI). Only the UI process creates it.
export class HuksKeyWrapper implements KeyWrapper {
  private readonly aead: Aead;
  private readonly idPath: string;

  // idPath: a non-secret file in the store root holding the current key's random id.
  constructor(aead: Aead, idPath: string) {
    this.aead = aead;
    this.idPath = idPath;
  }

  async currentKeyId(): Promise<string> {
    return await this.hasKey() ? this.readId() : '';
  }

  // Check-then-create: generateKeyItem itself would replace an existing alias, so a key is created
  // only when hasKeyItem reports none. Only the UI process (single writer) calls this.
  async ensureKey(): Promise<string> {
    if (await this.hasKey()) {
      const id = this.readId();
      // A key without an id was created just before a crash, or survived a data clear that removed
      // every secret: nothing usable is sealed under it, so it gets a fresh id.
      return id !== '' ? id : this.writeNewId();
    }
    try {
      await huks.generateKeyItem(KEK_ALIAS, {
        properties: keyParams(huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_ENCRYPT | huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT)
      });
    } catch (error) {
      throw new StoreError('keystore_error', `keystore key setup failed (${(error as BusinessError).code})`);
    }
    return this.writeNewId();
  }

  private async hasKey(): Promise<boolean> {
    try {
      return await huks.hasKeyItem(KEK_ALIAS, levelOnly());
    } catch (error) {
      throw new StoreError('keystore_error', `keystore query failed (${(error as BusinessError).code})`);
    }
  }

  private readId(): string {
    if (!fileIo.accessSync(this.idPath)) {
      return '';
    }
    const id = fileIo.readTextSync(this.idPath).trim();
    return /^[0-9a-f]{32}$/.test(id) ? id : '';
  }

  private writeNewId(): string {
    let id = '';
    this.aead.random(16).forEach((value: number) => {
      id += (value < 16 ? '0' : '') + value.toString(16);
    });
    const directory = this.idPath.substring(0, this.idPath.lastIndexOf('/'));
    if (!fileIo.accessSync(directory)) {
      fileIo.mkdirSync(directory, true);
    }
    const temporary = `${this.idPath}.tmp`;
    writeAtomicBytesSync(this.idPath, temporary, new util.TextEncoder().encodeInto(id));
    return id;
  }

  async wrap(dataKey: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
    const nonce = this.aead.random(NONCE_LENGTH);
    const params = keyParams(huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_ENCRYPT);
    params.push({ tag: huks.HuksTag.HUKS_TAG_NONCE, value: nonce });
    params.push({ tag: huks.HuksTag.HUKS_TAG_ASSOCIATED_DATA, value: aad });
    const sealed = await this.run(params, dataKey, 'wrap');
    return concat(nonce, sealed);
  }

  async unwrap(wrapped: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
    if (wrapped.length <= NONCE_LENGTH + TAG_LENGTH) {
      throw new StoreError('integrity', 'wrapped key is too short');
    }
    const body = wrapped.subarray(NONCE_LENGTH);
    const params = keyParams(huks.HuksKeyPurpose.HUKS_KEY_PURPOSE_DECRYPT);
    params.push({ tag: huks.HuksTag.HUKS_TAG_NONCE, value: wrapped.slice(0, NONCE_LENGTH) });
    params.push({ tag: huks.HuksTag.HUKS_TAG_ASSOCIATED_DATA, value: aad });
    params.push({ tag: huks.HuksTag.HUKS_TAG_AE_TAG, value: body.slice(body.length - TAG_LENGTH) });
    return this.run(params, body.slice(0, body.length - TAG_LENGTH), 'unwrap');
  }

  private async run(params: huks.HuksParam[], data: Uint8Array, operation: string): Promise<Uint8Array> {
    const options: huks.HuksOptions = { properties: params, inData: data };
    let handle = -1;
    try {
      handle = (await huks.initSession(KEK_ALIAS, options)).handle;
      const result = await huks.finishSession(handle, options);
      handle = -1;
      if (result.outData === undefined) {
        throw new StoreError('keystore_error', `keystore ${operation} returned no data`);
      }
      return result.outData;
    } catch (error) {
      if (handle !== -1) {
        try {
          await huks.abortSession(handle, options);
        } catch (_cleanupError) {
          hilog.warn(0x0000, 'ProxyPane', 'Failed to abort keystore session');
        }
      }
      if (error instanceof StoreError) {
        throw error;
      }
      const code = (error as BusinessError).code;
      // A missing handle during finish does not establish that the key was lost.
      let missing = handle === -1 && code === HUKS_ITEM_NOT_EXIST;
      if (!missing) {
        try {
          missing = !(await this.hasKey());
        } catch (_queryError) {
          hilog.warn(0x0000, 'ProxyPane', 'Could not verify key availability after keystore failure');
        }
      }
      if (missing) {
        throw new StoreError('key_unavailable', `keystore key is unavailable for ${operation} (${code})`);
      }
      // HUKS documents no distinct code for a GCM tag mismatch, so any other failure may be transient
      // (busy keystore, locked CE level). Body tampering is still definite: see FrameworkAead.open.
      throw new StoreError('keystore_error', `keystore ${operation} failed (${code})`);
    }
  }
}

export class FrameworkAead implements Aead {
  random(length: number): Uint8Array {
    try {
      const data = cryptoFramework.createRandom().generateRandomSync(length).data;
      if (data.length === length) return data;
      data.fill(0);
    } catch (_error) {
      throw new StoreError('keystore_error', 'random generator failed');
    }
    throw new StoreError('keystore_error', 'invalid random output length');
  }

  async seal(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array> {
    try {
      const cipher = cryptoFramework.createCipher('AES256|GCM');
      await cipher.init(cryptoFramework.CryptoMode.ENCRYPT_MODE, await this.symKey(key),
        this.spec(nonce, aad, new Uint8Array(TAG_LENGTH)));
      const body = await cipher.update({ data: plaintext });
      const tag = await cipher.doFinal(null);
      return concat(body.data, tag.data);
    } catch (error) {
      throw new StoreError('keystore_error', `body encryption failed (${(error as BusinessError).code})`);
    }
  }

  async open(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Promise<Uint8Array> {
    if (sealed.length < TAG_LENGTH) {
      throw new StoreError('integrity', 'sealed data is too short');
    }
    let unverified: Uint8Array | undefined = undefined;
    try {
      const cipher = cryptoFramework.createCipher('AES256|GCM');
      await cipher.init(cryptoFramework.CryptoMode.DECRYPT_MODE, await this.symKey(key),
        this.spec(nonce, aad, sealed.slice(sealed.length - TAG_LENGTH)));
      const body = await cipher.update({ data: sealed.subarray(0, sealed.length - TAG_LENGTH) });
      unverified = body.data;
      await cipher.doFinal(null);
      return unverified;
    } catch (error) {
      const code = (error as BusinessError).code;
      // init and update can report the same generic error before GCM verifies the tag.
      const tagFailed = unverified !== undefined && code === CRYPTO_GCM_FAILED;
      unverified?.fill(0);
      throw new StoreError(tagFailed ? 'integrity' : 'keystore_error', `body decryption failed (${code})`);
    }
  }

  private async symKey(key: Uint8Array): Promise<cryptoFramework.SymKey> {
    return cryptoFramework.createSymKeyGenerator('AES256').convertKey({ data: key });
  }

  private spec(nonce: Uint8Array, aad: Uint8Array, tag: Uint8Array): cryptoFramework.GcmParamsSpec {
    return { iv: { data: nonce }, aad: { data: aad }, authTag: { data: tag }, algName: 'GcmParamsSpec' };
  }
}

export class Utf8 implements TextCodec {
  private readonly encoder: util.TextEncoder = new util.TextEncoder();
  private readonly decoder: util.TextDecoder = util.TextDecoder.create('utf-8', { fatal: true });

  encode(text: string): Uint8Array {
    return this.encoder.encodeInto(text);
  }

  decode(data: Uint8Array): string {
    return this.decoder.decodeToString(data);
  }
}

// Files below one root in the application sandbox. Rejects absolute paths and '..' segments as a
// second line of defence; the store only composes paths from validated ids.
export class SandboxFiles implements StoreFiles {
  private readonly root: string;
  private serial: number = 0;

  constructor(root: string) {
    this.root = root;
  }

  async read(path: string, maxBytes: number): Promise<Uint8Array | undefined> {
    const full = this.resolve(path);
    if (!fileIo.accessSync(full)) {
      return undefined;
    }
    const file = fileIo.openSync(full, fileIo.OpenMode.READ_ONLY);
    try {
      const size = fileIo.statSync(file.fd).size;
      if (size > maxBytes) {
        throw new StoreError('too_large', 'stored file exceeds its size limit');
      }
      return await readAllBytesAsync(file.fd, maxBytes, size);
    } catch (error) {
      if (error instanceof ChunkedReadError) {
        if (error.code === 'too_large') {
          throw new StoreError('too_large', 'stored file exceeds its size limit');
        }
        throw new StoreError('integrity', 'stored file read was truncated');
      }
      throw error as Error;
    } finally {
      fileIo.closeSync(file);
    }
  }

  async writeAtomic(path: string, data: Uint8Array): Promise<void> {
    const full = this.resolve(path);
    const directory = full.substring(0, full.lastIndexOf('/'));
    if (!fileIo.accessSync(directory)) {
      fileIo.mkdirSync(directory, true);
    }
    const temporary = `${full}.tmp-${++this.serial}`;
    writeAtomicBytesSync(full, temporary, data);
  }

  async remove(path: string): Promise<void> {
    const full = this.resolve(path);
    if (fileIo.accessSync(full)) {
      fileIo.unlinkSync(full);
    }
  }

  async removeTree(path: string): Promise<void> {
    const full = this.resolve(path);
    if (fileIo.accessSync(full)) {
      fileIo.rmdirSync(full);
    }
  }

  async list(directory: string): Promise<string[]> {
    const full = this.resolve(directory);
    return fileIo.accessSync(full) ? fileIo.listFileSync(full) : [];
  }

  private resolve(path: string): string {
    if (path.length === 0 || path.startsWith('/') || path.split('/').some((part: string) => part === '..' ||
      part === '.' || part.length === 0)) {
      throw new StoreError('invalid_argument', 'store path is not a plain relative path');
    }
    return `${this.root}/${path}`;
  }
}

function storeRoot(context: common.Context): string {
  if (context.area !== contextConstant.AreaMode.EL2) {
    throw new StoreError('invalid_argument', 'profile store requires the EL2 file area');
  }
  return `${context.filesDir}/profile-store`;
}

// Recreated UI entries must serialize index changes with any work left by their predecessor.
// The writer holds only sandbox paths and storage ports, never the entry or its context.
const writers = new Map<string, ProfileStore>();

export function openProfileStore(context: common.Context): ProfileStore {
  const root = storeRoot(context);
  let writer = writers.get(root);
  if (writer === undefined) {
    writer = openProfileStoreAt(root);
    writers.set(root, writer);
  }
  return writer;
}

// VPN Extension: reads one revision; never creates keys or writes.
export function openProfileReader(context: common.Context): ProfileReader {
  return openProfileReaderAt(storeRoot(context));
}

// VPN Extension: the referenced profile's core working directory (ADR 0009, item 6), created when
// missing. Only ids validated by the store compose the path; the directory is deleted with the profile.
export function coreWorkDirectory(context: common.Context, coreId: string, profileRef: string): string {
  const path = `${storeRoot(context)}/${coreDirectory(coreId, parseProfileRef(profileRef).id)}`;
  if (!fileIo.accessSync(path)) {
    fileIo.mkdirSync(path, true);
  }
  return path;
}

// For callers that hold only the files directory (test probes); the root must lie in EL2.
export function openProfileStoreAt(root: string): ProfileStore {
  const aead = new FrameworkAead();
  const text = new Utf8();
  return new ProfileStore(new SandboxFiles(root), new SecretBox(new HuksKeyWrapper(aead, `${root}/key-id`), aead, text),
    text, (): number => Date.now(), (length: number): Uint8Array => aead.random(length));
}

export function openProfileReaderAt(root: string): ProfileReader {
  const aead = new FrameworkAead();
  const text = new Utf8();
  return new ProfileReader(new SandboxFiles(root), new SecretBox(new HuksKeyWrapper(aead, `${root}/key-id`), aead, text), text);
}

// Test probes only: whether the key-encryption key exists.
export async function hasKeyForTest(): Promise<boolean> {
  return huks.hasKeyItem(KEK_ALIAS, levelOnly());
}

// Test probes only: removes the key-encryption key to exercise the key-unavailable path.
export async function deleteKeyForTest(): Promise<void> {
  await huks.deleteKeyItem(KEK_ALIAS, levelOnly());
}
