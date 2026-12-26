import { common } from '@kit.AbilityKit';
import { taskpool } from '@kit.ArkTS';
import { openProfileReaderAt, storeRoot } from '@proxypane/profile-store/harmony/HarmonyStore';
import { CORE_DIALECT, CORE_FAMILY, profileCompatibility, ProfileCompatibilityIssue } from '@proxypane/vpn';

// Read and derive in the same worker. Neither the profile nor its generated config crosses back to the UI.
@Concurrent
async function inspectRevision(root: string, ref: string): Promise<ProfileCompatibilityIssue[] | null> {
  const body: Promise<string> = openProfileReaderAt(root).readBody(ref, { family: CORE_FAMILY, dialect: CORE_DIALECT });
  return profileCompatibility(await body);
}

export async function loadProfileCompatibility(context: common.Context | undefined,
  ref: string): Promise<ProfileCompatibilityIssue[] | null> {
  if (!context || !ref) return null;
  try {
    return await taskpool.execute(inspectRevision, storeRoot(context), ref) as ProfileCompatibilityIssue[] | null;
  } catch (_error) {
    return null;
  }
}
