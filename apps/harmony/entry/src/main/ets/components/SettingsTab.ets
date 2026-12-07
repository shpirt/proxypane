import {
  DnsStrategy, formatDnsStrategyLabel, NotificationPermission, ThemeMode
} from '@proxypane/contract';
import {
  headerBottomPadding,
  headerTopPadding,
  standardContentMaxWidth,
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

@Component
struct SettingRow {
  @Prop rowId: string = '';
  @Prop label: string = '';
  @Prop value: string = '';
  @Prop disabled: boolean = false;
  @Prop loading: boolean = false;
  onTap: () => void = (): void => {};

  build() {
    Row({ space: 10 }) {
      Text(this.label)
        .fontSize(ThemeFont.rowLabel)
        .fontWeight(FontWeight.Regular)
        .fontColor(ThemeColors.textPrimary)

      Row({ space: 6 }) {
        if (this.value.length > 0) {
          Text(this.value)
            .fontSize(ThemeFont.rowValue)
            .fontColor(ThemeColors.textMuted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .textAlign(TextAlign.End)
            .layoutWeight(1)
        } else {
          Blank()
            .layoutWeight(1)
        }

        if (this.loading) {
          LoadingProgress()
            .width(16)
            .height(16)
            .color(ThemeColors.accentText)
        } else {
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(16)
            .fontColor([ThemeColors.textMuted])
        }
      }
      .layoutWeight(1)
      .alignItems(VerticalAlign.Center)
    }
    .id(this.rowId)
    .width('100%')
    .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
    .padding({ left: 16, right: 16, top: 12, bottom: 12 })
    .alignItems(VerticalAlign.Center)
    .opacity(this.disabled ? 0.6 : 1)
    .enabled(!this.disabled)
    .hoverEffect(this.disabled ? HoverEffect.None : HoverEffect.Highlight)
    .onClick((): void => {
      if (!this.disabled) {
        this.onTap();
      }
    })
  }
}

@Component
export struct SettingsTab {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop dnsStrategy: DnsStrategy = 'profile';
  @Prop appProxySummary: string = '跟随配置';
  @Prop appProxyBusy: boolean = false;
  @Prop appProxyReconnecting: boolean = false;
  @Prop nodeProbeUrl: string = '';
  @Prop themeMode: ThemeMode = 'system';
  @Prop notificationPermission: NotificationPermission = 'unknown';
  @Prop versionName: string = '';
  @Prop dnsPolicyEnabled: boolean = true;
  @Prop probeEnabled: boolean = true;
  @Prop connectionsSummary: string = '';
  onOpenDnsSheet: () => void = (): void => {};
  onOpenAppProxy: () => void = (): void => {};
  onOpenProbeUrlSheet: () => void = (): void => {};
  onOpenConnections: () => void = (): void => {};
  onOpenThemeSheet: () => void = (): void => {};
  onOpenNotifySheet: () => void = (): void => {};
  onOpenLogs: () => void = (): void => {};
  onOpenAbout: () => void = (): void => {};

  @Builder
  private buildSectionHeader(title: string) {
    Text(title)
      .fontSize(ThemeFont.caption)
      .fontWeight(FontWeight.Medium)
      .fontColor(ThemeColors.textMuted)
      .padding({ left: 2, top: 4 })
      .width('100%')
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
        .constraintSize({ minHeight: 52, maxWidth: standardContentMaxWidth(this.widthBp) })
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
          this.buildSectionHeader('网络')
          Column() {
            if (this.dnsPolicyEnabled) {
              SettingRow({
                rowId: 'settings-dns-row',
                label: 'DNS 解析',
                value: formatDnsStrategyLabel(this.dnsStrategy),
                onTap: (): void => {
                  this.onOpenDnsSheet();
                }
              })
              Divider()
                .strokeWidth('1px')
                .color(ThemeColors.divider)
                .margin({ left: 16 })
            }
            SettingRow({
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
              SettingRow({
                rowId: 'settings-probe-url-row',
                label: '延迟测速地址',
                value: shortProbeLabel(this.nodeProbeUrl),
                onTap: (): void => {
                  this.onOpenProbeUrlSheet();
                }
              })
            }
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })
            SettingRow({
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

          this.buildSectionHeader('通用')
          Column() {
            SettingRow({
              rowId: 'settings-theme-row',
              label: '深色模式',
              value: formatThemeLabel(this.themeMode),
              onTap: (): void => {
                this.onOpenThemeSheet();
              }
            })
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })
            SettingRow({
              rowId: 'settings-notify-row',
              label: '状态栏与通知',
              value: formatNotifyLabel(this.notificationPermission),
              onTap: (): void => {
                this.onOpenNotifySheet();
              }
            })
          }
          .width('100%')
          .backgroundColor(ThemeColors.bgCard)
          .borderRadius(ThemeRadius.card)

          this.buildSectionHeader('支持与关于')
          Column() {
            SettingRow({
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
            SettingRow({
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
  }
}
