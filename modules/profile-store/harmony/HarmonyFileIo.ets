import { fileIo } from '@kit.CoreFileKit';
import { readAllChunksAsync, readAllChunksSync } from '../ChunkedRead';

/** Reads an open fd sequentially from its current cursor without ReadOptions.offset. */
export async function readAllBytesAsync(fd: number, maxBytes: number, expectedSize?: number): Promise<Uint8Array> {
  return await readAllChunksAsync((buffer: ArrayBuffer): Promise<number> => {
    return fileIo.read(fd, buffer);
  }, maxBytes, expectedSize);
}

/** Synchronously reads an open fd sequentially from its current cursor without ReadOptions.offset. */
export function readAllBytesSync(fd: number, maxBytes: number, expectedSize?: number): Uint8Array {
  return readAllChunksSync((buffer: ArrayBuffer): number => {
    return fileIo.readSync(fd, buffer);
  }, maxBytes, expectedSize);
}
