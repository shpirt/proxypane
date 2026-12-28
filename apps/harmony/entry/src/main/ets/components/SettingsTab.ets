import { SheetRequests, skipSheetSpringBack } from '../control/SheetRequests';
import { SettingsDraft } from '../control/Language';
import { LanguagePreference, tr } from '@proxypane/contract';
import { LanguageSheet, languageLabel } from './LanguageSheet';
import { SettingsPresentation } from '../control/SettingsPresentation';
import { DnsStrategySheet } from './DnsStrategySheet';
import { ThemeModeSheet } from './ThemeModeSheet';
import { NotifySheet } from './NotifySheet';
import { SheetHeader } from './SheetHeader';
import { customProbeUrl, ProbeUrlSheet } from './ProbeUrlSheet';
import { NavigationRow } from './NavigationRow';
import {
  AppProxyCount, AppProxyMode, CoreDescriptor, DnsStrategy, formatAppProxySummary, formatDnsStrategyLabel,
  isControlEnabled, NotificationPermission, SessionPreferencesStore, ThemeMode, validProbeUrl, VpnNotificationController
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

interface SettingsRequest {
  kind: SettingsSheet;
  rowId: string;
}

enum SettingsSheet {
  Language = 'language',
  Dns = 'dns_settings',
  Probe = 'probe_url',
  Theme = 'dark_mode',
  Notify = 'notifications'
}

@ComponentV2
export struct SettingsTab {
  @Event onEditingChange: (draft: SettingsDraft, editing: boolean) => void = (): void => {};
  @Event isCurrent: () => boolean = (): boolean => true;
  private readonly requests: SheetRequests<SettingsRequest> = new SheetRequests<SettingsRequest>();
  private readonly draft: SettingsDraft = new SettingsDraft();
  private themeRequest: number = 0;

  aboutToDisappear(): void {
    this.requests.take();
    this.draft.close();
  }

  @Param preference: LanguagePreference = 'system';
  @Event onLanguage: (value: LanguagePreference) => void = (): void => {};
  @Local private activeSheet: SettingsSheet = SettingsSheet.Dns;
  @Local private showSheet: boolean = false;
  @Local private probeDraft: string | undefined = undefined;
  @Local private probeError: string = '';
  // showSheet resets before the exit animation and onDisappear finish.
  private sheetOpener: string = '';
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Require @Param dnsStrategy: DnsStrategy;
  @Require @Param isConnected: boolean;
  @Require @Param busy: boolean;
  @Require @Param settings: SettingsPresentation;
  @Require @Param appProxyMode: AppProxyMode;
  @Require @Param bundleCount: AppProxyCount;
  @Require @Param applying: boolean;
  @Require @Param reconnecting: boolean;
  @Require @Param core: CoreDescriptor;
  @Param prefs: SessionPreferencesStore | undefined = undefined;
  @Param notifications: VpnNotificationController | undefined = undefined;
  @Param versionName: string = '';
  @Param connectionsSummary: string = '';
  @Event onDnsChange: (strategy: DnsStrategy) => void = (): void => {};
  @Event notify: (message: string) => void = (): void => {};
  @Event onOpenAppProxy: () => void = (): void => {};
  @Event onOpenConnections: () => void = (): void => {};
  @Event onOpenLogs: () => void = (): void => {};
  @Event onOpenAbout: () => void = (): void => {};

  private appProxyRowSummary(): string {
    const base = formatAppProxySummary(this.appProxyMode, this.bundleCount);
    return this.reconnecting ? tr('switching_mode', [String(base)]) : base;
  }

  private applyThemeMode(mode: ThemeMode): void {
    const request = ++this.themeRequest;
    const prefs = this.prefs;
    const context = this.getUIContext().getHostContext();
    const applied = context !== undefined && applyApplicationColorMode(context, mode);
    if (applied) this.settings.themeMode = mode;
    const write = prefs?.updateThemeMode(mode, 'caller', applied) ?? Promise.resolve(false);
    write.catch((): boolean => false).then((saved: boolean): void => {
      if (request !== this.themeRequest || prefs !== this.prefs) return;
      if (!applied && prefs) this.settings.themeMode = prefs.current().themeMode;
      if (!this.isCurrent()) return;
      if (!saved) this.notify(tr('could_not_save_theme'));
      else if (!applied) this.notify(tr('theme_will_apply_on_next_launch'));
    });
  }

  private readPermission(): void {
    this.notifications?.refreshPermission().catch(() => { this.notify(tr('could_not_check_notification_permission')); });
  }

  private openSheet(kind: SettingsSheet, rowId: string): void {
    if (!this.requests.openNow({ kind: kind, rowId: rowId }, this.sheetOpener !== '', this.showSheet)) return;
    this.sheetOpener = rowId;
    if (kind === SettingsSheet.Notify) {
      this.readPermission();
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
    this.prefs?.updateNodeProbeUrl(url, 'caller').then((saved: boolean): void => {
      if (!saved && this.settings.nodeProbeUrl === url && this.isCurrent()) this.notify(tr('could_not_save_test_url'));
    }).catch(() => { this.notify(tr('could_not_save_test_url')); });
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
      onWillSpringBackWhenDismiss: skipSheetSpringBack,
      onWillDismiss: (action: DismissSheetAction): void => {
        this.showSheet = false;
        action.dismiss();
      },
      onDisappear: (): void => {
        if (this.showSheet || !this.sheetOpener) return;
        const opener = this.sheetOpener;
        this.sheetOpener = '';
        this.probeDraft = undefined;
        this.probeError = '';
        const next = this.requests.take();
        // Releasing the last draft can rebuild the language-keyed subtree.
        if (next && this.isCurrent()) {
          this.openSheet(next.kind, next.rowId);
          return;
        }
        this.draft.close();
        if (this.isCurrent()) focusControl.requestFocus(opener);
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
        dnsStrategy: this.dnsStrategy,
        isConnected: this.isConnected,
        busy: this.busy,
        onSelect: (strategy: DnsStrategy): void => {
          this.showSheet = false;
          if (strategy !== this.dnsStrategy) this.onDnsChange(strategy);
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
        permission: this.settings.notification.permission,
        busy: this.settings.notification.permissionBusy,
        errorCode: this.settings.notification.lastErrorCode,
        onRetry: (): void => { this.readPermission(); },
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
          value: formatDnsStrategyLabel(this.dnsStrategy),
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
        disabled: this.applying,
        loading: this.reconnecting,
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
        value: formatNotifyLabel(this.settings.notification.permission),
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
    .bindSheet(this.showSheet, this.sheetContent(), this.sheetOptions())
  }
}
