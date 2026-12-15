import { SettingsDraft } from '../control/Language';
import { LanguagePreference, tr } from '@proxypane/contract';
import { LanguageSheet, languageLabel } from './LanguageSheet';
import { SessionPresentation } from '../control/SessionPresentation';
import { DnsStrategySheet } from './DnsStrategySheet';
import { ThemeModeSheet } from './ThemeModeSheet';
import { NotifySheet } from './NotifySheet';
import { ProbeUrlSheet } from './ProbeUrlSheet';
import { NavigationRow } from './NavigationRow';
import {
  AppProxyView, CoreDescriptor, DEFAULT_NODE_PROBE_URL, DnsStrategy, formatAppProxySummary, formatDnsStrategyLabel,
  isControlEnabled, NotificationPermission, SessionPreferencesStore, ThemeMode, VpnNotificationController,
  VpnNotificationState
} from '@proxypane/contract';
import {
  applyApplicationColorMode,
  headerBottomPadding,
  headerTopPadding,
  tabHeaderMinHeight,
  standardContentMaxWidth,
  isMediumOrLarger,
  tabBottomPadding,
  ThemeColors,
  ThemeFont,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';

function shortProbeLabel(url: string): string {
  const trimmed = url.trim();
  if (trimmed === 'https://www.gstatic.com/generate_204') {
    return 'gstatic';
  }
  if (trimmed === 'https://cp.cloudflare.com/generate_204') {
    return 'Cloudflare';
  }
  const withoutScheme = trimmed.replace(/^https?:\/\//i, '');
  const slashIdx = withoutScheme.indexOf('/');
  const host = slashIdx >= 0 ? withoutScheme.slice(0, slashIdx) : withoutScheme;
  return host.length > 0 ? host : tr('custom');
}

function formatThemeLabel(mode: ThemeMode): string {
  if (mode === 'light') {
    return tr('light');
  }
  if (mode === 'dark') {
    return tr('dark');
  }
  return tr('follow_system');
}

function formatNotifyLabel(permission: NotificationPermission): string {
  if (permission === 'enabled') {
    return tr('enabled');
  }
  if (permission === 'denied') {
    return tr('off');
  }
  if (permission === 'unavailable') {
    return tr('unavailable');
  }
  return tr('not_checked');
}

@Observed
export class SettingsPresentation {
  themeMode: ThemeMode = 'system';
  nodeProbeUrl: string = DEFAULT_NODE_PROBE_URL;
}

enum SettingsSheet {
  Language = 'language',
  Dns = 'dns_settings',
  Probe = 'probe_url',
  Theme = 'dark_mode',
  Notify = 'notifications'
}

@Component
export struct SettingsTab {
  onEditingChange: (draft: SettingsDraft, editing: boolean) => void = (): void => {};
  private readonly draft: SettingsDraft = new SettingsDraft();

  aboutToDisappear(): void {
    this.draft.close();
  }

  @Prop preference: LanguagePreference = 'system';
  onLanguage: (value: LanguagePreference) => void = (): void => {};
  @State private activeSheet: SettingsSheet = SettingsSheet.Dns;
  @State private showSheet: boolean = false;
  // showSheet resets before the exit animation and onDisappear finish.
  private sheetActive: boolean = false;
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @ObjectLink session: SessionPresentation;
  @ObjectLink settings: SettingsPresentation;
  @Require @Prop appProxy: AppProxyView;
  @Require @Prop notification: VpnNotificationState;
  @Require @Prop core: CoreDescriptor;
  prefs: SessionPreferencesStore | undefined = undefined;
  notifications: VpnNotificationController | undefined = undefined;
  @Prop versionName: string = '';
  @Prop connectionsSummary: string = '';
  onDnsChange: (strategy: DnsStrategy) => void = (): void => {};
  notify: (message: string) => void = (): void => {};
  onOpenAppProxy: () => void = (): void => {};
  onOpenConnections: () => void = (): void => {};
  onOpenLogs: () => void = (): void => {};
  onOpenAbout: () => void = (): void => {};

  private appProxyRowSummary(): string {
    const base = formatAppProxySummary(this.appProxy.mode, this.appProxy.bundles.length);
    return this.appProxy.reconnecting ? tr('switching_mode', [String(base)]) : base;
  }

  private applyThemeMode(mode: ThemeMode): void {
    this.settings.themeMode = mode;
    this.prefs?.updateThemeMode(mode).catch(() => { this.notify(tr('could_not_save_theme')); });
    const context = this.getUIContext().getHostContext();
    if (!context || !applyApplicationColorMode(context, mode)) {
      this.notify(tr('theme_will_apply_on_next_launch'));
    }
  }

  private openSheet(kind: SettingsSheet): void {
    if (this.sheetActive) return;
    this.sheetActive = true;
    if (kind === SettingsSheet.Notify) {
      this.notifications?.refreshPermission().catch(() => { this.notify(tr('could_not_check_notification_permission')); });
    }
    if (kind === SettingsSheet.Probe) this.draft.open(this.onEditingChange);
    this.activeSheet = kind;
    this.showSheet = true;
  }

  @Builder
  private sheetContent() {
    if (this.activeSheet === SettingsSheet.Dns) {
      DnsStrategySheet({
        dnsStrategy: this.session.dnsStrategy,
        isConnected: this.session.online(),
        busy: this.session.busy(),
        onSelect: (strategy: DnsStrategy): void => {
          this.showSheet = false;
          if (strategy !== this.session.dnsStrategy) this.onDnsChange(strategy);
        }
      })
    } else if (this.activeSheet === SettingsSheet.Probe) {
      ProbeUrlSheet({
        currentUrl: this.settings.nodeProbeUrl,
        onSave: (url: string): void => {
          this.showSheet = false;
          this.settings.nodeProbeUrl = url;
          this.prefs?.updateNodeProbeUrl(url).catch(() => { this.notify(tr('could_not_save_test_url')); });
        }
      })
    } else if (this.activeSheet === SettingsSheet.Language) {
      LanguageSheet({
        preference: this.preference,
        onSelect: (value: LanguagePreference): void => {
          this.showSheet = false;
          this.onLanguage(value);
        }
      })
    } else if (this.activeSheet === SettingsSheet.Theme) {
      ThemeModeSheet({
        themeMode: this.settings.themeMode,
        onSelect: (mode: ThemeMode): void => {
          this.showSheet = false;
          this.applyThemeMode(mode);
        }
      })
    } else {
      NotifySheet({
        permission: this.notification.permission,
        busy: this.notification.permissionBusy,
        onRequestEnable: (): void => {
          this.notifications?.requestEnable().catch(() => { this.notify(tr('could_not_update_notification_permission')); });
        },
        onOpenSettings: (): void => {
          this.notifications?.openSettings().catch(() => { this.notify(tr('could_not_open_notification_settings')); });
        }
      })
    }
  }

  @Builder
  private buildSectionHeader(title: string) {
    Text(title)
      .fontSize(ThemeFont.caption)
      .fontWeight(FontWeight.Medium)
      .fontColor(ThemeColors.textMuted)
      .padding({ left: 2, top: 4 })
      .width('100%')
  }

  @Builder
  private buildNetwork() {
    this.buildSectionHeader(tr('network'))
    Column() {
      if (isControlEnabled(this.core, 'dnsPolicy')) {
        NavigationRow({
          minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
          rowId: 'settings-dns-row',
          label: tr('dns_settings'),
          value: formatDnsStrategyLabel(this.session.dnsStrategy),
          onTap: (): void => {
            this.openSheet(SettingsSheet.Dns);
          }
        })
        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)
          .margin({ left: 16 })
      }
      NavigationRow({
        minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
        rowId: 'settings-app-proxy-row',
        label: tr('app_routing'),
        value: this.appProxyRowSummary(),
        disabled: this.appProxy.applying || this.session.busy(),
        loading: this.appProxy.reconnecting,
        onTap: (): void => {
          this.onOpenAppProxy();
        }
      })
      if (isControlEnabled(this.core, 'probe')) {
        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)
          .margin({ left: 16 })
        NavigationRow({
          minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
          rowId: 'settings-probe-url-row',
          label: tr('probe_url'),
          value: shortProbeLabel(this.settings.nodeProbeUrl),
          onTap: (): void => {
            this.openSheet(SettingsSheet.Probe);
          }
        })
      }
      Divider()
        .strokeWidth('1px')
        .color(ThemeColors.divider)
        .margin({ left: 16 })
      NavigationRow({
        minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
        rowId: 'settings-connections-row',
        label: tr('connections'),
        value: this.connectionsSummary,
        onTap: (): void => {
          this.onOpenConnections();
        }
      })
    }
    .width('100%')
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
  }

  @Builder
  private buildPreferences() {
    this.buildSectionHeader(tr('general'))
    Column() {
      NavigationRow({
        minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
        rowId: 'settings-theme-row',
        label: tr('dark_mode'),
        value: formatThemeLabel(this.settings.themeMode),
        onTap: (): void => {
          this.openSheet(SettingsSheet.Theme);
        }
      })
      Divider()
        .strokeWidth('1px')
        .color(ThemeColors.divider)
        .margin({ left: 16 })
      NavigationRow({
        minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
        rowId: 'settings-language-row',
        label: tr('language'),
        value: languageLabel(this.preference),
        onTap: (): void => {
          this.openSheet(SettingsSheet.Language);
        }
      })
      Divider()
        .strokeWidth('1px')
        .color(ThemeColors.divider)
        .margin({ left: 16 })
      NavigationRow({
        minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
        rowId: 'settings-notify-row',
        label: tr('notifications'),
        value: formatNotifyLabel(this.notification.permission),
        onTap: (): void => {
          this.openSheet(SettingsSheet.Notify);
        }
      })
    }
    .width('100%')
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)

    this.buildSectionHeader(tr('support_about'))
    Column() {
      NavigationRow({
        minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
        rowId: 'settings-logs-row',
        label: tr('logs'),
        value: '',
        onTap: (): void => {
          this.onOpenLogs();
        }
      })
      Divider()
        .strokeWidth('1px')
        .color(ThemeColors.divider)
        .margin({ left: 16 })
      NavigationRow({
        minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
        rowId: 'settings-about-row',
        label: tr('about'),
        value: this.versionName ? `v${this.versionName}` : '—',
        onTap: (): void => {
          this.onOpenAbout();
        }
      })
    }
    .width('100%')
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
  }

  build() {
    Column() {
      Row() {
        Row() {
          Text(tr('settings'))
            .fontSize(ThemeFont.appTitle)
            .fontWeight(FontWeight.Bold)
            .fontColor(ThemeColors.textPrimary)
            .layoutWeight(1)
        }
        .width('100%')
        .constraintSize({ minHeight: tabHeaderMinHeight(this.widthBp), maxWidth: standardContentMaxWidth(this.widthBp) })
        .padding({
          left: 2,
          right: 0,
          top: headerTopPadding(this.widthBp),
          bottom: headerBottomPadding(this.widthBp)
        })
      }
      .width('100%')
      .padding({ left: 16, right: 16 })
      .justifyContent(FlexAlign.Center)

      Scroll() {
        Column() {
          Column({ space: 12 }) {
            if (isMediumOrLarger(this.widthBp)) {
              Row({ space: 20 }) {
                Column({ space: 10 }) {
                  this.buildNetwork()
                }
                .layoutWeight(1)
                Column({ space: 10 }) {
                  this.buildPreferences()
                }
                .layoutWeight(1)
              }
              .width('100%')
              .alignItems(VerticalAlign.Top)
            } else {
              this.buildNetwork()
              this.buildPreferences()
            }
          }
          .width('100%')
          .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: tabBottomPadding(this.widthBp) })
        .alignItems(HorizontalAlign.Center)
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%')
    }
    .width('100%')
    .height('100%')
    .backgroundColor(ThemeColors.bgCanvas)
    .bindSheet($$this.showSheet, this.sheetContent(), {
      onDisappear: (): void => {
        this.sheetActive = false;
        this.draft.close();
      },
      title: { title: tr(this.activeSheet) },
      height: SheetSize.FIT_CONTENT,
      preferType: isMediumOrLarger(this.widthBp) ? SheetType.CENTER : SheetType.BOTTOM,
      detents: [SheetSize.FIT_CONTENT],
      dragBar: true,
      showClose: true,
      backgroundColor: ThemeColors.bgCanvas
    })
  }
}
