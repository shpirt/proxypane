import { LengthMetrics } from '@kit.ArkUI';
import { tr, StructuredLatency } from '@proxypane/contract';
import { ProfileQuotaLabels } from './ProfileQuotaLabels';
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
  pageCardGap,
  pageSidePadding,
  tabBottomPadding,
  ThemeColors,
  ThemeFont,
  ThemeMotion,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';
import { formatProfileSummaryLine, formatProfileSource, formatProfileUpdate, quotaExceeded, quotaPercent } from './ProfileFormat';

const ROUTING_MODES: RoutingMode[] = ['rule', 'global', 'direct'];
const LARGE_CARD_INSET: number = 24;

function controlCardPadding(widthBp: WidthBreakpoint): Padding {
  // Rows already include the standard card inset.
  const extra = isLargeBreakpoint(widthBp) ? LARGE_CARD_INSET - ThemeSpacing.cardPadding : 0;
  return { left: extra, right: extra };
}

@Component
struct HomeProfileSection {
  @Require @Prop profile: ProfileMeta;
  @Prop disabled: boolean = false;
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  onOpen: () => void = (): void => {};

  build() {
    Column() {
      NavigationRow({
        minHeight: isMediumOrLarger(this.widthBp) && this.profile.quota === null ? 74 : ThemeSpacing.rowMinHeight,
        rowId: 'home-profile-row',
        label: tr('current_profile'),
        value: this.profile.name,
        disabled: this.disabled,
        onTap: (): void => { this.onOpen(); }
      })

      if (isMediumOrLarger(this.widthBp) && this.profile.quota === null) {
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
      } else if (isMediumOrLarger(this.widthBp)) {
        Text(formatProfileSummaryLine(this.profile))
          .fontSize(ThemeFont.body)
          .fontColor(ThemeColors.textMuted)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 12 })
      }

      if (this.profile.quota !== null) {
        Column({ space: isLargeBreakpoint(this.widthBp) ? 10 : 6 }) {
          ProfileQuotaLabels({ quota: this.profile.quota })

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
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 0, bottom: 14 })
      }
    }
    .width('100%')
    .padding(controlCardPadding(this.widthBp))
    .constraintSize({
      minHeight: isLargeBreakpoint(this.widthBp) ? 168 :
        (isMediumOrLarger(this.widthBp) && this.profile.quota !== null ? 150 : 0)
    })
    .justifyContent(FlexAlign.Center)
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
  }
}

@Component
struct HomeBentoFact {
  @Prop label: string = '';
  @Prop value: string = '';
  @Prop muted: boolean = false;
  @Prop wide: boolean = false;

  build() {
    Flex({
      direction: this.wide ? FlexDirection.Column : FlexDirection.Row,
      alignItems: this.wide ? ItemAlign.Start : ItemAlign.Center,
      space: { main: LengthMetrics.vp(6) }
    }) {
      Text(this.label)
        .fontSize(this.wide ? ThemeFont.body : 12.5)
        .fontColor(ThemeColors.textMuted)
      Text(this.value)
        .fontSize(this.wide ? ThemeFont.rowLabel : ThemeFont.body)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.muted ? ThemeColors.textMuted : ThemeColors.textPrimary)
        .fontFeature("'tnum' 1")
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .textAlign(this.wide ? TextAlign.Start : TextAlign.End)
        .layoutWeight(this.wide ? 0 : 1)
    }
    .layoutWeight(this.wide ? 1 : 0)
  }
}

