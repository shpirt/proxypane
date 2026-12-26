import { common } from '@kit.AbilityKit';
import { tr, StructuredLatency } from '@proxypane/contract';
import { ProfileQuotaSummary } from './ProfileQuotaLabels';
import { ProfileSnapshot } from '../control/ProfileCatalog';
import { HomeTraffic, SessionPresentation } from '../control/SessionPresentation';
import { SegmentedControl } from './SegmentedControl';
import { ProfileEmptyState } from './ProfileEmptyState';
import { NavigationRow, NavigationRowContent } from './NavigationRow';
import {
  AppProxyCount, AppProxyView, ConnectionCounts, CoreDescriptor, formatAppProxyBento, formatServiceStateLabel, isControlEnabled,
  RoutingMode, UiSessionCoordinator
} from '@proxypane/contract';
import { ProfileMeta } from '@proxypane/profile-store';
import {
  tabHeaderPadding,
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
import { formatProfileSummaryLine, formatProfileSource, formatProfileUpdate } from './ProfileFormat';

const ROUTING_MODES: RoutingMode[] = ['rule', 'global', 'direct'];
const QUICK_CARD_WIDTH: number = 155;
const LARGE_CARD_INSET: number = 20;

function controlCardPadding(widthBp: WidthBreakpoint): Padding {
  // Rows already include the standard card inset.
  const extra = isLargeBreakpoint(widthBp) ? LARGE_CARD_INSET - ThemeSpacing.cardPadding : 0;
  return { left: extra, right: extra };
}

@ComponentV2
struct HomeProfileSection {
  @Require @Param profile: ProfileMeta;
  @Param disabled: boolean = false;
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Event onOpen: () => void = (): void => {};

  build() {
    Column() {
      NavigationRowContent({
        minHeight: isMediumOrLarger(this.widthBp) && !isLargeBreakpoint(this.widthBp) && this.profile.quota === null ?
          74 : ThemeSpacing.rowMinHeight,
        label: tr('current_profile'),
        value: this.profile.name,
        valueColor: ThemeColors.textPrimary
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
        Column() {
          ProfileQuotaSummary({ quota: this.profile.quota, widthBp: this.widthBp })
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 0, bottom: 14 })
      }
    }
    .width('100%')
    .id('home-profile-row')
    .padding(controlCardPadding(this.widthBp))
    .constraintSize({
      minHeight: isMediumOrLarger(this.widthBp) && !isLargeBreakpoint(this.widthBp) && this.profile.quota !== null ? 150 : 0
    })
    .justifyContent(FlexAlign.Center)
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
    .accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .focusable(true)
    .enabled(!this.disabled)
    .opacity(this.disabled ? 0.6 : 1)
    .hoverEffect(this.disabled ? HoverEffect.None : HoverEffect.Highlight)
    .onClick((): void => {
      if (!this.disabled) this.onOpen();
    })
  }
}

@ComponentV2
struct HomeBentoFact {
  @Param label: string = '';
  @Param value: string = '';
  @Param muted: boolean = false;
  @Param wide: boolean = false;

  build() {
    Row({ space: 6 }) {
      Text(this.label)
        .fontSize(this.wide ? ThemeFont.body : 12.5)
        .fontColor(ThemeColors.textMuted)
      Text(this.value)
        .fontSize(this.wide ? ThemeFont.rowValue : ThemeFont.body)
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

@ComponentV2
export struct HomeTab {
  @Param fontScale: number = 1;
  @Local private quickCardWidth: number = QUICK_CARD_WIDTH;
  @Local private powerHovered: boolean = false;
  @Local private powerPressed: boolean = false;
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Require @Param session: SessionPresentation;
  @Require @Param traffic: HomeTraffic;
  @Require @Param catalog: ProfileSnapshot;
  @Require @Param core: CoreDescriptor;
  @Require @Param appProxy: AppProxyView;
  @Require @Param bundleCount: AppProxyCount;
  @Param counts: ConnectionCounts | undefined = undefined;
  @Param policyGroupsCount: number = 0;
  @Param globalExitDelay: StructuredLatency | undefined = undefined;
  @Param controller: UiSessionCoordinator | undefined = undefined;

  @Event notify: (message: string) => void = (): void => {};
  @Event onOpenLogs: () => void = (): void => {};
  @Event onOpenNodes: () => void = (): void => {};
  @Event onOpenProfiles: () => void = (): void => {};
  @Event onOpenAddProfile: () => void = (): void => {};
  @Event onImportLocal: () => void = (): void => {};
  @Event onOpenSwitchProfile: () => void = (): void => {};
  @Event onOpenGlobalExit: () => void = (): void => {};
  @Event onSetRoutingMode: (mode: RoutingMode) => void = (): void => {};
  @Event onOpenConnections: () => void = (): void => {};
  @Event onOpenAppProxy: () => void = (): void => {};

  private isSessionConnected(): boolean {
    return this.session.online();
  }

  private isTransitionBusy(): boolean {
    return this.session.showBusy() ||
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
    return this.catalog.find(this.session.runningProfileId) ?? this.catalog.selected;
  }

  private hasProfileMismatch(): boolean {
    const phase = this.session.profileSwitch?.phase;
    return phase !== 'switching' && phase !== 'reconnecting' && this.session.profileMismatch(this.catalog);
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

  private policyReady(): boolean {
    if (!this.session.switchingPolicy) return true;
    this.notify(tr('policy_update_pending'));
    return false;
  }

  private handlePowerButtonClick(): void {
    const action = this.session.powerAction(this.core.linked);
    if (action === 'stop') {
      this.controller?.runDisconnect();
      return;
    }
    if (action === 'start' && this.policyReady()) this.controller?.runConnect();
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
                .fontSize(isLargeBreakpoint(this.widthBp) ? 28 : (isMediumOrLarger(this.widthBp) ? 28 : 23))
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
            .maxLines(1)
            .minFontSize(11)
            .maxFontSize(13)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .fontColor(ThemeColors.textSecondary)
        }
      }
      .backgroundColor(Color.Transparent)
      .padding(0)
      .constraintSize({ minHeight: isLargeBreakpoint(this.widthBp) ? 84 : 80, minWidth: 64, maxWidth: 88 })
      .id(this.powerButtonId())
      .borderRadius(ThemeRadius.control)
      .enabled(this.session.powerAction(this.core.linked) !== 'disabled')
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
            .enabled(!this.isTransitionBusy() && !this.catalog.busy)
            .onClick((): void => {
              if (this.hasProfileMismatch() && !this.isTransitionBusy() && !this.catalog.busy && this.policyReady()) {
                this.controller?.runReconnect();
              }
            })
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
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1)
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
    // Reserve the same two lines for uptime, hints and actionable errors at every font scale.
    .height('40fp')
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
            .maxLines(2)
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
        .maxFontSize(isLargeBreakpoint(this.widthBp) ? 21 : (isMediumOrLarger(this.widthBp) ? 19 : ThemeFont.trafficRate))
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
    Row({ space: isLargeBreakpoint(this.widthBp) ? 20 : 12 }) {
      this.buildRate('rx')
      Divider()
        .vertical(true)
        .height(this.useMediumRow() ? 72 : (isLargeBreakpoint(this.widthBp) ? 52 : 48))
        .strokeWidth('1px')
        .color(ThemeColors.divider)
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
    Column({ space: isLargeBreakpoint(this.widthBp) ? 16 : 13 }) {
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
    .padding(isMediumOrLarger(this.widthBp) ? 20 : 16)
    .constraintSize({ minHeight: this.useMediumRow() ? 160 : 0 })
    .justifyContent(FlexAlign.Center)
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
            onSelect: (index: number): void => {
              if (this.policyReady()) this.onSetRoutingMode(ROUTING_MODES[index]);
            }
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
            onTap: (): void => { if (this.policyReady()) this.onOpenNodes(); }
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
              if (this.policyReady()) this.onOpenGlobalExit();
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
      minHeight: this.useMediumRow() && this.displayProfile()?.quota !== null ? 150 : 0
    })
    .justifyContent(FlexAlign.Center)
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
  }

  @Builder
  private buildProfileCard() {
    if (this.displayProfile()) {
      HomeProfileSection({
        profile: this.displayProfile()!,
        widthBp: this.widthBp,
        disabled: this.isTransitionBusy(),
        onOpen: (): void => { if (this.policyReady()) this.onOpenSwitchProfile(); }
      })
    } else {
      // A failed catalog read can leave a list for retry, but no confirmed selection.
      NavigationRow({
        rowId: 'home-profile-row',
        label: tr('current_profile'),
        value: tr('profile_unavailable'),
        onTap: this.onOpenProfiles
      })
    }
  }

  private hasLiveConnections(): boolean {
    return this.isSessionConnected() && isControlEnabled(this.core, 'connections') && this.counts !== undefined;
  }

  private appProxyBusy(): boolean {
    return this.appProxy.applying || this.session.showBusy();
  }

  private appProxyBentoModeLabel(): string {
    return formatAppProxyBento(this.appProxy.mode, this.bundleCount).modeLabel;
  }

  private appProxyBentoListLabel(): string {
    return formatAppProxyBento(this.appProxy.mode, this.bundleCount).listLabel;
  }

  private bentoPadding(): number {
    return isMediumOrLarger(this.widthBp) ? 16 : 14;
  }

  @Builder
  private buildBentoHeader(icon: Resource, title: string, appRouting: boolean) {
    Row({ space: isMediumOrLarger(this.widthBp) ? 7 : 4 }) {
      Row() {
        SymbolGlyph(icon)
          .fontSize(isLargeBreakpoint(this.widthBp) ? 14 : 12)
          .fontColor([ThemeColors.accentText])
      }
      .width(isLargeBreakpoint(this.widthBp) ? 28 : 24)
      .aspectRatio(1)
      .borderRadius(ThemeRadius.pill)
      .backgroundColor(ThemeColors.tileSelectedBg)
      .justifyContent(FlexAlign.Center)

      Text(title)
        .maxFontSize(isLargeBreakpoint(this.widthBp) ? 16 : ThemeFont.rowLabel)
        .minFontSize(12)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.textPrimary)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)

      if (appRouting && this.appProxy.reconnecting) {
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
    GridCol() {
      Column({ space: isMediumOrLarger(this.widthBp) ? 12 : 10 }) {
        this.buildBentoHeader($r('sys.symbol.link'), tr('connection_title'), false)

        Column({ space: isMediumOrLarger(this.widthBp) ? 8 : 6 }) {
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
      .width('100%')
    }
    .id('home-connections-card')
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
    GridCol() {
      Column({ space: isMediumOrLarger(this.widthBp) ? 12 : 10 }) {
        this.buildBentoHeader($r('sys.symbol.square_grid_2x2'), tr('app_routing'), true)

        Column({ space: isMediumOrLarger(this.widthBp) ? 8 : 6 }) {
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
      .width('100%')
    }
    .id('home-app-proxy-card')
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

  private quickCardGrid(): GridRowOptions {
    const gap = isLargeBreakpoint(this.widthBp) ? 14 : pageCardGap(this.widthBp);
    // Use the available column width, including when the overview itself is split.
    return {
      columns: { xs: 1, sm: 2 },
      breakpoints: {
        reference: BreakpointsReference.ComponentSize,
        value: [`${2 * this.quickCardWidth + gap}vp`]
      },
      gutter: { x: gap, y: pageCardGap(this.widthBp) }
    };
  }

  @Builder
  private buildQuickCards() {
    GridRow(this.quickCardGrid()) {
      this.buildConnectionsBentoCard()
      this.buildAppProxyBentoCard()
    }
    .alignItems(ItemAlign.Stretch)
    .width('100%')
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
      Row({ space: pageCardGap(this.widthBp) }) {
        Column({ space: pageCardGap(this.widthBp) }) {
          this.buildStatusCard()
          this.buildQuickCards()
        }
        .layoutWeight(1)

        Column({ space: pageCardGap(this.widthBp) }) {
          this.buildControls()
        }
        .layoutWeight(1)
      }
      .width('100%')
      .alignItems(VerticalAlign.Top)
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
          .onAreaChange((): void => {
            // The title also resizes on app-local font changes without a system configuration event.
            const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
            this.quickCardWidth = QUICK_CARD_WIDTH * (context.config.fontSizeScale ?? this.fontScale);
          })
          .fontWeight(FontWeight.Bold)
          .fontColor(ThemeColors.textPrimary)
      }
      .width('100%')
      .constraintSize({ minHeight: tabHeaderMinHeight(this.widthBp) })
      .padding(tabHeaderPadding(this.widthBp))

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
            if (!isLargeBreakpoint(this.widthBp)) {
              this.buildQuickCards()
            }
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
