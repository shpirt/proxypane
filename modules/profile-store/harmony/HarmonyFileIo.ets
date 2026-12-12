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

/** Caller supplies a private sibling temporary path. Publish only after sync and close. */
export function writeAtomicBytesSync(destination: string, temporary: string, data: Uint8Array): void {
  const file = fileIo.openSync(temporary, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.WRITE_ONLY);
  try {
    try {
      let offset = 0;
      while (offset < data.length) {
        const chunk = data.slice(offset, Math.min(data.length, offset + 65536));
        const written = fileIo.writeSync(file.fd, chunk.buffer);
        if (!Number.isInteger(written) || written <= 0 || written > chunk.length) {
          throw new Error('invalid_write_count');
        }
        offset += written;
      }
      fileIo.fsyncSync(file.fd);
    } finally {
      fileIo.closeSync(file);
    }
    fileIo.renameSync(temporary, destination);
  } catch (error) {
    if (fileIo.accessSync(temporary)) {
      fileIo.unlinkSync(temporary);
    }
    throw error as Error;
  }
}
