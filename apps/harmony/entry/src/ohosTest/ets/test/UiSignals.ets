import { AppStorageV2 } from '@kit.ArkUI';
import { ConnectionStateFilter, LanguagePreference, ServiceSnapshot } from '@proxypane/contract';

class Barrier {
  armed: boolean = false;
  entered: boolean = false;
  expired: boolean = false;
}

@ObservedV2
export class UiSignals {
  width: string = '';
  filtered: boolean = false;
  language: LanguagePreference = 'system';
  profileLanguage: LanguagePreference | undefined = undefined;
  failSubscriptionB: boolean = false;
  failCatalogOnce: boolean = false;
  nextPolicyError: string = '';
  policyToasts: string[] | undefined = undefined;
  filter: ConnectionStateFilter = 'active';
  vpnConnected: boolean = false;
  profileReload: ((op: string, ref: string) => Promise<ServiceSnapshot>) | undefined = undefined;
  reloadCount: number = 0;
  private reload: Barrier = new Barrier();
  private refresh: Barrier = new Barrier();
  private policy: Barrier = new Barrier();
  private node: Barrier = new Barrier();

  barrier(operation: string): Barrier {
    if (operation === 'ui-reload') return this.reload;
    if (operation === 'ui-refresh') return this.refresh;
    if (operation === 'ui-policy') return this.policy;
    if (operation === 'ui-node') return this.node;
    throw new Error('Unknown UI barrier');
  }
}

export function uiSignals(): UiSignals {
  const signals = AppStorageV2.connect(UiSignals, 'ui-signals', () => new UiSignals());
  if (!signals) throw new Error('UI fixture storage unavailable');
  return signals;
}
