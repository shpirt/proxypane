const CHUNK_BYTES = 65536;

export type ChunkedReadErrorCode = 'too_large' | 'short_read';

export class ChunkedReadError extends Error {
  readonly code: ChunkedReadErrorCode;

  constructor(code: ChunkedReadErrorCode, message: string = code) {
    super(message);
    this.code = code;
  }
}

export type ReadChunkSync = (buffer: ArrayBuffer) => number;
export type ReadChunkAsync = (buffer: ArrayBuffer) => Promise<number>;

function validateLimits(maxBytes: number, expectedSize?: number): number {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    throw new ChunkedReadError('too_large', `invalid maxBytes (${maxBytes})`);
  }
  if (expectedSize !== undefined) {
    if (!Number.isFinite(expectedSize) || expectedSize < 0) {
      throw new ChunkedReadError('short_read', `invalid expectedSize (${expectedSize})`);
    }
    if (expectedSize > maxBytes) {
      throw new ChunkedReadError('too_large', `expectedSize ${expectedSize} exceeds maxBytes (${maxBytes})`);
    }
    return expectedSize;
  }
  return 0;
}

function appendChunk(
  target: Uint8Array,
  total: number,
  chunk: ArrayBuffer,
  read: number,
  maxBytes: number
): Uint8Array {
  const nextTotal = total + read;
  if (nextTotal > maxBytes) {
    throw new ChunkedReadError('too_large', `read exceeded maxBytes (${maxBytes})`);
  }
  let out = target;
  if (nextTotal > out.length) {
    let capacity = out.length > 0 ? out.length : Math.min(CHUNK_BYTES, maxBytes);
    while (capacity < nextTotal) {
      capacity = Math.min(maxBytes, capacity * 2);
    }
    const grown = new Uint8Array(capacity);
    grown.set(out.subarray(0, total), 0);
    out = grown;
  }
  out.set(new Uint8Array(chunk, 0, read), total);
  return out;
}

function finalizeRead(target: Uint8Array, total: number, expectedSize?: number): Uint8Array {
  if (expectedSize !== undefined && total !== expectedSize) {
    throw new ChunkedReadError('short_read', `expected ${expectedSize} bytes, got ${total}`);
  }
  return target.length === total ? target : target.slice(0, total);
}

/** Reads all chunks synchronously using an independent 64 KiB buffer, copying into target at cumulative offset. */
export function readAllChunksSync(readChunk: ReadChunkSync, maxBytes: number, expectedSize?: number): Uint8Array {
  let target = new Uint8Array(validateLimits(maxBytes, expectedSize));
  const chunk = new ArrayBuffer(CHUNK_BYTES);
  let total = 0;
  while (true) {
    const read = readChunk(chunk);
    if (read <= 0) {
      break;
    }
    target = appendChunk(target, total, chunk, read, maxBytes);
    total += read;
  }
  return finalizeRead(target, total, expectedSize);
}

/** Reads all chunks asynchronously using an independent 64 KiB buffer, copying into target at cumulative offset. */
export async function readAllChunksAsync(
  readChunk: ReadChunkAsync,
  maxBytes: number,
  expectedSize?: number
): Promise<Uint8Array> {
  let target = new Uint8Array(validateLimits(maxBytes, expectedSize));
  const chunk = new ArrayBuffer(CHUNK_BYTES);
  let total = 0;
  while (true) {
    const read = await readChunk(chunk);
    if (read <= 0) {
      break;
    }
    target = appendChunk(target, total, chunk, read, maxBytes);
    total += read;
  }
  return finalizeRead(target, total, expectedSize);
}
