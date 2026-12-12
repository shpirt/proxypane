import { common, contextConstant } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { MAX_PREF_BYTES, PreferencesStorage } from '@proxypane/contract';
import { readAllBytesAsync, readAllBytesSync, writeAtomicBytesSync } from '@proxypane/profile-store/harmony/HarmonyFileIo';

const FILE_NOT_FOUND = 13900002;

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

  private openExisting(): fileIo.File | undefined {
    try {
      return fileIo.openSync(this.path, fileIo.OpenMode.READ_ONLY);
    } catch (error) {
      if ((error as BusinessError)?.code === FILE_NOT_FOUND) return undefined;
      throw error as Error;
    }
  }

  private checkedSize(fd: number): number {
    const size = fileIo.statSync(fd).size;
    if (size <= 0 || size > MAX_PREF_BYTES) throw new Error('invalid_preferences_size');
    return size;
  }

  readSync(): string | undefined {
    const file = this.openExisting();
    if (file === undefined) return undefined;
    try {
      const size = this.checkedSize(file.fd);
      const bytes = readAllBytesSync(file.fd, MAX_PREF_BYTES, size);
      return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(bytes);
    } finally {
      fileIo.closeSync(file);
    }
  }

  async read(): Promise<string | undefined> {
    const file = this.openExisting();
    if (file === undefined) return undefined;
    try {
      const size = this.checkedSize(file.fd);
      const read: Promise<Uint8Array> = readAllBytesAsync(file.fd, MAX_PREF_BYTES, size);
      const bytes = await read;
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
    writeAtomicBytesSync(this.path, temporary, encoded);
  }
}
