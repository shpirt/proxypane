import { hilog } from '@kit.PerformanceAnalysisKit';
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
  let closeAttempted = false;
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
    // Never retry close on the same descriptor, even if the native call reports failure.
    closeAttempted = true;
    fileIo.closeSync(file);
    fileIo.renameSync(temporary, destination);
  } catch (error) {
    if (!closeAttempted) {
      try {
        fileIo.closeSync(file);
      } catch (_closeError) {
        hilog.warn(0x0000, 'ProxyPane', 'Failed to close temporary file after write failure');
      }
    }
    try {
      fileIo.unlinkSync(temporary);
    } catch (_unlinkError) {
      hilog.warn(0x0000, 'ProxyPane', 'Failed to remove temporary file after atomic write failure');
    }
    throw error as Error;
  }
}
