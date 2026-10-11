// Platform ports for the profile store (ADR 0009). HarmonyOS implementations live with the app;
// host tests use Node crypto and an in-memory file system with fault injection.

// Files below the store root. Paths are store-relative, '/'-separated and already validated.
export interface StoreFiles {
  // undefined when the file does not exist.
  read(path: string): Promise<Uint8Array | undefined>;
  // Write a temporary sibling, sync it, then rename over `path`: readers see the old or the new file.
  writeAtomic(path: string, data: Uint8Array): Promise<void>;
  // Missing paths are not an error.
  remove(path: string): Promise<void>;
  removeTree(path: string): Promise<void>;
  // Names of direct children; empty when the directory does not exist.
  list(directory: string): Promise<string[]>;
}

// Key-encryption key held by the platform keystore (HUKS): AES-256-GCM, not exportable.
export interface KeyWrapper {
  // Creates the key only when it does not exist; never replaces an existing key.
  ensureKey(): Promise<void>;
  wrap(dataKey: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
  // Throws StoreError 'key_unavailable' when the key is missing, 'integrity' when the tag does not verify.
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

export type StoreErrorCode = 'invalid_argument' | 'not_found' | 'key_unavailable' | 'integrity' | 'too_large' |
  'corrupt_index' | 'invalid_profile';

// Messages never contain secret content; callers may show `code` and log `message`.
export class StoreError extends Error {
  readonly code: StoreErrorCode;

  constructor(code: StoreErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
