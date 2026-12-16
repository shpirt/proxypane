import { SettingsDraft } from '../control/Language';
import { LanguagePreference, tr } from '@proxypane/contract';
import { LanguageSheet, languageLabel } from './LanguageSheet';
import { SessionPresentation } from '../control/SessionPresentation';
import { DnsStrategySheet } from './DnsStrategySheet';
import { ThemeModeSheet } from './ThemeModeSheet';
import { NotifySheet } from './NotifySheet';
import { SheetHeader } from './SheetHeader';
import { customProbeUrl, ProbeUrlSheet } from './ProbeUrlSheet';
import { NavigationRow } from './NavigationRow';
import {
  AppProxyView, CoreDescriptor, DEFAULT_NODE_PROBE_URL, DnsStrategy, formatAppProxySummary, formatDnsStrategyLabel,
  isControlEnabled, NotificationPermission, SessionPreferencesStore, ThemeMode, validProbeUrl, VpnNotificationController,
  VpnNotificationState
} from '@proxypane/contract';
import {
  applyApplicationColorMode,
  pageCardGap,
  pageSidePadding,
  tabHeaderPadding,
  tabHeaderMinHeight,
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
  @State private probeDraft: string | undefined = undefined;
  @State private probeError: string = '';
  // showSheet resets before the exit animation and onDisappear finish.
  private sheetOpener: string = '';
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

  private openSheet(kind: SettingsSheet, rowId: string): void {
    if (this.sheetOpener) return;
    this.sheetOpener = rowId;
    if (kind === SettingsSheet.Notify) {
      this.notifications?.refreshPermission().catch(() => { this.notify(tr('could_not_check_notification_permission')); });
    }
    if (kind === SettingsSheet.Probe) {
      this.probeDraft = customProbeUrl(this.settings.nodeProbeUrl);
      this.probeError = '';
      this.draft.open(this.onEditingChange);
    }
    this.activeSheet = kind;
    this.showSheet = true;
  }

  private saveProbe(url: string): void {
    if (!this.showSheet || this.activeSheet !== SettingsSheet.Probe) return;
    if (!validProbeUrl(url)) {
      this.probeError = tr('probe_url_error');
      return;
    }
    this.showSheet = false;
    this.settings.nodeProbeUrl = url;
    this.prefs?.updateNodeProbeUrl(url).catch(() => { this.notify(tr('could_not_save_test_url')); });
  }

  @Builder
  private sheetHeader() {
    // The native sheet title needs a layout node at its root.
    Row() {
      SheetHeader({
        title: tr(this.activeSheet),
        cancelId: 'settings-sheet-cancel-btn',
        submitId: this.activeSheet === SettingsSheet.Probe ? 'probe-url-save-btn' : '',
        submitLabel: tr('save'),
        submitEnabled: this.probeDraft !== undefined && this.probeDraft.trim().length > 0,
        onCancel: (): void => { this.showSheet = false; },
        onSubmit: (): void => { if (this.probeDraft !== undefined) this.saveProbe(this.probeDraft.trim()); }
      })
    }
    .width('100%')
  }

  private sheetOptions(): SheetOptions {
    return {
      onDisappear: (): void => {
        focusControl.requestFocus(this.sheetOpener);
        this.sheetOpener = '';
        this.probeDraft = undefined;
        this.probeError = '';
        this.draft.close();
      },
      title: (): void => { this.sheetHeader(); },
      height: SheetSize.FIT_CONTENT,
      preferType: isMediumOrLarger(this.widthBp) ? SheetType.CENTER : SheetType.BOTTOM,
      detents: [SheetSize.FIT_CONTENT],
      dragBar: true,
      showClose: false,
      keyboardAvoidMode: SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE,
      backgroundColor: ThemeColors.bgCanvas
    };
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
        draftUrl: this.probeDraft,
        errorText: this.probeError,
        onEdit: (value: string): void => {
          this.probeDraft = value;
          this.probeError = '';
        },
        onSave: (url: string): void => { this.saveProbe(url); }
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
      .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.rowValue : ThemeFont.caption)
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
          onTap: (id: string): void => { this.openSheet(SettingsSheet.Dns, id); }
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
        disabled: this.appProxy.applying || this.session.showBusy(),
        loading: this.appProxy.reconnecting,
        onTap: (): void => {
          if (!this.session.busy()) this.onOpenAppProxy();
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
          onTap: (id: string): void => { this.openSheet(SettingsSheet.Probe, id); }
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
        onTap: (id: string): void => { this.openSheet(SettingsSheet.Theme, id); }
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
        onTap: (id: string): void => { this.openSheet(SettingsSheet.Language, id); }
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
        onTap: (id: string): void => { this.openSheet(SettingsSheet.Notify, id); }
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
        Text(tr('settings'))
          .fontSize(ThemeFont.appTitle)
          .fontWeight(FontWeight.Bold)
          .fontColor(ThemeColors.textPrimary)
      }
      .width('100%')
      .constraintSize({ minHeight: tabHeaderMinHeight(this.widthBp) })
      .padding(tabHeaderPadding(this.widthBp))

      Scroll() {
        Column({ space: ThemeSpacing.cardGap }) {
          if (isMediumOrLarger(this.widthBp)) {
            Row({ space: pageCardGap(this.widthBp) }) {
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
        .padding({
          left: pageSidePadding(this.widthBp),
          right: pageSidePadding(this.widthBp),
          bottom: tabBottomPadding(this.widthBp)
        })
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%')
    }
    .width('100%')
    .height('100%')
    .backgroundColor(ThemeColors.bgCanvas)
    .bindSheet($$this.showSheet, this.sheetContent(), this.sheetOptions())
  }
}
