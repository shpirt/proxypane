import { ProfileEmptyState } from './ProfileEmptyState';
import { NavigationRow } from './NavigationRow';
import {
  AppProxyMode, ConnectionStatus, formatAppProxyBento, formatServiceStateLabel, RoutingMode, ServiceSnapshot
} from '@proxypane/contract';
import { ProfileMeta } from '@proxypane/profile-store';
import {
  headerBottomPadding,
  headerTopPadding,
  tabHeaderMinHeight,
  isLargeBreakpoint,
  isMediumOrLarger,
  standardContentMaxWidth,
  tabBottomPadding,
  ThemeColors,
  ThemeFont,
  ThemeMotion,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';
import { formatExpireDate, formatProfileSummaryLine, formatProfileTime, quotaExceeded, quotaPercent, quotaUsageText } from './ProfileFormat';

@Component
struct HomeProfileSection {
  @Require @Prop profile: ProfileMeta;
  @Prop disabled: boolean = false;
  @Prop wide: boolean = false;
  onOpen: () => void = (): void => {};

  build() {
    Column() {
      NavigationRow({
        minHeight: this.wide && this.profile.quota === null ? 74 : ThemeSpacing.rowMinHeight,
        rowId: 'home-profile-row',
        label: '当前配置',
        value: this.profile.name,
        disabled: this.disabled,
        onTap: (): void => { this.onOpen(); }
      })

      if (this.wide && this.profile.quota === null) {
        Divider().strokeWidth('1px').color(ThemeColors.divider)
        Row({ space: 8 }) {
          Text((this.profile.source === 'file' ? '本地文件' : '订阅') +
            (this.profile.nodeCount > 0 ? ` · ${this.profile.nodeCount} 个节点` : ''))
            .fontSize(ThemeFont.body)
            .fontColor(ThemeColors.textSecondary)
            .layoutWeight(1)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(`${formatProfileTime(this.profile.updatedAt)} ${this.profile.source === 'file' ? '导入' : '更新'}`)
            .fontSize(ThemeFont.body)
            .fontColor(ThemeColors.textMuted)
            .maxLines(1)
        }
        .width('100%')
        .padding({ left: 16, right: 16 })
        .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
      } else if (this.wide) {
        Text(formatProfileSummaryLine(this.profile))
          .fontSize(ThemeFont.body)
          .fontColor(ThemeColors.textMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 12 })
      }

      if (this.profile.quota !== null) {
        Column({ space: 6 }) {
          if (this.profile.quota.total > 0) {
            Row() {
              Row()
                .width(`${quotaPercent(this.profile.quota)}%`)
                .height(3)
                .borderRadius(ThemeRadius.pill)
                .backgroundColor(quotaExceeded(this.profile.quota) ?
                  ThemeColors.statusError : ThemeColors.accentFill)
            }
            .width('100%')
            .height(3)
            .borderRadius(ThemeRadius.pill)
            .backgroundColor(ThemeColors.bgSub)
          }

          Row({ space: 8 }) {
            Text(quotaUsageText(this.profile.quota))
              .fontSize(ThemeFont.caption)
              .fontWeight(quotaExceeded(this.profile.quota) ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(quotaExceeded(this.profile.quota) ?
                ThemeColors.statusError : ThemeColors.textSecondary)
              .fontFeature("'tnum' 1")
              .layoutWeight(1)

            if (formatExpireDate(this.profile.quota.expire).length > 0) {
              Text(`${formatExpireDate(this.profile.quota.expire)} 到期`)
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textMuted)
                .fontFeature("'tnum' 1")
            }
          }
          .width('100%')
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 0, bottom: 14 })
      }
    }
    .width('100%')
    .constraintSize({ minHeight: this.wide && this.profile.quota !== null ? 150 : 0 })
    .justifyContent(FlexAlign.Center)
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
  }
}

@Component
struct HomeBentoKvRow {
  @Prop label: string = '';
  @Prop value: string = '';
  @Prop muted: boolean = false;

  build() {
    Row({ space: 6 }) {
      Text(this.label)
        .fontSize(12.5)
        .fontColor(ThemeColors.textMuted)
      Text(this.value)
        .fontSize(13.5)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.muted ? ThemeColors.textMuted : ThemeColors.textPrimary)
        .fontFeature("'tnum' 1")
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .textAlign(TextAlign.End)
        .layoutWeight(1)
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }
}