@Component
export struct HomeTab {
  @Prop fontScale: number = 1;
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
      return tr('connected');
    }
    if (this.session.stopBusy) {
      return tr('disconnecting_progress');
    }
    if (this.session.canCancel) {
      return tr('connecting');
    }
    if (this.session.displayStatus === 'syncing') {
      return tr('restoring_status');
    }
    if (this.session.canStop && !this.session.canStart) {
      return formatServiceStateLabel(this.session.displayStatus, this.session.snapshotView);
    }
    if (this.hasBodyError()) {
      return tr('profile_unavailable');
    }
    if (this.session.homeErrorKind === 'auth_denied') {
      return tr('vpn_permission_required');
    }
    if (this.session.homeErrorKind === 'vpn_conflict') {
      return tr('another_vpn_is_running');
    }
    if (this.session.displayStatus === 'service_ended' && this.session.serviceEndedAbnormal) {
      return tr('connection_interrupted');
    }
    return tr('disconnected');
  }

  private powerLabel(): string {
    if (this.session.stopBusy) {
      return tr('disconnecting_short');
    }
    if (this.session.canCancel) {
      return tr('cancel');
    }
    if (this.isSessionConnected()) {
      return tr('disconnect');
    }
    if (this.session.canStop && !this.session.canStart) {
      return tr('stop');
    }
    return tr('connect');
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
    if (!this.session.canStart || !this.core.linked) return ThemeColors.textMuted;
    return isLargeBreakpoint(this.widthBp) ? ThemeColors.accentText : ThemeColors.textPrimary;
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
      return tr('disconnect_vpn');
    }
    if (this.session.stopBusy) {
      return tr('disconnecting');
    }
    if (this.session.canCancel) {
      return tr('cancel_connection');
    }
    if (this.session.canStop && !this.session.canStart) {
      return tr('stop_vpn_connection');
    }
    return tr('connect_vpn');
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
      return tr('restoring_the_default_network');
    }
    if (this.session.canCancel) {
      return tr('connecting_cancel_hint');
    }
    if (this.session.displayStatus === 'syncing') {
      return tr('syncing_stop_hint');
    }
    if (this.session.canStop && !this.session.canStart) {
      return this.session.userErrorText.length > 0 ? this.session.userErrorText : tr('unknown_stop_hint');
    }
    if (this.hasBodyError()) {
      return tr('invalid_profile_hint');
    }
    if (this.session.homeErrorKind === 'auth_denied') {
      return tr('vpn_permission_hint');
    }
    if (this.session.homeErrorKind === 'vpn_conflict') {
      return tr('disconnect_the_other_vpn_first');
    }
    if (this.catalog.selected !== undefined) {
      return tr('tap_the_power_button_to_connect');
    }
    return tr('select_a_profile_to_connect');
  }

  @Builder
  private buildHeroActionButton() {
    if (this.hasBodyError() && !this.hasObservableSession()) {
      Button(tr('go_to_profiles'))
        .id('home-goto-profiles-btn')
        .height(ThemeSpacing.touchMinHeight)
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
                .fontSize(isLargeBreakpoint(this.widthBp) ? 36 : (isMediumOrLarger(this.widthBp) ? 28 : 23))
                .fontColor([this.powerIconColor()])
            }
          }
          .width(isLargeBreakpoint(this.widthBp) ? 76 : (isMediumOrLarger(this.widthBp) ? 52 : 46))
          .aspectRatio(1)
          .borderRadius(ThemeRadius.pill)
          .backgroundColor(this.powerButtonBg())
          .colorBlend(this.powerHovered || this.powerPressed ? ThemeColors.pressOverlay : Color.Transparent)
          .animation(ThemeMotion.colorFast())

          Text(this.powerLabel())
            .maxLines(1)
            .minFontSize(11)
            .fontSize(13)
            .fontColor(ThemeColors.textSecondary)
        }
      }
      .backgroundColor(Color.Transparent)
      .padding(0)
      .constraintSize({ minHeight: isLargeBreakpoint(this.widthBp) ? 104 : 80, minWidth: 64, maxWidth: 88 })
      .id(this.powerButtonId())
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
      messages.push(tr('profile_reconnect', [String(this.catalog.selected?.name ?? '')]));
    } else if (this.session.displayStatus === 'service_ended' && this.session.serviceEndedAbnormal &&
      this.session.userErrorText.length === 0) {
      messages.push(tr('cause_unknown'));
    }
    if (this.hasUserErrorNotice()) {
      messages.push(this.session.userErrorText);
    }
    if (this.hasUrlWarning() && !this.hasBodyError()) {
      messages.push(tr('subscription_repair_hint'));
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
          .layoutWeight(1)
          .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })
          .accessibilityDescription(tr('tap_for_details'))
          .onClick((): void => {
            this.getUIContext().showAlertDialog({
              message: this.statusNotice(),
              confirm: { value: tr('got_it'), action: (): void => {} }
            });
          })
        if (this.hasProfileMismatch()) {
          Button(tr('reconnect_now'))
            .id('home-reconnect-btn')
            .enabled(!this.isTransitionBusy())
            .onClick((): void => { this.controller?.runReconnect(); })
            .fontSize(ThemeFont.caption)
            .height(ThemeSpacing.touchMinHeight)
            .fontColor(ThemeColors.accentText)
            .backgroundColor(ThemeColors.bgSub)
        } else if (this.session.displayStatus === 'service_ended' && this.session.serviceEndedAbnormal) {
          Button(tr('view_logs'), { type: ButtonType.Normal })
            .id('home-view-logs-btn')
            .padding({ left: 3, right: 3 })
            .fontSize(ThemeFont.body)
            .fontWeight(FontWeight.Regular)
            .height(44)
            .fontColor(ThemeColors.accentText)
            .backgroundColor(Color.Transparent)
            .onClick((): void => { this.onOpenLogs(); })
        } else if (this.hasUrlWarning()) {
          Button(tr('go_to_profiles'))
            .id('home-url-warning-btn')
            .fontSize(ThemeFont.caption)
            .height(ThemeSpacing.touchMinHeight)
            .fontColor(ThemeColors.accentText)
            .backgroundColor(ThemeColors.bgSub)
            .onClick((): void => { this.onOpenProfiles(); })
        }
      } else if (this.isSessionConnected()) {
        Text(tr('connected_for'))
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
    .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })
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
            .maxLines(isMediumOrLarger(this.widthBp) ? 2 : 1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
            .fontSize(isLargeBreakpoint(this.widthBp) ? ThemeFont.appTitle : ThemeFont.heroTitle)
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
      Text(direction === 'rx' ? tr('download') : tr('upload'))
        .fontSize(ThemeFont.caption)
        .fontColor(ThemeColors.textMuted)
      // Read live values here so each Text observes its own traffic updates.
      Text(this.isLiveTraffic() ? (direction === 'rx' ? this.traffic.rxRateText : this.traffic.txRateText) : '—')
        .fontSize(isLargeBreakpoint(this.widthBp) ? 24 : (isMediumOrLarger(this.widthBp) ? 19 : ThemeFont.trafficRate))
        .minFontSize(ThemeFont.trafficRate)
        .fontWeight(FontWeight.Medium)
        .fontColor(this.isLiveTraffic() ? ThemeColors.textPrimary : ThemeColors.textMuted)
        .fontFeature("'tnum' 1")
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
      Text(tr('session_bytes', [String(this.isLiveTraffic() ? (direction === 'rx' ? this.traffic.rxTotalText : this.traffic.txTotalText) : '—')]))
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
    Row({ space: isLargeBreakpoint(this.widthBp) ? LARGE_CARD_INSET : 12 }) {
      this.buildRate('rx')
      Divider().vertical(true).height(isMediumOrLarger(this.widthBp) ? 72 : 48).strokeWidth('1px').color(ThemeColors.divider)
      this.buildRate('tx')
    }
    .width('100%')
    .alignItems(VerticalAlign.Center)
  }

  private useMediumRow(): boolean {
    return this.widthBp === WidthBreakpoint.WIDTH_MD && this.fontScale < 1.2;
  }

  @Builder
  private buildStatusCard() {
    Column({ space: isLargeBreakpoint(this.widthBp) ? 20 : 13 }) {
      if (this.useMediumRow()) {
        Row({ space: ThemeSpacing.cardGap }) {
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
      } else {
        this.buildState()
        Divider().strokeWidth('1px').color(ThemeColors.divider)
        this.buildRates()
      }
    }
    .id('home-status-card')
    .width('100%')
    .layoutWeight(isLargeBreakpoint(this.widthBp) ? 1 : 0)
    .padding(isLargeBreakpoint(this.widthBp) ? LARGE_CARD_INSET : (isMediumOrLarger(this.widthBp) ? 20 : 16))
    .constraintSize({ minHeight: this.useMediumRow() ? 160 : 0 })
    .justifyContent(isLargeBreakpoint(this.widthBp) ? FlexAlign.SpaceEvenly : FlexAlign.Center)
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
  }

  @Builder
  private buildEmptySessionNotice() {
    Column({ space: 8 }) {
      Text(this.catalog.error.length > 0 ? this.catalog.error : tr('no_profile_hint'))
        .id('home-empty-session-notice')
        .fontSize(ThemeFont.alert)
        .fontColor(this.catalog.error.length > 0 ? ThemeColors.statusError : ThemeColors.statusWarn)
        .width('100%')
      Button(tr('open_profiles'))
        .id('home-empty-goto-profiles-btn')
        .height(ThemeSpacing.touchMinHeight)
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
              { id: 'mode-rule-btn', label: tr('rules'), disabled: this.isTransitionBusy() },
              { id: 'mode-global-btn', label: tr('global'), disabled: this.isTransitionBusy() || !this.session.globalSupported() },
              { id: 'mode-direct-btn', label: tr('direct'), disabled: this.isTransitionBusy() || !this.session.directSupported() }
            ],
            onSelect: (index: number): void => { this.onSetRoutingMode(ROUTING_MODES[index]); }
          })
        }
        .width('100%')
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })

        if (!this.session.globalSupported()) {
          Text(tr('global_unavailable'))
            .id('global-unsupported-hint')
            .fontSize(ThemeFont.caption)
            .fontColor(ThemeColors.statusWarn)
            .padding({ left: 16, right: 16, bottom: 10 })
            .width('100%')
        }
        if (!this.session.directSupported()) {
          Text(tr('error_direct_unsupported'))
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
            label: tr('routing'),
            value: tr('group_count', [String(this.policyGroupsCount)]),
            disabled: this.isTransitionBusy(),
            onTap: (): void => { this.onOpenNodes(); }
          })
        } else if (this.session.routingMode === 'global') {
          if (this.session.globalSupported() && (this.session.activeRouting?.globalCandidates.length ?? 0) > 0) {
            Row({ space: 6 }) {
              Text(tr('global_outbound'))
                .fontSize(ThemeFont.rowLabel)
                .fontColor(ThemeColors.textPrimary)
              Text(this.session.globalOutbound.length > 0 ? this.session.globalOutbound : tr('choose_a_global_node'))
                .fontSize(ThemeFont.rowValue)
                .fontWeight(FontWeight.Regular)
                .fontColor(this.session.globalOutbound.length > 0 ?
                  ThemeColors.textPrimary : ThemeColors.accentText)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .layoutWeight(1)
                .textAlign(TextAlign.End)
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
              Text(tr('global_outbound'))
                .fontSize(ThemeFont.rowLabel)
                .fontColor(ThemeColors.textPrimary)
              Text(tr('no_global_nodes_available'))
                .fontSize(ThemeFont.rowValue)
                .fontColor(ThemeColors.textMuted)
                .layoutWeight(1)
                .textAlign(TextAlign.End)
            }
            .width('100%')
            .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
            .padding({ left: 16, right: 16 })
            .alignItems(VerticalAlign.Center)
          }
        } else {
          Row({ space: 6 }) {
            Text(tr('direct_mode'))
              .fontSize(ThemeFont.rowLabel)
              .fontColor(ThemeColors.textPrimary)
            Blank()
            Text(tr('no_proxy'))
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
    .padding(controlCardPadding(this.widthBp))
    .constraintSize({
      minHeight: isLargeBreakpoint(this.widthBp) ? 156 :
        (isMediumOrLarger(this.widthBp) && this.displayProfile()?.quota !== null ? 150 : 0)
    })
    .justifyContent(FlexAlign.Center)
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
  }

  @Builder
  private buildProfileCard() {
    HomeProfileSection({
      profile: this.displayProfile()!,
      widthBp: this.widthBp,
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

  private bentoLayout(): FlexOptions {
    const wide = isMediumOrLarger(this.widthBp);
    // Start the second value at the same inset as the upload rate above it.
    return {
      direction: wide ? FlexDirection.Row : FlexDirection.Column,
      space: { main: LengthMetrics.vp(isLargeBreakpoint(this.widthBp) ? 2 * LARGE_CARD_INSET : (wide ? 12 : 6)) }
    };
  }

  private bentoPadding(): number {
    return isLargeBreakpoint(this.widthBp) ? LARGE_CARD_INSET : (isMediumOrLarger(this.widthBp) ? 20 : 14);
  }

  @Builder
  private buildBentoHeader(icon: Resource, title: string, loading: boolean) {
    Row({ space: isMediumOrLarger(this.widthBp) ? 7 : 4 }) {
      Row() {
        SymbolGlyph(icon)
          .fontSize(isLargeBreakpoint(this.widthBp) ? 16 : 12)
          .fontColor([ThemeColors.accentText])
      }
      .width(isLargeBreakpoint(this.widthBp) ? 30 : 24)
      .aspectRatio(1)
      .borderRadius(ThemeRadius.pill)
      .backgroundColor(ThemeColors.tileSelectedBg)
      .justifyContent(FlexAlign.Center)

      Text(title)
        .maxFontSize(isLargeBreakpoint(this.widthBp) ? 17 : ThemeFont.rowLabel)
        .minFontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.textPrimary)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)

      if (loading) {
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
  }

  @Builder
  private buildConnectionsBentoCard() {
    Column({ space: isLargeBreakpoint(this.widthBp) ? 18 : 10 }) {
      this.buildBentoHeader($r('sys.symbol.link'), tr('connection_title'), false)

      Flex(this.bentoLayout()) {
        HomeBentoFact({
          wide: isMediumOrLarger(this.widthBp),
          label: tr('active'),
          value: this.hasLiveConnections() ? `${this.counts?.active ?? 0}` : '—',
          muted: !this.hasLiveConnections()
        })
        HomeBentoFact({
          wide: isMediumOrLarger(this.widthBp),
          label: tr('closed'),
          value: this.hasLiveConnections() ? `${this.counts?.closed ?? 0}` : '—',
          muted: true
        })
      }
      .width('100%')
    }
    .id('home-connections-card')
    .layoutWeight(1)
    .padding(this.bentoPadding())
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
    Column({ space: isLargeBreakpoint(this.widthBp) ? 18 : 10 }) {
      this.buildBentoHeader($r('sys.symbol.square_grid_2x2'), tr('app_routing'), this.appProxy.reconnecting)

      Flex(this.bentoLayout()) {
        HomeBentoFact({
          wide: isMediumOrLarger(this.widthBp),
          label: tr('mode'),
          value: this.appProxyBentoModeLabel(),
          muted: false
        })
        HomeBentoFact({
          wide: isMediumOrLarger(this.widthBp),
          label: tr('list'),
          value: this.appProxyBentoListLabel(),
          muted: true
        })
      }
      .width('100%')
    }
    .id('home-app-proxy-card')
    .layoutWeight(1)
    .padding(this.bentoPadding())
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
    Row({ space: pageCardGap(this.widthBp) }) {
      this.buildConnectionsBentoCard()
      this.buildAppProxyBentoCard()
    }
    .width('100%')
    .alignItems(VerticalAlign.Top)
  }

  @Builder
  private buildControls() {
    if (this.catalog.profiles.length === 0) {
      this.buildEmptySessionNotice()
    } else if (this.useMediumRow() && isControlEnabled(this.core, 'routingModes')) {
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
      .width('100%')
      .alignItems(VerticalAlign.Top)
    } else {
      if (isControlEnabled(this.core, 'routingModes')) {
        this.buildControlCard()
      }
      this.buildProfileCard()
    }
  }

  @Builder
  private buildOverview() {
    if (isLargeBreakpoint(this.widthBp)) {
      Flex({ alignItems: ItemAlign.Stretch, space: { main: LengthMetrics.vp(pageCardGap(this.widthBp)) } }) {
        this.buildStatusCard()
        Column({ space: pageCardGap(this.widthBp) }) {
          this.buildControls()
        }
        .layoutWeight(1)
      }
      .width('100%')
    } else {
      this.buildStatusCard()
      this.buildControls()
    }
  }

  build() {
    Column() {
      Row() {
        Text(tr('home'))
          .fontSize(ThemeFont.appTitle)
          .fontWeight(FontWeight.Bold)
          .fontColor(ThemeColors.textPrimary)
      }
      .width('100%')
      .constraintSize({ minHeight: tabHeaderMinHeight(this.widthBp) })
      .padding({
        left: pageSidePadding(this.widthBp) + 2,
        right: pageSidePadding(this.widthBp),
        top: headerTopPadding(this.widthBp),
        bottom: headerBottomPadding(this.widthBp)
      })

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
          Column({ space: pageCardGap(this.widthBp) }) {
            this.buildOverview()
            this.buildQuickBentoRow()
          }
          .width('100%')
          .padding({
            left: pageSidePadding(this.widthBp),
            right: pageSidePadding(this.widthBp),
            top: 4,
            bottom: tabBottomPadding(this.widthBp)
          })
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
