import { AppStorageV2 } from '@kit.ArkUI';

// Test-only coordination. These fields do not drive rendering.
@ObservedV2
export class SettingsSignals {
  dismissals: number = 0;
  reopen: string = '';
  visibleSheet: string = '';
  permissionFailure: boolean = true;
  notificationVisits: number = 0;
  capacity: boolean = false;
  manualController: TextAreaController | undefined = undefined;
}

export function settingsSignals(): SettingsSignals {
  const signals = AppStorageV2.connect(SettingsSignals, 'ui-settings', () => new SettingsSignals());
  if (!signals) throw new Error('Settings fixture storage unavailable');
  return signals;
}