@Component
export struct HomeTab {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop profiles: ProfileMeta[] = [];
  @Prop selectedProfile: ProfileMeta | undefined = undefined;
  @Prop runningProfile: ProfileMeta | undefined = undefined;
  @Prop effectiveStatus: ConnectionStatus = 'disconnected';
  @Prop snapshotView: ServiceSnapshot | undefined = undefined;
  @Prop coreLinked: boolean = false;
  @Prop routingModesEnabled: boolean = true;
  @Prop connectBusy: boolean = false;
  @Prop stopBusy: boolean = false;
  @Prop switchingPolicy: boolean = false;
  @Prop serviceEndedAbnormal: boolean = false;
  @Prop homeErrorKind: string = '';
  @Prop userErrorText: string = '';
  @Prop profileErrorText: string = '';
  @Prop uptimeText: string = '00:00:00';
  @Prop trafficAvailable: boolean = false;
  @Prop rxRateText: string = '—';
  @Prop rxTotalText: string = '—';
  @Prop txRateText: string = '—';
  @Prop txTotalText: string = '—';
  @Prop routingMode: RoutingMode = 'rule';
  @Prop globalSupported: boolean = false;
  @Prop directSupported: boolean = true;
  @Prop globalOutbound: string = '';
  @Prop globalCandidatesCount: number = 0;
  @Prop policyGroupsCount: number = 0;
  @Prop globalExitDelay: string = '';
  @Prop canStart: boolean = false;
  @Prop canCancel: boolean = false;
  @Prop canStop: boolean = false;
  @Prop connectionsEnabled: boolean = false;
  @Prop activeConnectionsCount: number = 0;
  @Prop closedConnectionsCount: number = 0;
  @Prop appProxyMode: AppProxyMode = 'profile';
  @Prop appProxyBundlesCount: number = 0;
  @Prop appProxyBusy: boolean = false;
  @Prop appProxyReconnecting: boolean = false;

  onConnect: () => void = (): void => {};
  onDisconnect: () => void = (): void => {};
  onReconnectSelected: () => void = (): void => {};
  onOpenLogs: () => void = (): void => {};
  onOpenNodes: () => void = (): void => {};
  onOpenProfiles: () => void = (): void => {};
  onOpenAddProfile: () => void = (): void => {};
  onImportLocal: () => void = (): void => {};
  onOpenSwitchProfile: () => void = (): void => {};
  onOpenGlobalExit: () => void = (): void => {};
  onSetRoutingMode: (mode: RoutingMode) => void = (): void => {};
  onOpenConnections: () => void = (): void => {};
  onOpenAppProxy: () => void = (): void => {};

  private isSessionConnected(): boolean {
    return this.effectiveStatus === 'connected' &&
      this.snapshotView?.phase === 'session' &&
      this.snapshotView?.session.state === 'Connected';
  }

  private isSessionActive(): boolean {
    return this.effectiveStatus === 'connected' ||
      this.effectiveStatus === 'connecting' ||
      this.effectiveStatus === 'syncing';
  }

  private isTransitionBusy(): boolean {
    return this.connectBusy ||
      this.stopBusy ||
      this.switchingPolicy ||
      this.effectiveStatus === 'connecting' ||
      this.effectiveStatus === 'syncing' ||
      this.snapshotView?.session.state === 'Starting' ||
      this.snapshotView?.session.state === 'Stopping';
  }

  private hasObservableSession(): boolean {
    return this.isSessionConnected() ||
      this.stopBusy ||
      this.canCancel ||
      this.canStop ||
      this.effectiveStatus === 'syncing' ||
      this.effectiveStatus === 'connecting';
  }

  private hasBodyError(): boolean {
    return this.selectedProfile === undefined ||
      this.selectedProfile.current === null ||
      this.selectedProfile.status === 'unreadable';
  }

  private hasUrlWarning(): boolean {
    return this.selectedProfile?.status === 'url_unreadable';
  }

  private displayProfile(): ProfileMeta | undefined {
    if (this.isSessionActive() && this.runningProfile !== undefined) {
      return this.runningProfile;
    }
    return this.selectedProfile ?? this.profiles[0];
  }

  private hasProfileMismatch(): boolean {
    return this.isSessionActive() &&
      this.selectedProfile !== undefined &&
      this.runningProfile !== undefined &&
      this.selectedProfile.id !== this.runningProfile.id;
  }

