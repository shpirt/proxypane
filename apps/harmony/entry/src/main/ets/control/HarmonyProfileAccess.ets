import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo, picker } from '@kit.CoreFileKit';
import bridge from 'libproxypane.so';
import { UiSessionCoordinator } from '@proxypane/contract';
import { CORE_DIALECT, CORE_FAMILY, CORE_ID, deriveProfileCheck, MAX_CONFIG_BYTES } from '@proxypane/vpn';
import {
  ChunkedReadError, PickedJsonFile, ProfileActionError, ProfileManager, ProfileStore, ProfileValidation,
  SubscriptionDownloader
} from '@proxypane/profile-store';
import { readAllBytesAsync } from '@proxypane/profile-store/harmony/HarmonyFileIo';
import { HarmonySubscriptionTransport } from '@proxypane/profile-store/harmony/HarmonySubscriptionTransport';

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

function profileName(uri: string): string {
  const name = decodeURIComponent(uri.substring(uri.lastIndexOf('/') + 1)).replace(/\.json$/i, '');
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (clean.length > 0 ? clean : 'Imported profile').slice(0, 64);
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

export function createProfileManager(
  store: ProfileStore,
  filesDir: string,
  session: () => UiSessionCoordinator | undefined
): ProfileManager {
  return new ProfileManager({
    store: store,
    coreIds: [CORE_ID],
    family: CORE_FAMILY,
    dialect: CORE_DIALECT,
    maxConfigBytes: MAX_CONFIG_BYTES,
    check: async (body: string): Promise<ProfileValidation> => {
      const checked = deriveProfileCheck(body);
      if (!checked.ok) {
        return { ok: false, code: checked.code, notes: checked.notes };
      }
      try {
        const validation: Promise<void> = bridge.checkConfig(checked.config, filesDir);
        await validation;
        return {
          ok: true,
          code: '',
          notes: checked.notes,
          nodeCount: checked.nodeCount,
          appScope: checked.appScope,
          appCount: checked.appCount
        };
      } catch (error) {
        const msg = (error as Error)?.message ?? '';
        const cleaned = msg.replace(/[^a-z0-9_:.\[\]$+-]/gi, '_').slice(0, 72);
        const code = cleaned.length > 0 ? `core_check:${cleaned}` : 'invalid_config';
        return { ok: false, code: code, notes: [] };
      }
    },
    downloader: new SubscriptionDownloader(new HarmonySubscriptionTransport()),
    isVpnActive: (): boolean => session()?.isVpnSessionActive() ?? false,
    getRunningProfileId: (): string => session()?.getRunningProfileId() ?? ''
  });
}
