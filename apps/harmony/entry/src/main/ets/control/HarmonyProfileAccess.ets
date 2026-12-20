import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo, picker } from '@kit.CoreFileKit';
import bridge from 'libproxypane.so';
import { CORE_DIALECT, CORE_FAMILY, CORE_ID, deriveProfileCheck, MAX_CONFIG_BYTES } from '@proxypane/vpn';
import {
  ChunkedReadError, PickedJsonFile, ProfileActionError, ProfileManager, ProfileStore, ProfileValidation,
  SubscriptionDownloader, suggestProfileName
} from '@proxypane/profile-store';
import { readAllBytesAsync } from '@proxypane/profile-store/harmony/HarmonyFileIo';
import { HarmonySubscriptionTransport } from '@proxypane/profile-store/harmony/HarmonySubscriptionTransport';

interface NativeCheckError {
  code?: string;
}

async function readFile(uri: string): Promise<string> {
  let file: fileIo.File;
  try {
    file = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
  } catch (_openErr) {
    throw new ProfileActionError('store_error');
  }
  try {
    // Do not trust picker stat.size; read sequentially up to MAX_CONFIG_BYTES.
    let bytes: Uint8Array;
    try {
      const read: Promise<Uint8Array> = readAllBytesAsync(file.fd, MAX_CONFIG_BYTES);
      bytes = await read;
    } catch (readErr) {
      if (readErr instanceof ChunkedReadError && readErr.code === 'too_large') {
        throw new ProfileActionError('too_large');
      }
      throw new ProfileActionError('store_error');
    }
    try {
      return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(bytes);
    } catch (_decodeErr) {
      throw new ProfileActionError('invalid_utf8');
    }
  } finally {
    fileIo.closeSync(file);
  }
}

export function profileName(uri: string): string {
  const raw = uri.substring(uri.lastIndexOf('/') + 1);
  let name = raw;
  try {
    name = decodeURIComponent(raw);
  } catch (_error) {
    // Some providers return a literal percent sign in the display name.
  }
  return suggestProfileName(name.replace(/\.json$/i, ''), 'Imported profile');
}

export async function pickProfile(context: common.UIAbilityContext | undefined): Promise<PickedJsonFile | undefined> {
  if (context === undefined) {
    return undefined;
  }
  const options = new picker.DocumentSelectOptions();
  options.maxSelectNumber = 1;
  options.fileSuffixFilters = ['.json'];
  try {
    const uris = await new picker.DocumentViewPicker(context).select(options);
    if (uris.length === 0) {
      return undefined;
    }
    return { name: profileName(uris[0]), content: await readFile(uris[0]) };
  } catch (error) {
    if (error instanceof ProfileActionError) {
      throw error;
    }
    throw new ProfileActionError('store_error');
  }
}

// Only the native check receives the derived configuration. The store keeps the original body.
async function validateForImport(body: string, filesDir: string): Promise<ProfileValidation> {
  const checked = deriveProfileCheck(body);
  if (!checked.ok) {
    return { ok: false, code: checked.code, notes: checked.notes };
  }
  try {
    const validation: Promise<void> = bridge.checkConfig(checked.config, filesDir);
    await validation;
  } catch (error) {
    if ((error as NativeCheckError)?.code === 'invalid_config') {
      return { ok: false, code: 'invalid_config', notes: [] };
    }
    const failed = (error as NativeCheckError)?.code === 'core_load_failed';
    throw new ProfileActionError('store_error', failed ? 'core_load_failed' : 'validation_unavailable');
  }
  return {
    ok: true,
    code: '',
    notes: checked.notes,
    nodeCount: checked.nodeCount,
    appScope: checked.appScope,
    appCount: checked.appCount
  };
}

export function createProfileManager(
  store: ProfileStore,
  filesDir: string,
  isVpnActive: () => boolean,
  getRunningProfileId: () => string
): ProfileManager {
  return new ProfileManager({
    store: store,
    coreIds: [CORE_ID],
    family: CORE_FAMILY,
    dialect: CORE_DIALECT,
    maxConfigBytes: MAX_CONFIG_BYTES,
    check: (body: string): Promise<ProfileValidation> => validateForImport(body, filesDir),
    downloader: new SubscriptionDownloader(new HarmonySubscriptionTransport()),
    isVpnActive: isVpnActive,
    getRunningProfileId: getRunningProfileId
  });
}
