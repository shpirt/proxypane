import { common, contextConstant } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { MAX_PREF_BYTES, PreferencesStorage } from '@proxypane/contract';
import { readAllBytesAsync, readAllBytesSync } from '@proxypane/profile-store/harmony/HarmonyFileIo';

/** Atomic EL2-sandboxed preference file storage for SessionPreferencesStore. */
export class HarmonyPreferencesStorage implements PreferencesStorage {
  private readonly path: string;
  private serial: number = 0;

  constructor(context: common.Context) {
    if (context.area !== contextConstant.AreaMode.EL2) {
      throw new Error('preferences_require_el2');
    }
    this.path = `${context.filesDir}/session-prefs.json`;
  }

  readSync(): string | undefined {
    if (!fileIo.accessSync(this.path)) {
      return undefined;
    }
    const file = fileIo.openSync(this.path, fileIo.OpenMode.READ_ONLY);
    try {
      const size = fileIo.statSync(file.fd).size;
      if (size <= 0 || size > MAX_PREF_BYTES) {
        return undefined;
      }
      const bytes = readAllBytesSync(file.fd, MAX_PREF_BYTES, size);
      return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(bytes);
    } finally {
      fileIo.closeSync(file);
    }
  }

  async read(): Promise<string | undefined> {
    if (!fileIo.accessSync(this.path)) {
      return undefined;
    }
    const file = fileIo.openSync(this.path, fileIo.OpenMode.READ_ONLY);
    try {
      const size = fileIo.statSync(file.fd).size;
      if (size <= 0 || size > MAX_PREF_BYTES) {
        return undefined;
      }
      const bytes = await readAllBytesAsync(file.fd, MAX_PREF_BYTES, size);
      return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(bytes);
    } finally {
      fileIo.closeSync(file);
    }
  }

  async write(data: string): Promise<void> {
    const encoded = new util.TextEncoder().encodeInto(data);
    if (encoded.length > MAX_PREF_BYTES) {
      throw new Error('preferences_too_large');
    }
    const temporary = `${this.path}.tmp-${++this.serial}`;
    const file = fileIo.openSync(temporary, fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC | fileIo.OpenMode.WRITE_ONLY);
    try {
      let offset = 0;
      while (offset < encoded.length) {
        const chunk = encoded.slice(offset, Math.min(encoded.length, offset + 65536));
        offset += fileIo.writeSync(file.fd, chunk.buffer);
      }
      fileIo.fsyncSync(file.fd);
    } catch (error) {
      fileIo.closeSync(file);
      if (fileIo.accessSync(temporary)) {
        fileIo.unlinkSync(temporary);
      }
      throw error as Error;
    }
    fileIo.closeSync(file);
    fileIo.renameSync(temporary, this.path);
  }
}
