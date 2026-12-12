// Platform ports for the profile store (ADR 0009). HarmonyOS implementations live with the app;
// host tests use Node crypto and an in-memory file system with fault injection.

// Files below the store root. Paths are store-relative, '/'-separated and already validated.
export interface StoreFiles {
  // undefined when the file does not exist.
  // Throws StoreError 'too_large' before reading a file larger than maxBytes.
  read(path: string, maxBytes: number): Promise<Uint8Array | undefined>;
  // Write a temporary sibling, sync it, then rename over `path`: readers see the old or the new file.
  writeAtomic(path: string, data: Uint8Array): Promise<void>;
  // Missing paths are not an error.
  remove(path: string): Promise<void>;
  removeTree(path: string): Promise<void>;
  // Names of direct children, including leftover temporary files; empty when the directory does not exist.
  list(directory: string): Promise<string[]>;
}

// Key-encryption key held by the platform keystore (HUKS): AES-256-GCM, not exportable.
export interface KeyWrapper {
  // Creates the key only when it does not exist (never replacing one) and returns its id. A new key
  // gets a new random id, so secrets sealed under an earlier key are recognised as unreadable.
  ensureKey(): Promise<string>;
  // Id of the current key, or '' when there is none.
  currentKeyId(): Promise<string>;
  wrap(dataKey: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
  // Throws StoreError 'key_unavailable' when the key is missing, 'keystore_error' otherwise.
  unwrap(wrapped: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
}

// Software AES-256-GCM for bodies; the result of seal is ciphertext followed by the 16-byte tag.
export interface Aead {
  random(length: number): Uint8Array;
  seal(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array>;
  // Throws StoreError 'integrity' when the tag does not verify.
  open(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, sealed: Uint8Array): Promise<Uint8Array>;
}

export interface TextCodec {
  encode(text: string): Uint8Array;
  decode(data: Uint8Array): string;
}

// 'key_unavailable' and 'integrity' are definite: the secret cannot be read again (re-import).
// 'keystore_error' is any other keystore or crypto failure and may be transient: retry, never mark unreadable.
export type StoreErrorCode = 'invalid_argument' | 'not_found' | 'key_unavailable' | 'integrity' | 'keystore_error' |
  'too_large' | 'corrupt_index' | 'invalid_profile' | 'stale_refresh';

// Messages never contain secret content; callers may show `code` and log `message`.
export class StoreError extends Error {
  readonly code: StoreErrorCode;

  constructor(code: StoreErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
