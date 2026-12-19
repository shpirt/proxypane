import { vpnExtension } from '@kit.NetworkKit';
import { Want } from '@kit.AbilityKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { ProcessEventKind } from '@proxypane/contract';
import { ExtensionExit } from './ExtensionSession';

const INTERNAL_ERROR = 16000050;
const RETRY_DELAY_MS = 500;

// Only documented stop errors may enter the process history. Never persist platform messages.
function failureEvent(code: number | undefined): ProcessEventKind {
  switch (code) {
    case 401: return 'exit_failed_401';
    case 16000001: return 'exit_failed_16000001';
    case 16000002: return 'exit_failed_16000002';
    case 16000006: return 'exit_failed_16000006';
    case 16000011: return 'exit_failed_16000011';
    case INTERNAL_ERROR: return 'exit_failed_16000050';
    case 16200001: return 'exit_failed_16200001';
    default: return 'exit_failed';
  }
}

/** The host has already released its session and closed the control endpoint. Only the
 * platform stop request may be repeated, and only while this Extension still owns the Want. */
export class HarmonyExtensionExit implements ExtensionExit {
  private readonly want: Want;
  private readonly record: (kind: ProcessEventKind) => void;
  private readonly isCurrent: () => boolean;

  constructor(bundleName: string, abilityName: string, record: (kind: ProcessEventKind) => void,
    isCurrent: () => boolean) {
    this.want = { bundleName: bundleName, abilityName: abilityName };
    this.record = record;
    this.isCurrent = isCurrent;
  }

  async end(): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!this.isCurrent()) return;
      if (attempt > 0) this.record('exit_retry');
      try {
        await vpnExtension.stopVpnExtensionAbility(this.want);
        return;
      } catch (error) {
        const code = (error as BusinessError)?.code;
        this.record(failureEvent(code));
        if (attempt > 0 || code !== INTERNAL_ERROR) throw error as Error;
        await new Promise<void>((resolve) => { setTimeout(resolve, RETRY_DELAY_MS); });
      }
    }
  }
}