  private dotColor(): Resource {
    if (this.isSessionConnected()) {
      return ThemeColors.statusOk;
    }
    if (this.stopBusy || this.canCancel || this.effectiveStatus === 'syncing') {
      return ThemeColors.accentText;
    }
    if (this.canStop && !this.canStart) {
      return ThemeColors.statusWarn;
    }
    if (this.hasBodyError()) {
      return ThemeColors.statusError;
    }
    if ((this.effectiveStatus === 'service_ended' && this.serviceEndedAbnormal) ||
      this.homeErrorKind === 'auth_denied' || this.homeErrorKind === 'vpn_conflict' || this.hasUrlWarning()) {
      return ThemeColors.statusWarn;
    }
    return ThemeColors.textMuted;
  }

  private heroTitle(): string {
    if (this.isSessionConnected()) {
      return '已连接';
    }
    if (this.stopBusy) {
      return '正在断开…';
    }
    if (this.canCancel) {
      return '正在连接…';
    }
    if (this.effectiveStatus === 'syncing') {
      return '正在恢复状态…';
    }
    if (this.canStop && !this.canStart) {
      return formatServiceStateLabel(this.effectiveStatus, this.snapshotView);
    }
    if (this.hasBodyError()) {
      return '当前配置无法使用';
    }
    if (this.homeErrorKind === 'auth_denied') {
      return '未开启 VPN 权限';
    }
    if (this.homeErrorKind === 'vpn_conflict') {
      return '已有其他 VPN 运行';
    }
    if (this.effectiveStatus === 'service_ended' && this.serviceEndedAbnormal) {
      return '连接已中断';
    }
    return '未连接';
  }

  private powerLabel(): string {
    if (this.stopBusy) {
      return '断开中';
    }
    if (this.canCancel) {
      return '取消';
    }
    if (this.isSessionConnected()) {
      return '断开';
    }
    if (this.canStop && !this.canStart) {
      return '停止';
    }
    return '连接';
  }

  private isPowerBusy(): boolean {
    return this.stopBusy || this.canCancel || this.effectiveStatus === 'syncing';
  }

  private isLiveTraffic(): boolean {
    return this.isSessionConnected() && this.trafficAvailable;
  }

  private powerButtonId(): string {
    if (this.canCancel) {
      return 'cancel-btn';
    }
    if (this.isSessionConnected() || this.stopBusy || (this.canStop && !this.canStart)) {
      return 'disconnect-btn';
    }
    return 'connect-btn';
  }

  private powerButtonBg(): Resource {
    if (this.isSessionConnected()) {
      return ThemeColors.accentFill;
    }
    if (this.isPowerBusy() || (this.canStop && !this.canStart)) {
      return ThemeColors.tileSelectedBg;
    }
    return ThemeColors.bgSub;
  }

  private powerIconColor(): Resource {
    if (this.isSessionConnected()) {
      return ThemeColors.onAccent;
    }
    if (this.canStop && !this.canStart) {
      return ThemeColors.accentText;
    }
    return (this.canStart && this.coreLinked) ? ThemeColors.textPrimary : ThemeColors.textMuted;
  }

  private powerButtonEnabled(): boolean {
    if (this.isSessionConnected()) {
      return this.canStop;
    }
    if (this.stopBusy) {
      return false;
    }
    if (this.canCancel) {
      return !this.stopBusy;
    }
    if (this.canStop && !this.canStart) {
      return this.canStop;
    }
    return this.canStart && this.coreLinked;
  }

  private powerButtonAccessibility(): string {
    if (this.isSessionConnected()) {
      return '断开 VPN';
    }
    if (this.stopBusy) {
      return '正在断开';
    }
    if (this.canCancel) {
      return '取消连接';
    }
    if (this.canStop && !this.canStart) {
      return '停止 VPN 连接';
    }
    return '连接 VPN';
  }

  private handlePowerButtonClick(): void {
    if (this.isSessionConnected() || this.canCancel || (this.canStop && !this.canStart)) {
      this.onDisconnect();
      return;
    }
    this.onConnect();
  }

