import { DnsStrategySheet } from './DnsStrategySheet';
import { ThemeModeSheet } from './ThemeModeSheet';
import { NotifySheet } from './NotifySheet';
import { ProbeUrlSheet } from './ProbeUrlSheet';
import { NavigationRow } from './NavigationRow';
import {
  DnsStrategy, formatDnsStrategyLabel, NotificationPermission, ThemeMode, VpnNotificationController, VpnNotificationState
} from '@proxypane/contract';
import {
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
  return host.length > 0 ? host : '自定义';
}

function formatThemeLabel(mode: ThemeMode): string {
  if (mode === 'light') {
    return '浅色';
  }
  if (mode === 'dark') {
    return '深色';
  }
  return '跟随系统';
}

function formatNotifyLabel(permission: NotificationPermission): string {
  if (permission === 'enabled') {
    return '已开启';
  }
  if (permission === 'denied') {
    return '未开启';
  }
  if (permission === 'unavailable') {
    return '不可用';
  }
  return '待检查';
}


enum SettingsSheet {
  Dns = 'DNS 解析',
  Probe = '延迟测速地址',
  Theme = '深色模式',
  Notify = '状态栏与通知'
}

@Component
export struct SettingsTab {
  @State private activeSheet: SettingsSheet = SettingsSheet.Dns;
  @State private showSheet: boolean = false;
  @Prop connected: boolean = false;
  @Prop policyBusy: boolean = false;
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop dnsStrategy: DnsStrategy = 'profile';
  @Prop appProxySummary: string = '跟随配置';
  @Prop appProxyBusy: boolean = false;
  @Prop appProxyReconnecting: boolean = false;
  @Prop nodeProbeUrl: string = '';
  @Prop themeMode: ThemeMode = 'system';
  @Require @Prop notification: VpnNotificationState;
  notifications: VpnNotificationController | undefined = undefined;
  @Prop versionName: string = '';
  @Prop dnsPolicyEnabled: boolean = true;
  @Prop probeEnabled: boolean = true;
  @Prop connectionsSummary: string = '';
  onDnsChange: (strategy: DnsStrategy) => void = (): void => {};
  onProbeUrlChange: (url: string) => void = (): void => {};
  onThemeChange: (mode: ThemeMode) => void = (): void => {};
  notify: (message: string) => void = (): void => {};
  onOpenAppProxy: () => void = (): void => {};
  onOpenConnections: () => void = (): void => {};
  onOpenLogs: () => void = (): void => {};
  onOpenAbout: () => void = (): void => {};

  private openSheet(kind: SettingsSheet): void {
    if (this.showSheet) return;
    if (kind === SettingsSheet.Notify) {
      this.notifications?.refreshPermission().catch(() => { this.notify('读取通知权限失败'); });
    }
    this.activeSheet = kind;
    this.showSheet = true;
  }

  @Builder
  private sheetContent() {
    if (this.activeSheet === SettingsSheet.Dns) {
      DnsStrategySheet({
        dnsStrategy: this.dnsStrategy,
        isConnected: this.connected,
        busy: this.policyBusy,
        onSelect: (strategy: DnsStrategy): void => {
          this.showSheet = false;
          if (strategy !== this.dnsStrategy) this.onDnsChange(strategy);
        }
      })
    } else if (this.activeSheet === SettingsSheet.Probe) {
      ProbeUrlSheet({
        currentUrl: this.nodeProbeUrl,
        onSave: (url: string): void => {
          this.showSheet = false;
          this.onProbeUrlChange(url);
        }
      })
    } else if (this.activeSheet === SettingsSheet.Theme) {
      ThemeModeSheet({
        themeMode: this.themeMode,
        onSelect: (mode: ThemeMode): void => {
          this.showSheet = false;
          this.onThemeChange(mode);
        }
      })
    } else {
      NotifySheet({
        permission: this.notification.permission,
        busy: this.notification.permissionBusy,
        onRequestEnable: (): void => {
          this.notifications?.requestEnable().catch(() => { this.notify('更新通知权限失败'); });
        },
        onOpenSettings: (): void => {
          this.notifications?.openSettings().catch(() => { this.notify('无法打开通知设置'); });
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
    this.buildSectionHeader('网络')
    Column() {
      if (this.dnsPolicyEnabled) {
        NavigationRow({
          minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
          rowId: 'settings-dns-row',
          label: 'DNS 解析',
          value: formatDnsStrategyLabel(this.dnsStrategy),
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
        label: '分应用代理',
        value: this.appProxySummary,
        disabled: this.appProxyBusy,
        loading: this.appProxyReconnecting,
        onTap: (): void => {
          this.onOpenAppProxy();
        }
      })
      if (this.probeEnabled) {
        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)
          .margin({ left: 16 })
        NavigationRow({
          minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
          rowId: 'settings-probe-url-row',
          label: '延迟测速地址',
          value: shortProbeLabel(this.nodeProbeUrl),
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
        label: '连接管理',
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
    this.buildSectionHeader('通用')
    Column() {
      NavigationRow({
        minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
        rowId: 'settings-theme-row',
        label: '深色模式',
        value: formatThemeLabel(this.themeMode),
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
        rowId: 'settings-notify-row',
        label: '状态栏与通知',
        value: formatNotifyLabel(this.notification.permission),
        onTap: (): void => {
          this.openSheet(SettingsSheet.Notify);
        }
      })
    }
    .width('100%')
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)

    this.buildSectionHeader('支持与关于')
    Column() {
      NavigationRow({
        minHeight: isMediumOrLarger(this.widthBp) ? 58 : ThemeSpacing.rowMinHeight,
        rowId: 'settings-logs-row',
        label: '运行日志',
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
        label: '关于',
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
          Text('设置')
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
      title: { title: this.activeSheet },
      height: SheetSize.FIT_CONTENT,
      preferType: isMediumOrLarger(this.widthBp) ? SheetType.CENTER : SheetType.BOTTOM,
      detents: [SheetSize.FIT_CONTENT],
      dragBar: true,
      showClose: true,
      backgroundColor: ThemeColors.bgCanvas
    })
  }
}
