import { StructuredLatency } from '@proxypane/contract';
import { ProfileCatalog } from '../control/ProfileCatalog';
import { HomeTraffic, SessionPresentation } from '../control/SessionPresentation';
import { SegmentedControl } from './SegmentedControl';
import { ProfileEmptyState } from './ProfileEmptyState';
import { NavigationRow } from './NavigationRow';
import {
  AppProxyView, ConnectionCounts, CoreDescriptor, formatAppProxyBento, formatServiceStateLabel, isControlEnabled,
  RoutingMode, UiSessionCoordinator
} from '@proxypane/contract';
import { ProfileMeta } from '@proxypane/profile-store';
import {
  headerBottomPadding,
  headerTopPadding,
  tabHeaderMinHeight,
  isLargeBreakpoint,
  isMediumOrLarger,
  formatLatencyText, latencyColor,
  standardContentMaxWidth,
  tabBottomPadding,
  ThemeColors,
  ThemeFont,
  ThemeMotion,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';
import { formatExpireDate, formatProfileSummaryLine, formatProfileSource, formatProfileUpdate, quotaExceeded, quotaPercent, quotaUsageText } from './ProfileFormat';

const ROUTING_MODES: RoutingMode[] = ['rule', 'global', 'direct'];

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
          Text(formatProfileSource(this.profile))
            .fontSize(ThemeFont.body)
            .fontColor(ThemeColors.textSecondary)
            .layoutWeight(1)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(formatProfileUpdate(this.profile, false))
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
                  ThemeColors.statusError : ThemeColors.accentText)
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
  @State private powerHovered: boolean = false;
  @State private powerPressed: boolean = false;
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @ObjectLink session: SessionPresentation;
  @ObjectLink traffic: HomeTraffic;
  @ObjectLink catalog: ProfileCatalog;
  @Require @Prop core: CoreDescriptor;
  @Require @Prop appProxy: AppProxyView;
  @Prop counts: ConnectionCounts | undefined = undefined;
  @Prop policyGroupsCount: number = 0;
  @Prop globalExitDelay: StructuredLatency | undefined = undefined;
  controller: UiSessionCoordinator | undefined = undefined;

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
    return this.session.displayStatus === 'connected' &&
      this.session.snapshotView?.phase === 'session' &&
      this.session.snapshotView?.session.state === 'Connected';
  }

  private isSessionActive(): boolean {
    return this.session.displayStatus === 'connected' ||
      this.session.displayStatus === 'connecting' ||
      this.session.displayStatus === 'syncing';
  }

  private isTransitionBusy(): boolean {
    return this.session.connectBusy ||
      this.session.stopBusy ||
      this.session.switchingPolicy ||
      this.session.displayStatus === 'connecting' ||
      this.session.displayStatus === 'syncing' ||
      this.session.snapshotView?.session.state === 'Starting' ||
      this.session.snapshotView?.session.state === 'Stopping';
  }

  private hasObservableSession(): boolean {
    return this.isSessionConnected() ||
      this.session.stopBusy ||
      this.session.canCancel ||
      this.session.canStop ||
      this.session.displayStatus === 'syncing' ||
      this.session.displayStatus === 'connecting';
  }

  private hasBodyError(): boolean {
    return this.catalog.selected === undefined ||
      this.catalog.selected.current === null ||
      this.catalog.selected.status === 'unreadable';
  }

  private hasUrlWarning(): boolean {
    return this.catalog.selected?.status === 'url_unreadable';
  }

  private displayProfile(): ProfileMeta | undefined {
    if (this.isSessionActive()) {
      const running = this.catalog.find(this.session.runningProfileId);
      if (running) return running;
    }
    return this.catalog.selected ?? this.catalog.profiles[0];
  }

  private hasProfileMismatch(): boolean {
    const running = this.catalog.find(this.session.runningProfileId);
    return this.isSessionActive() &&
      this.catalog.selected !== undefined &&
      running !== undefined &&
      this.catalog.selected.id !== running.id;
  }

  private dotColor(): Resource {
    if (this.isSessionConnected()) {
      return ThemeColors.statusOk;
    }
    if (this.session.stopBusy || this.session.canCancel || this.session.displayStatus === 'syncing') {
      return ThemeColors.accentText;
    }
    if (this.session.canStop && !this.session.canStart) {
      return ThemeColors.statusWarn;
    }
    if (this.hasBodyError()) {
      return ThemeColors.statusError;
    }
    if ((this.session.displayStatus === 'service_ended' && this.session.serviceEndedAbnormal) ||
      this.session.homeErrorKind === 'auth_denied' || this.session.homeErrorKind === 'vpn_conflict' || this.hasUrlWarning()) {
      return ThemeColors.statusWarn;
    }
    return ThemeColors.textMuted;
  }

  private heroTitle(): string {
    if (this.isSessionConnected()) {
      return '已连接';
    }
    if (this.session.stopBusy) {
      return '正在断开…';
    }
    if (this.session.canCancel) {
      return '正在连接…';
    }
    if (this.session.displayStatus === 'syncing') {
      return '正在恢复状态…';
    }
    if (this.session.canStop && !this.session.canStart) {
      return formatServiceStateLabel(this.session.displayStatus, this.session.snapshotView);
    }
    if (this.hasBodyError()) {
      return '当前配置无法使用';
    }
    if (this.session.homeErrorKind === 'auth_denied') {
      return '未开启 VPN 权限';
    }
    if (this.session.homeErrorKind === 'vpn_conflict') {
      return '已有其他 VPN 运行';
    }
    if (this.session.displayStatus === 'service_ended' && this.session.serviceEndedAbnormal) {
      return '连接已中断';
    }
    return '未连接';
  }

  private powerLabel(): string {
    if (this.session.stopBusy) {
      return '断开中';
    }
    if (this.session.canCancel) {
      return '取消';
    }
    if (this.isSessionConnected()) {
      return '断开';
    }
    if (this.session.canStop && !this.session.canStart) {
      return '停止';
    }
    return '连接';
  }

  private isPowerBusy(): boolean {
    return this.session.stopBusy || this.session.canCancel || this.session.displayStatus === 'syncing';
  }

  private isLiveTraffic(): boolean {
    return this.isSessionConnected() && this.traffic.available;
  }

  private powerButtonId(): string {
    if (this.session.canCancel) {
      return 'cancel-btn';
    }
    if (this.isSessionConnected() || this.session.stopBusy || (this.session.canStop && !this.session.canStart)) {
      return 'disconnect-btn';
    }
    return 'connect-btn';
  }

  private powerButtonBg(): Resource {
    if (this.isSessionConnected()) {
      return ThemeColors.accentFill;
    }
    if (this.isPowerBusy() || (this.session.canStop && !this.session.canStart)) {
      return ThemeColors.tileSelectedBg;
    }
    return ThemeColors.bgSub;
  }

  private powerIconColor(): Resource {
    if (this.isSessionConnected()) {
      return ThemeColors.onAccent;
    }
    if (this.session.canStop && !this.session.canStart) {
      return ThemeColors.accentText;
    }
    return (this.session.canStart && this.core.linked) ? ThemeColors.textPrimary : ThemeColors.textMuted;
  }

  private powerButtonEnabled(): boolean {
    if (this.isSessionConnected()) {
      return this.session.canStop;
    }
    if (this.session.stopBusy) {
      return false;
    }
    if (this.session.canCancel) {
      return !this.session.stopBusy;
    }
    if (this.session.canStop && !this.session.canStart) {
      return this.session.canStop;
    }
    return this.session.canStart && this.core.linked;
  }

  private powerButtonAccessibility(): string {
    if (this.isSessionConnected()) {
      return '断开 VPN';
    }
    if (this.session.stopBusy) {
      return '正在断开';
    }
    if (this.session.canCancel) {
      return '取消连接';
    }
    if (this.session.canStop && !this.session.canStart) {
      return '停止 VPN 连接';
    }
    return '连接 VPN';
  }

  private handlePowerButtonClick(): void {
    if (this.isSessionConnected() || this.session.canCancel || (this.session.canStop && !this.session.canStart)) {
      this.controller?.runDisconnect();
      return;
    }
    this.controller?.runConnect();
  }

  private heroSubtitle(): string {
    if (this.session.stopBusy) {
      return '正在恢复系统默认网络…';
    }
    if (this.session.canCancel) {
      return '正在建立连接，点击右侧可取消';
    }
    if (this.session.displayStatus === 'syncing') {
      return '正在同步状态，点击右侧可停止';
    }
    if (this.session.canStop && !this.session.canStart) {
      return this.session.userErrorText.length > 0 ? this.session.userErrorText : '当前状态未确认，点击右侧可停止';
    }
    if (this.hasBodyError()) {
      return '配置无效或不可读取，请前往配置页检查或更换';
    }
    if (this.session.homeErrorKind === 'auth_denied') {
      return '系统授权已被拒绝，请重新连接并在弹窗中点击允许';
    }
    if (this.session.homeErrorKind === 'vpn_conflict') {
      return '请先断开其他应用的 VPN 后再试';
    }
    if (this.catalog.selected !== undefined) {
      return '点按电源按钮连接';
    }
    return '请选择一个配置后开始连接';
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
      Button({ type: ButtonType.Normal, stateEffect: false }) {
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
          .colorBlend(this.powerHovered || this.powerPressed ? ThemeColors.pressOverlay : Color.Transparent)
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
      .hoverEffect(HoverEffect.None)
      .onHover((over: boolean): void => { this.powerHovered = over; })
      .onTouch((event: TouchEvent): void => {
        if (event.type !== TouchType.Move) {
          this.powerPressed = event.type === TouchType.Down;
        }
      })
      .onClick((): void => {
        this.handlePowerButtonClick();
      })
    }
  }

  private hasUserErrorNotice(): boolean {
    return this.session.userErrorText.length > 0 &&
      (this.session.homeErrorKind.length === 0 || this.session.serviceEndedAbnormal) &&
      !this.hasBodyError();
  }

  private statusNoticeColor(): Resource {
    if (this.hasUserErrorNotice()) {
      return ThemeColors.statusError;
    }
    if (this.hasProfileMismatch() || this.hasUrlWarning() || this.session.serviceEndedAbnormal) {
      return ThemeColors.statusWarn;
    }
    return ThemeColors.statusError;
  }

  private statusNotice(): string {
    const messages: string[] = [];
    if (this.hasProfileMismatch()) {
      messages.push(`已选择「${this.catalog.selected?.name ?? ''}」，重连后生效`);
    } else if (this.session.displayStatus === 'service_ended' && this.session.serviceEndedAbnormal &&
      this.session.userErrorText.length === 0) {
      messages.push('原因未确认');
    }
    if (this.hasUserErrorNotice()) {
      messages.push(this.session.userErrorText);
    }
    if (this.hasUrlWarning() && !this.hasBodyError()) {
      messages.push('订阅链接无法读取，已保存的配置仍可用。请前往配置页修复链接');
    }
    return messages.join('\n');
  }

  @Builder
  private buildStatusDetail() {
    Row({ space: 6 }) {
      if (this.statusNotice().length > 0) {
        Text(this.statusNotice())
          .id(this.hasUserErrorNotice() ? 'error-banner' : (this.hasUrlWarning() ? 'home-url-warning-banner' : 'error-banner'))
          .fontSize(ThemeFont.alert)
          .fontColor(this.statusNoticeColor())
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: this.session.serviceEndedAbnormal || this.hasUrlWarning() || this.hasProfileMismatch() ?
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
            .onClick((): void => { this.controller?.runReconnect(); })
            .fontSize(ThemeFont.caption)
            .height(40)
            .fontColor(ThemeColors.accentText)
            .backgroundColor(ThemeColors.bgSub)
        } else if (this.session.displayStatus === 'service_ended' && this.session.serviceEndedAbnormal) {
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
        Text(this.traffic.uptimeText)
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
  private buildRate(direction: 'rx' | 'tx') {
    Column({ space: 4 }) {
      Text(direction === 'rx' ? '下行' : '上行')
        .fontSize(ThemeFont.caption)
        .fontColor(ThemeColors.textMuted)
      // Read live values here so each Text observes its own traffic updates.
      Text(this.isLiveTraffic() ? (direction === 'rx' ? this.traffic.rxRateText : this.traffic.txRateText) : '—')
        .fontSize(isMediumOrLarger(this.widthBp) ? 19 : ThemeFont.trafficRate)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.isLiveTraffic() ? ThemeColors.textPrimary : ThemeColors.textMuted)
        .fontFeature("'tnum' 1")
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(`本次 ${this.isLiveTraffic() ? (direction === 'rx' ? this.traffic.rxTotalText : this.traffic.txTotalText) : '—'}`)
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
      this.buildRate('rx')
      Divider().vertical(true).height(isMediumOrLarger(this.widthBp) ? 72 : 48).strokeWidth('1px').color(ThemeColors.divider)
      this.buildRate('tx')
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
      Text(this.catalog.error.length > 0 ? this.catalog.error : '当前没有可用配置，可先断开连接后前往配置页添加或重新导入')
        .id('home-empty-session-notice')
        .fontSize(ThemeFont.alert)
        .fontColor(this.catalog.error.length > 0 ? ThemeColors.statusError : ThemeColors.statusWarn)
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
    .backgroundColor(this.catalog.error.length > 0 ? ThemeColors.alertRedBg : ThemeColors.alertAmberBg)
    .borderRadius(ThemeRadius.card)
    .alignItems(HorizontalAlign.Start)
  }

  @Builder
  private buildControlCard() {
    Column() {
      if (isControlEnabled(this.core, 'routingModes')) {
        Column() {
          SegmentedControl({
            onCard: true,
            selected: ROUTING_MODES.indexOf(this.session.routingMode),
            options: [
              { id: 'mode-rule-btn', label: '规则', disabled: this.isTransitionBusy() },
              { id: 'mode-global-btn', label: '全局', disabled: this.isTransitionBusy() || !this.session.globalSupported() },
              { id: 'mode-direct-btn', label: '直连', disabled: this.isTransitionBusy() || !this.session.directSupported() }
            ],
            onSelect: (index: number): void => { this.onSetRoutingMode(ROUTING_MODES[index]); }
          })
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })

        if (!this.session.globalSupported()) {
          Text('当前配置无明确代理出站，不支持全局模式')
            .id('global-unsupported-hint')
            .fontSize(ThemeFont.caption)
            .fontColor(ThemeColors.statusWarn)
            .padding({ left: 16, right: 16, bottom: 10 })
            .width('100%')
        }
        if (!this.session.directSupported()) {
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

        if (this.session.routingMode === 'rule') {
          NavigationRow({
            rowId: 'home-policy-groups-row',
            label: '策略分流',
            value: `共 ${this.policyGroupsCount} 组`,
            disabled: this.isTransitionBusy(),
            onTap: (): void => { this.onOpenNodes(); }
          })
        } else if (this.session.routingMode === 'global') {
          if (this.session.globalSupported() && (this.session.activeRouting?.globalCandidates.length ?? 0) > 0) {
            Row({ space: 6 }) {
              Text('全局出口')
                .fontSize(ThemeFont.rowLabel)
                .fontColor(ThemeColors.textPrimary)
              Blank()
              Text(this.session.globalOutbound.length > 0 ? this.session.globalOutbound : '请选择全局节点')
                .fontSize(ThemeFont.rowValue)
                .fontWeight(FontWeight.Regular)
                .fontColor(this.session.globalOutbound.length > 0 ?
                  ThemeColors.textPrimary : ThemeColors.accentText)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: '50%' })
              if (this.isSessionConnected() && formatLatencyText(this.globalExitDelay).length > 0) {
                Text(formatLatencyText(this.globalExitDelay))
                  .fontSize(ThemeFont.rowValue)
                  .fontWeight(FontWeight.Regular)
                  .fontColor(latencyColor(this.globalExitDelay))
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
    return this.isSessionConnected() && isControlEnabled(this.core, 'connections') && this.counts !== undefined;
  }

  private appProxyBusy(): boolean {
    return this.appProxy.applying || this.session.busy();
  }

  private appProxyBentoModeLabel(): string {
    return formatAppProxyBento(this.appProxy.mode, this.appProxy.bundles.length).modeLabel;
  }

  private appProxyBentoListLabel(): string {
    return formatAppProxyBento(this.appProxy.mode, this.appProxy.bundles.length).listLabel;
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
          value: this.hasLiveConnections() ? `${this.counts?.active ?? 0}` : '—',
          muted: !this.hasLiveConnections()
        })
        HomeBentoKvRow({
          label: '已关闭',
          value: this.hasLiveConnections() ? `${this.counts?.closed ?? 0}` : '—',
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

        if (this.appProxy.reconnecting) {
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
    .opacity(this.appProxyBusy() ? 0.6 : 1)
    .enabled(!this.appProxyBusy())
    .hoverEffect(this.appProxyBusy() ? HoverEffect.None : HoverEffect.Highlight)
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.98 })
    .onClick((): void => {
      if (!this.appProxyBusy()) {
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

      if (this.catalog.profiles.length === 0 && !this.hasObservableSession()) {
        ProfileEmptyState({
          widthBp: this.widthBp,
          icon: $r('sys.symbol.house'),
          errorText: this.catalog.error,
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
              if (this.catalog.profiles.length === 0) {
                this.buildEmptySessionNotice()
              }
              if (this.displayProfile() !== undefined) {
                if (isMediumOrLarger(this.widthBp) && isControlEnabled(this.core, 'routingModes')) {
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
                  if (isControlEnabled(this.core, 'routingModes')) {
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