  private heroSubtitle(): string {
    if (this.stopBusy) {
      return '正在恢复系统默认网络…';
    }
    if (this.canCancel) {
      return '正在建立连接，点击右侧可取消';
    }
    if (this.effectiveStatus === 'syncing') {
      return '正在同步状态，点击右侧可停止';
    }
    if (this.canStop && !this.canStart) {
      return this.userErrorText.length > 0 ? this.userErrorText : '当前状态未确认，点击右侧可停止';
    }
    if (this.hasBodyError()) {
      return '配置无效或不可读取，请前往配置页检查或更换';
    }
    if (this.homeErrorKind === 'auth_denied') {
      return '系统授权已被拒绝，请重新连接并在弹窗中点击允许';
    }
    if (this.homeErrorKind === 'vpn_conflict') {
      return '请先断开其他应用的 VPN 后再试';
    }
    if (this.selectedProfile !== undefined) {
      return '点按电源按钮连接';
    }
    return '请选择一个配置后开始连接';
  }

  private delayColor(label: string): Resource {
    if (label === '超时' || label === '不可用') {
      return ThemeColors.statusError;
    }
    if (label.endsWith('ms')) {
      const val = parseInt(label, 10);
      if (!Number.isNaN(val) && val > 250) {
        return ThemeColors.statusWarn;
      }
      return ThemeColors.statusOk;
    }
    return ThemeColors.textMuted;
  }

