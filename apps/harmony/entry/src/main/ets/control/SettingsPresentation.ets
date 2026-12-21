import { DEFAULT_NODE_PROBE_URL, ThemeMode, VpnNotificationState } from '@proxypane/contract';

@ObservedV2
export class SettingsPresentation {
  @Trace themeMode: ThemeMode = 'system';
  @Trace nodeProbeUrl: string = DEFAULT_NODE_PROBE_URL;
  @Trace notification: VpnNotificationState = {
    permission: 'unknown', permissionBusy: false, published: false, lastErrorCode: ''
  };
}