  @Builder
  private buildHeroActionButton() {
    if (this.hasBodyError() && !this.hasObservableSession()) {
      Button('前往配置')
        .id('home-goto-profiles-btn')
        .height(36)
        .padding({ left: 14, right: 14 })
        .borderRadius(ThemeRadius.pill)
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.onAccent)
        .backgroundColor(ThemeColors.accentFill)
        .onClick((): void => {
          this.onOpenProfiles();
        })
    } else {
      Button({ type: ButtonType.Normal }) {
        Column({ space: 5 }) {
          Stack({ alignContent: Alignment.Center }) {
            if (this.isPowerBusy()) {
              LoadingProgress()
                .width(24)
                .height(24)
                .color(ThemeColors.accentText)
            } else {
              SymbolGlyph($r('sys.symbol.power'))
                .fontSize(isMediumOrLarger(this.widthBp) ? 28 : 23)
                .fontColor([this.powerIconColor()])
            }
          }
          .width(isLargeBreakpoint(this.widthBp) ? 58 : (isMediumOrLarger(this.widthBp) ? 52 : 46))
          .aspectRatio(1)
          .borderRadius(ThemeRadius.pill)
          .backgroundColor(this.powerButtonBg())
          .animation(ThemeMotion.colorFast())

          Text(this.powerLabel())
            .fontSize(13)
            .fontColor(ThemeColors.textSecondary)
        }
      }
      .backgroundColor(Color.Transparent)
      .padding(0)
      .height(isLargeBreakpoint(this.widthBp) ? 88 : 80)
      .id(this.powerButtonId())
      .width(64)
      .borderRadius(ThemeRadius.control)
      .enabled(this.powerButtonEnabled())
      .accessibilityText(this.powerButtonAccessibility())
      .hoverEffect(HoverEffect.Highlight)
      .clickEffect({ level: ClickEffectLevel.MIDDLE, scale: 0.92 })
      .onClick((): void => {
        this.handlePowerButtonClick();
      })
    }
  }

  private modeIndex(): number {
    if (this.routingMode === 'global') {
      return 1;
    }
    if (this.routingMode === 'direct') {
      return 2;
    }
    return 0;
  }

  @Builder
  private buildModeSegment(label: string, mode: RoutingMode, idStr: string) {
    Button(label, { stateEffect: false })
      .id(idStr)
      .layoutWeight(1)
      .height(ThemeSpacing.touchMinHeight)
      .borderRadius(ThemeRadius.pill)
      .fontSize(ThemeFont.rowValue)
      .fontWeight(this.routingMode === mode ? FontWeight.Medium : FontWeight.Regular)
      .fontColor(this.routingMode === mode ? ThemeColors.accentText : ThemeColors.textSecondary)
      .animation(ThemeMotion.colorFast())
      .backgroundColor(Color.Transparent)
      .enabled(!this.isTransitionBusy() && (mode !== 'global' || this.globalSupported) &&
        (mode !== 'direct' || this.directSupported))
      .onClick((): void => {
        if (this.routingMode !== mode) {
          this.onSetRoutingMode(mode);
        }
      })
  }

  private statusNotice(): string {
    const messages: string[] = [];
    if (this.hasProfileMismatch()) {
      messages.push(`已选择「${this.selectedProfile?.name ?? ''}」，重连后生效`);
    } else if (this.effectiveStatus === 'service_ended' && this.serviceEndedAbnormal &&
      this.userErrorText.length === 0) {
      messages.push('原因未确认');
    }
    if (this.userErrorText.length > 0 && (this.homeErrorKind.length === 0 || this.serviceEndedAbnormal) &&
      !this.hasBodyError()) {
      messages.push(this.userErrorText);
    }
    if (this.hasUrlWarning() && !this.hasBodyError()) {
      messages.push('订阅链接无法解密，已保存的配置仍可用。请前往配置页修复链接');
    }
    return messages.join('\n');
  }

  @Builder
  private buildStatusDetail() {
    Row({ space: 6 }) {
      if (this.statusNotice().length > 0) {
        Text(this.statusNotice())
          .id(this.hasUrlWarning() ? 'home-url-warning-banner' : 'error-banner')
          .fontSize(ThemeFont.alert)
          .fontColor(this.serviceEndedAbnormal ? ThemeColors.textSecondary :
            (this.hasProfileMismatch() || this.hasUrlWarning() ? ThemeColors.statusWarn : ThemeColors.statusError))
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: this.serviceEndedAbnormal || this.hasUrlWarning() || this.hasProfileMismatch() ?
            'calc(100% - 86vp)' : '100%' })
          .height('100%')
          .accessibilityDescription('点击查看完整信息')
          .onClick((): void => {
            this.getUIContext().showAlertDialog({
              message: this.statusNotice(),
              confirm: { value: '知道了', action: (): void => {} }
            });
          })
        if (this.hasProfileMismatch()) {
          Button('立即重连')
            .id('home-reconnect-btn')
            .enabled(!this.isTransitionBusy())
            .onClick((): void => { this.onReconnectSelected(); })
            .fontSize(ThemeFont.caption)
            .height(40)
            .fontColor(ThemeColors.accentText)
            .backgroundColor(ThemeColors.bgSub)
        } else if (this.effectiveStatus === 'service_ended' && this.serviceEndedAbnormal) {
          Button('查看日志', { type: ButtonType.Normal })
            .id('home-view-logs-btn')
            .padding({ left: 3, right: 3 })
            .fontSize(ThemeFont.body)
            .fontWeight(FontWeight.Regular)
            .height(44)
            .fontColor(ThemeColors.accentText)
            .backgroundColor(Color.Transparent)
            .onClick((): void => { this.onOpenLogs(); })
        } else if (this.hasUrlWarning()) {
          Button('前往配置')
            .id('home-url-warning-btn')
            .fontSize(ThemeFont.caption)
            .height(40)
            .fontColor(ThemeColors.accentText)
            .backgroundColor(ThemeColors.bgSub)
            .onClick((): void => { this.onOpenProfiles(); })
        }
      } else if (this.isSessionConnected()) {
        Text('已持续连接')
          .fontSize(ThemeFont.body)
          .fontColor(ThemeColors.textSecondary)
        Text(this.uptimeText)
          .id('uptime-text')
          .fontSize(ThemeFont.body)
          .fontColor(ThemeColors.textSecondary)
          .fontFeature("'tnum' 1")
      } else {
        Text(this.heroSubtitle())
          .fontSize(ThemeFont.body)
          .fontColor(ThemeColors.textSecondary)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
      }
    }
    .width('100%')
    .height(44)
  }

  @Builder
  private buildState() {
    Row({ space: 12 }) {
      Column({ space: 4 }) {
        Row({ space: 9 }) {
          Circle({ width: 9, height: 9 })
            .fill(this.dotColor())
            .animation(ThemeMotion.colorFast())
          Text(this.heroTitle())
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .fontSize(ThemeFont.heroTitle)
            .fontWeight(FontWeight.Bold)
            .fontColor(ThemeColors.textPrimary)
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)

        this.buildStatusDetail()
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      this.buildHeroActionButton()
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  private buildRate(label: string, rate: string, total: string) {
    Column({ space: 4 }) {
      Text(label)
        .fontSize(ThemeFont.caption)
        .fontColor(ThemeColors.textMuted)
      Text(this.isLiveTraffic() ? rate : '—')
        .fontSize(isMediumOrLarger(this.widthBp) ? 19 : ThemeFont.trafficRate)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.isLiveTraffic() ? ThemeColors.textPrimary : ThemeColors.textMuted)
        .fontFeature("'tnum' 1")
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(`本次 ${this.isLiveTraffic() ? total : '—'}`)
        .fontSize(ThemeFont.caption)
        .fontColor(this.isLiveTraffic() ? ThemeColors.textSecondary : ThemeColors.textMuted)
        .fontFeature("'tnum' 1")
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
    }
    .layoutWeight(1)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private buildRates() {
    Row({ space: isLargeBreakpoint(this.widthBp) ? 24 : 12 }) {
      this.buildRate('下行', this.rxRateText, this.rxTotalText)
      Divider().vertical(true).height(isMediumOrLarger(this.widthBp) ? 72 : 48).strokeWidth('1px').color(ThemeColors.divider)
      this.buildRate('上行', this.txRateText, this.txTotalText)
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  private buildStatusCard() {
    Column() {
      if (isMediumOrLarger(this.widthBp)) {
        Row({ space: isLargeBreakpoint(this.widthBp) ? 28 : 12 }) {
          Column() {
            this.buildState()
          }
          .layoutWeight(1)
          Divider().vertical(true).height(72).strokeWidth('1px').color(ThemeColors.divider)
          Column() {
            this.buildRates()
          }
          .layoutWeight(1)
        }
        .width('100%')
        .padding(isLargeBreakpoint(this.widthBp) ? 28 : 20)
        .constraintSize({ minHeight: isLargeBreakpoint(this.widthBp) ? 180 : 160 })
      } else {
        Column({ space: 13 }) {
          this.buildState()
          Divider().strokeWidth('1px').color(ThemeColors.divider)
          this.buildRates()
        }
        .width('100%')
        .padding(16)
      }
    }
    .width('100%')
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
  }

  @Builder
  private buildEmptySessionNotice() {
    Column({ space: 8 }) {
      Text(this.profileErrorText.length > 0 ? this.profileErrorText : '当前没有可用配置，可先断开连接后前往配置页添加或重新导入')
        .id('home-empty-session-notice')
        .fontSize(ThemeFont.alert)
        .fontColor(ThemeColors.statusWarn)
        .width('100%')
      Button('前往配置页')
        .id('home-empty-goto-profiles-btn')
        .height(36)
        .padding({ left: 14, right: 14 })
        .borderRadius(ThemeRadius.pill)
        .fontSize(13)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.accentText)
        .backgroundColor(ThemeColors.bgSub)
        .onClick((): void => {
          this.onOpenProfiles();
        })
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 14, bottom: 14 })
    .backgroundColor(ThemeColors.alertAmberBg)
    .borderRadius(ThemeRadius.card)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private buildControlCard() {
    Column() {
      if (this.routingModesEnabled) {
        Column() {
          Stack({ alignContent: Alignment.Start }) {
            Row()
              .width('33.3333%')
              .height(ThemeSpacing.touchMinHeight)
              .borderRadius(ThemeRadius.pill)
              .backgroundColor(ThemeColors.bgCard)
              .shadow({ radius: 4, color: '#14000000', offsetX: 0, offsetY: 1 })
              .translate({ x: `${this.modeIndex() * 100}%` })
              .animation({ curve: ThemeMotion.springSnappy() })

            Row() {
              this.buildModeSegment('规则', 'rule', 'mode-rule-btn')
              this.buildModeSegment('全局', 'global', 'mode-global-btn')
              this.buildModeSegment('直连', 'direct', 'mode-direct-btn')
            }
            .width('100%')
          }
          .width('100%')
          .padding(3)
          .backgroundColor(ThemeColors.bgSub)
          .borderRadius(ThemeRadius.pill)
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })

        if (!this.globalSupported) {
          Text('当前配置无明确代理出站，不支持全局模式')
            .id('global-unsupported-hint')
            .fontSize(ThemeFont.caption)
            .fontColor(ThemeColors.statusWarn)
            .padding({ left: 16, right: 16, bottom: 10 })
            .width('100%')
        }
        if (!this.directSupported) {
          Text('当前配置不支持直连模式')
            .id('direct-unsupported-hint')
            .fontSize(ThemeFont.caption)
            .fontColor(ThemeColors.statusWarn)
            .padding({ left: 16, right: 16, bottom: 10 })
            .width('100%')
        }

        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)

        if (this.routingMode === 'rule') {
          NavigationRow({
            rowId: 'home-policy-groups-row',
            label: '策略分流',
            value: `共 ${this.policyGroupsCount} 组`,
            disabled: this.isTransitionBusy(),
            onTap: (): void => { this.onOpenNodes(); }
          })
        } else if (this.routingMode === 'global') {
          if (this.globalSupported && this.globalCandidatesCount > 0) {
            Row({ space: 6 }) {
              Text('全局出口')
                .fontSize(ThemeFont.rowLabel)
                .fontColor(ThemeColors.textPrimary)
              Blank()
              Text(this.globalOutbound.length > 0 ? this.globalOutbound : '请选择全局节点')
                .fontSize(ThemeFont.rowValue)
                .fontWeight(FontWeight.Regular)
                .fontColor(this.globalOutbound.length > 0 ?
                  ThemeColors.textPrimary : ThemeColors.accentText)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: '50%' })
              if (this.isSessionConnected() && this.globalExitDelay.length > 0) {
                Text(this.globalExitDelay)
                  .fontSize(ThemeFont.rowValue)
                  .fontWeight(FontWeight.Regular)
                  .fontColor(this.delayColor(this.globalExitDelay))
                  .fontFeature("'tnum' 1")
              }
              SymbolGlyph($r('sys.symbol.chevron_right'))
                .fontSize(14)
                .fontColor([ThemeColors.textMuted])
            }
            .id('home-global-exit-row')
            .width('100%')
            .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
            .padding({ left: 16, right: 14 })
            .alignItems(VerticalAlign.Center)
            .enabled(!this.isTransitionBusy())
            .hoverEffect(HoverEffect.Highlight)
            .onClick((): void => {
              this.onOpenGlobalExit();
            })
          } else {
            Row({ space: 6 }) {
              Text('全局出口')
                .fontSize(ThemeFont.rowLabel)
                .fontColor(ThemeColors.textPrimary)
              Blank()
              Text('无可用全局节点')
                .fontSize(ThemeFont.rowValue)
                .fontColor(ThemeColors.textMuted)
                .maxLines(1)
            }
            .width('100%')
            .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
            .padding({ left: 16, right: 16 })
            .alignItems(VerticalAlign.Center)
          }
        } else {
          Row({ space: 6 }) {
            Text('直连模式')
              .fontSize(ThemeFont.rowLabel)
              .fontColor(ThemeColors.textPrimary)
            Blank()
            Text('不使用代理')
              .fontSize(ThemeFont.rowValue)
              .fontWeight(FontWeight.Regular)
              .fontColor(ThemeColors.textMuted)
              .maxLines(1)
          }
          .id('home-direct-row')
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16 })
          .alignItems(VerticalAlign.Center)
        }

      }
    }
    .width('100%')
    .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) && this.displayProfile()?.quota !== null ? 150 : 0 })
    .justifyContent(FlexAlign.Center)
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
  }

  @Builder
  private buildProfileCard() {
    HomeProfileSection({
      profile: this.displayProfile()!,
      wide: isMediumOrLarger(this.widthBp),
      disabled: this.isTransitionBusy(),
      onOpen: this.onOpenSwitchProfile
    })
  }

  private hasLiveConnections(): boolean {
    return this.isSessionConnected() && this.connectionsEnabled;
  }

  private appProxyBentoModeLabel(): string {
    return formatAppProxyBento(this.appProxyMode, this.appProxyBundlesCount).modeLabel;
  }

  private appProxyBentoListLabel(): string {
    return formatAppProxyBento(this.appProxyMode, this.appProxyBundlesCount).listLabel;
  }

  @Builder
  private buildConnectionsBentoCard() {
    Column({ space: 10 }) {
      Row({ space: 7 }) {
        Row() {
          SymbolGlyph($r('sys.symbol.link'))
            .fontSize(12)
            .fontColor([ThemeColors.accentText])
        }
        .width(24)
        .height(24)
        .borderRadius(ThemeRadius.pill)
        .backgroundColor(ThemeColors.tileSelectedBg)
        .justifyContent(FlexAlign.Center)

        Text('连接')
          .fontSize(ThemeFont.rowLabel)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.textPrimary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)

        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(14)
          .fontColor([ThemeColors.textMuted])
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      Column({ space: 6 }) {
        HomeBentoKvRow({
          label: '活跃',
          value: this.hasLiveConnections() ? `${this.activeConnectionsCount}` : '—',
          muted: !this.hasLiveConnections()
        })
        HomeBentoKvRow({
          label: '已关闭',
          value: this.hasLiveConnections() ? `${this.closedConnectionsCount}` : '—',
          muted: true
        })
      }
      .width('100%')
    }
    .id('home-connections-card')
    .layoutWeight(1)
    .padding(isMediumOrLarger(this.widthBp) ? 21 : 14)
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
    .hoverEffect(HoverEffect.Highlight)
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.98 })
    .onClick((): void => {
      this.onOpenConnections();
    })
  }

  @Builder
  private buildAppProxyBentoCard() {
    Column({ space: 10 }) {
      Row({ space: 7 }) {
        Row() {
          SymbolGlyph($r('sys.symbol.square_grid_2x2'))
            .fontSize(12)
            .fontColor([ThemeColors.accentText])
        }
        .width(24)
        .height(24)
        .borderRadius(ThemeRadius.pill)
        .backgroundColor(ThemeColors.tileSelectedBg)
        .justifyContent(FlexAlign.Center)

        Text('分应用')
          .fontSize(ThemeFont.rowLabel)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.textPrimary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)

        if (this.appProxyReconnecting) {
          LoadingProgress()
            .width(14)
            .height(14)
            .color(ThemeColors.accentText)
        } else {
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(14)
            .fontColor([ThemeColors.textMuted])
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      Column({ space: 6 }) {
        HomeBentoKvRow({
          label: '模式',
          value: this.appProxyBentoModeLabel(),
          muted: false
        })
        HomeBentoKvRow({
          label: '名单',
          value: this.appProxyBentoListLabel(),
          muted: true
        })
      }
      .width('100%')
    }
    .id('home-app-proxy-card')
    .layoutWeight(1)
    .padding(isMediumOrLarger(this.widthBp) ? 21 : 14)
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
    .opacity(this.appProxyBusy ? 0.6 : 1)
    .enabled(!this.appProxyBusy)
    .hoverEffect(this.appProxyBusy ? HoverEffect.None : HoverEffect.Highlight)
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.98 })
    .onClick((): void => {
      if (!this.appProxyBusy) {
        this.onOpenAppProxy();
      }
    })
  }

  @Builder
  private buildQuickBentoRow() {
    Row({ space: ThemeSpacing.cardGap }) {
      this.buildConnectionsBentoCard()
      this.buildAppProxyBentoCard()
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
  }

  build() {
    Column() {
      Row() {
        Row() {
          Text('首页')
            .fontSize(ThemeFont.appTitle)
            .fontWeight(FontWeight.Bold)
            .fontColor(ThemeColors.textPrimary)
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

      if (this.profiles.length === 0 && !this.hasObservableSession()) {
        ProfileEmptyState({
          widthBp: this.widthBp,
          icon: $r('sys.symbol.house'),
          errorText: this.profileErrorText,
          addId: 'home-add-sub-btn',
          importId: 'home-import-local-btn',
          onOpenAddProfile: this.onOpenAddProfile,
          onImportLocal: this.onImportLocal
        })
      } else {
        Scroll() {
          Column() {
            Column({ space: ThemeSpacing.cardGap }) {
              this.buildStatusCard()
              if (this.profiles.length === 0) {
                this.buildEmptySessionNotice()
              }
              if (this.displayProfile() !== undefined) {
                if (isMediumOrLarger(this.widthBp) && this.routingModesEnabled) {
                  Row({ space: ThemeSpacing.cardGap }) {
                    Column() {
                      this.buildControlCard()
                    }
                    .layoutWeight(1)
                    Column() {
                      this.buildProfileCard()
                    }
                    .layoutWeight(1)
                  }
                  .alignItems(VerticalAlign.Top)
                  .width('100%')
                } else {
                  if (this.routingModesEnabled) {
                    this.buildControlCard()
                  }
                  this.buildProfileCard()
                }
              }
              this.buildQuickBentoRow()
            }
            .width('100%')
            .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 4, bottom: tabBottomPadding(this.widthBp) })
          .alignItems(HorizontalAlign.Center)
        }
        .layoutWeight(1)
        .width('100%')
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
      }
    }
    .width('100%')
    .height('100%')
  }
}
