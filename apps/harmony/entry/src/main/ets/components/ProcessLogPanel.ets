import { ToolbarAction } from './ToolbarAction';
import { UtilityHeader } from './UtilityHeader';
import { SymbolGlyphModifier } from '@kit.ArkUI';
import {
  CoreCapabilityEntry, CoreDescriptor, formatClockTime, ProcessEvent, ProcessGroup, tr,
  unavailableCoreDescriptor
} from '@proxypane/contract';
import {
  isMediumOrLarger, panelBackground, panelRadius, ThemeColors, ThemeFont, ThemeMotion, ThemeRadius, ThemeSpacing
} from '../theme/ThemeTokens';

const RECENT_ATTEMPTS = 3;

interface ProcessRow {
  group: ProcessGroup;
  index: number;
}

function revealContent(): TransitionEffect {
  return TransitionEffect.asymmetric(
    TransitionEffect.opacity(0).animation(ThemeMotion.fadeFast()), TransitionEffect.IDENTITY);
}

function dateLabel(event: ProcessEvent): string {
  const date = new Date(event.time);
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return date.getFullYear() === new Date().getFullYear() ? tr('month_day', [String(month), String(day)]) :
    tr('year_month_day', [String(date.getFullYear()), String(month), String(day)]);
}

function capabilityLabel(key: string): string {
  switch (key) {
    case 'groups': return tr('groups');
    case 'nodeSelection': return tr('node_selection');
    case 'probe': return tr('latency_tests');
    case 'traffic': return tr('traffic_statistics');
    case 'connections': return tr('active_connection_management');
    case 'networkChange': return tr('network_switching');
    case 'tunFd': return tr('virtual_interface');
    case 'egressBypass': return tr('outbound_protection');
    case 'dnsPolicy': return tr('dns_policy');
    case 'routingModes': return tr('routing_mode');
    case 'ipv6': return 'IPv6';
    default: return key.toUpperCase();
  }
}

@ComponentV2
export struct ProcessLogPanel {
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Param bottomInset: number = 0;
  @Param groups: ProcessGroup[] = [];
  @Param liveKey: string = '';
  @Param readFailed: boolean = false;
  @Param coreDescriptor: CoreDescriptor = unavailableCoreDescriptor('not_ready');
  @Local private showTechnicalInfo: boolean = false;
  @Local private showHistory: boolean = false;
  @Local private expanded: string[] = [];
  @Local private refreshAngle: number = 0;
  @Require @Param standalone: boolean;
  @Event onBack: () => void = (): void => {};
  @Event onRefresh: () => void = (): void => {};
  @Event onClear: () => void = (): void => {};

  aboutToAppear(): void {
    if (this.groups.length > 0 && this.groups[0].key) {
      this.expanded = [this.groups[0].key];
    }
  }

  private attemptCount(): number {
    const last = this.groups.length - 1;
    return last >= 0 && !this.groups[last].key ? last : this.groups.length;
  }

  private toggleGroup(key: string): void {
    this.expanded = this.expanded.includes(key) ?
      this.expanded.filter((k: string): boolean => k !== key) : this.expanded.concat([key]);
  }

  private outcome(group: ProcessGroup): string {
    // Process death can leave an established session without a terminal event.
    return group.outcome === 'connected' && group.key !== this.liveKey ? 'end_pending' : group.outcome;
  }

  private outcomeLabel(code: string): string {
    switch (code) {
      case 'stopped': return tr('disconnected_by_user');
      case 'cancelled': return tr('cancelled');
      case 'cleanup_failed': return tr('cleanup_failed');
      case 'stop_pending': return tr('disconnect_unconfirmed');
      case 'interrupted': return tr('connection_interrupted_unexpectedly');
      case 'ended': return tr('service_ended');
      case 'lost': return tr('contact_lost');
      case 'connected': return tr('connected');
      case 'attached': return tr('joined_existing_session');
      case 'failed': return tr('connection_failed');
      case 'service': return tr('app_and_service');
      case 'end_pending': return tr('end_unconfirmed');
      default: return tr('outcome_unknown');
    }
  }

  private indicator(outcome: string): Resource {
    if (outcome === 'connected') {
      return ThemeColors.statusOk;
    }
    if (outcome === 'failed' || outcome === 'cleanup_failed') {
      return ThemeColors.statusError;
    }
    if (outcome === 'interrupted' || outcome === 'stop_pending' || outcome === 'lost') {
      return ThemeColors.statusWarn;
    }
    return ThemeColors.textMuted;
  }

  private confirmClear(): void {
    this.getUIContext().showAlertDialog({
      title: tr('clear_process_prompt'),
      message: tr('clear_process_description'),
      primaryButton: { value: tr('cancel'), action: (): void => {} },
      secondaryButton: {
        value: tr('clear'),
        fontColor: ThemeColors.statusError,
        action: (): void => {
          this.onClear();
        }
      }
    });
  }

  @Builder
  private separator() {
    Divider().color(ThemeColors.divider).strokeWidth('1px')
  }

  // Pass one object literal so the persistent app/service row follows refreshed groups.
  @Builder
  private groupRow(row: ProcessRow) {
    Column() {
      if (row.group.key.length > 0 && (row.index === 0 ||
        dateLabel(row.group.events[0]) !== dateLabel(this.groups[row.index - 1].events[0]))) {
        Text(dateLabel(row.group.events[0]))
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
          .width('100%')
          .padding({ top: 4, bottom: 8 })
        this.separator()
      } else if (row.group.key.length > 0 && row.index !== RECENT_ATTEMPTS) {
        this.separator()
      }
      Row({ space: 7 }) {
        Circle().width(6).height(6).fill(this.indicator(this.outcome(row.group)))
        Text(this.outcomeLabel(this.outcome(row.group)))
          .fontSize(ThemeFont.body)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.textPrimary)
          .layoutWeight(1)
        Text(row.group.key ? row.group.range : tr('other_events')).fontSize(ThemeFont.caption).fontColor(ThemeColors.textMuted)
        SymbolGlyph($r('sys.symbol.chevron_down'))
          .fontSize(14)
          .fontColor([ThemeColors.textMuted])
          .rotate({ angle: this.expanded.includes(row.group.key) ? 180 : 0 })
          .animation(ThemeMotion.colorFast())
      }
      .id('process-group-' + row.index)
      .width('100%')
      .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
      .accessibilityGroup(true)
      .accessibilityDescription(this.expanded.includes(row.group.key) ? tr('collapse') : tr('expand'))
      .onClick((): void => { this.toggleGroup(row.group.key); })

      if (this.expanded.includes(row.group.key)) {
        Column({ space: 12 }) {
          if (row.group.partial) {
            Text(tr('missing_connection_start'))
              .fontSize(ThemeFont.caption)
              .fontColor(ThemeColors.textMuted)
          }
          ForEach(row.group.events, (event: ProcessEvent, i: number) => {
            if ((row.group.key === '' && i === 0) ||
              (i > 0 && dateLabel(event) !== dateLabel(row.group.events[i - 1]))) {
              Text(dateLabel(event))
                .fontColor(ThemeColors.textMuted)
                .fontSize(ThemeFont.caption)
                .width('100%')
            }
            Row({ space: 8 }) {
              Text(formatClockTime(event.time, true) + '.' + String(event.time % 1000).padStart(3, '0'))
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textMuted)
                .fontFeature('tnum')
              Text(event.role === 'vpn' ? 'VPN' : tr('app'))
                .fontSize(ThemeFont.caption)
                .fontColor(event.role === 'vpn' ? ThemeColors.accentText : ThemeColors.textSecondary)
                .constraintSize({ minWidth: '30fp' })
                .maxLines(1)
              Text(tr('event_' + event.kind))
                .fontSize(ThemeFont.body)
                .fontColor(ThemeColors.textPrimary)
                .layoutWeight(1)
            }
            .width('100%')
            .alignItems(VerticalAlign.Top)
          })
        }
        .padding({ top: 2, bottom: 16 })
        .transition(revealContent())
      }
    }
    .width('100%')
  }

  @Builder
  private technicalInfo() {
    Column({ space: 14 }) {
      Text(this.coreDescriptor.linked ?
        this.coreDescriptor.coreId + ' ' + this.coreDescriptor.coreVersion + ' · ' +
        this.coreDescriptor.bridgeAbiVersion + ' · ' + this.coreDescriptor.configDialect : tr('core_not_linked'))
        .id('core-info').fontSize(ThemeFont.body).fontColor(ThemeColors.textPrimary)
      if (this.coreDescriptor.coreRevision.length > 0) {
        Text(tr('core_commit', [this.coreDescriptor.coreRevision.slice(0, 12)]))
          .fontSize(ThemeFont.caption).fontColor(ThemeColors.textMuted)
      }
      ForEach(this.coreDescriptor.capabilities, (cap: CoreCapabilityEntry) => {
        Row({ space: 12 }) {
          Column({ space: 3 }) {
            Text(capabilityLabel(cap.key)).fontSize(ThemeFont.body).fontColor(ThemeColors.textPrimary)
            if (cap.reason.length > 0) {
              Text(cap.reason).fontSize(ThemeFont.caption).fontColor(ThemeColors.textMuted)
            }
          }
          .alignItems(HorizontalAlign.Start)
          .layoutWeight(1)
          Text(cap.support === 'supported' ? tr('supported') : (cap.support === 'unverified' ? tr('unverified') : tr('unsupported')))
            .fontColor(ThemeColors.textSecondary).fontSize(ThemeFont.body)
        }
        .width('100%')
      }, (cap: CoreCapabilityEntry): string => cap.key)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 20, right: 20, top: 8, bottom: 20 })
  }

  @Builder
  private processMenu() {
    Menu() {
      MenuItem({ content: tr('technical_details'), symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.info_circle')) })
        .id('logs-tech-toggle')
        .onClick((): void => { this.showTechnicalInfo = true; })
      MenuItem({ content: tr('clear_process_logs'), symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.trash')) })
        .id('clear-lifecycle-logs-btn')
        .enabled(this.groups.length > 0 || this.readFailed)
        .onClick((): void => { this.confirmClear(); })
    }
  }

  @Builder
  private historyActions() {
    Row({ space: this.standalone ? 3 : 0 }) {
      Button({ type: ButtonType.Circle }) {
        if (this.standalone) {
          ToolbarAction({ icon: $r('sys.symbol.arrow_clockwise'), angle: this.refreshAngle })
        } else {
          SymbolGlyph($r('sys.symbol.arrow_clockwise'))
            .fontSize(18).fontColor([ThemeColors.textSecondary])
            .rotate({ angle: this.refreshAngle })
            .animation({ duration: 360, curve: Curve.EaseOut })
        }
      }
      .id('refresh-lifecycle-logs-btn')
      .width(44).height(44)
      .padding(0)
      .backgroundColor(Color.Transparent)
      .accessibilityText(tr('refresh_process_logs'))
      .onClick((): void => { this.refresh(); })
      Button({ type: ButtonType.Circle }) {
        if (this.standalone) {
          ToolbarAction({ icon: $r('sys.symbol.dot_grid_1x2') })
        } else {
          SymbolGlyph($r('sys.symbol.dot_grid_1x2'))
            .fontSize(18).fontColor([ThemeColors.textSecondary])
        }
      }
      .id('process-more-btn')
      .width(44).height(44)
      .padding(0)
      .backgroundColor(Color.Transparent)
      .accessibilityText(tr('more_process_log_actions'))
      .bindMenu(this.processMenu())
    }
  }

  private refresh(): void {
    this.refreshAngle += 360;
    this.onRefresh();
  }

  @Builder
  private panelHeader() {
    Row() {
      Text(tr('process_logs'))
        .fontSize(ThemeFont.rowLabel)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.textPrimary)
        .layoutWeight(1)
      this.historyActions()
    }
    .width('100%')
    .constraintSize({ minHeight: 56 })
    .padding({ left: 16, right: 4 })
  }

  @Builder
  private historyToggle() {
    Row({ space: 8 }) {
      Text(tr('connection_history'))
        .fontSize(ThemeFont.body).fontColor(ThemeColors.textSecondary).layoutWeight(1)
      Text(tr('more_attempts', [String(this.attemptCount() - RECENT_ATTEMPTS)]))
        .fontSize(ThemeFont.caption).fontColor(ThemeColors.textMuted)
      SymbolGlyph($r('sys.symbol.chevron_down'))
        .fontSize(14).fontColor([ThemeColors.textMuted])
        .rotate({ angle: this.showHistory ? 180 : 0 })
        .animation(ThemeMotion.colorFast())
    }
    .id('process-history-toggle')
    .width('100%')
    .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
    .accessibilityGroup(true)
    .accessibilityDescription(this.showHistory ? tr('collapse') : tr('expand'))
    .onClick((): void => { this.showHistory = !this.showHistory; })
  }

  build() {
    Column() {
      if (this.standalone) {
        UtilityHeader({ page: 'process_logs', widthBp: this.widthBp, onBack: this.onBack }) {
          this.historyActions()
        }
      } else {
        this.panelHeader()
      }
      Divider().color(ThemeColors.divider).strokeWidth('1px')
        .margin(isMediumOrLarger(this.widthBp) ? 0 : { left: ThemeSpacing.pageHorizontal, right: ThemeSpacing.pageHorizontal })
      Scroll() {
        Column() {
          if (this.readFailed || this.groups.length === 0) {
            Column({ space: 10 }) {
              Column() {
                SymbolGlyph(this.readFailed ? $r('sys.symbol.exclamationmark_triangle') : $r('sys.symbol.clock'))
                  .fontSize(22)
                  .fontColor([this.readFailed ? ThemeColors.statusError : ThemeColors.textMuted])
                  .accessibilityLevel('no')
              }
              .width(48)
              .height(48)
              .borderRadius(ThemeRadius.pill)
              .backgroundColor(this.readFailed ? ThemeColors.alertRedBg :
                (isMediumOrLarger(this.widthBp) ? ThemeColors.bgSub : ThemeColors.bgCard))
              .justifyContent(FlexAlign.Center)
              .alignItems(HorizontalAlign.Center)
              .margin({ bottom: 4 })

              Text(this.readFailed ? tr('could_not_read_process_history') : tr('no_process_events'))
                .fontSize(16)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.readFailed ? ThemeColors.statusError : ThemeColors.textPrimary)
                .textAlign(TextAlign.Center)
            }
            .width('100%')
            .padding({ top: 24, bottom: 24, left: 22, right: 22 })
            .alignItems(HorizontalAlign.Center)
          } else {
            Column() {
              ForEach(this.groups.slice(0, RECENT_ATTEMPTS), (group: ProcessGroup, index: number) => {
                if (group.key) {
                  this.groupRow({ group: group, index: index })
                }
              })
              if (this.attemptCount() > RECENT_ATTEMPTS) {
                this.separator()
                this.historyToggle()
                if (this.showHistory) {
                  // Keep the first separator outside the fading history rows.
                  this.separator()
                  Column() {
                    ForEach(this.groups.slice(RECENT_ATTEMPTS, this.attemptCount()), (group: ProcessGroup, i: number) => {
                      this.groupRow({ group: group, index: i + RECENT_ATTEMPTS })
                    })
                  }
                  .width('100%')
                  .transition(revealContent())
                }
              }
              if (this.attemptCount() < this.groups.length) {
                if (this.attemptCount() > 0) {
                  this.separator()
                }
                this.groupRow({ group: this.groups[this.attemptCount()], index: this.attemptCount() })
              }
            }
            .id('lifecycle-logs-text')
            .width('100%')
            .padding({ top: 8 })
          }
        }
        .width('100%')
        .constraintSize({ minHeight: this.readFailed || this.groups.length === 0 ? '100%' : 0 })
        .justifyContent(this.readFailed || this.groups.length === 0 ? FlexAlign.Center : FlexAlign.Start)
        .padding({ left: 16, right: 16, bottom: 8 })
      }
      .align(Alignment.Top)
      .contentEndOffset(this.bottomInset)
      .scrollBar(isMediumOrLarger(this.widthBp) ? BarState.Auto : BarState.Off)
      .width('100%')
      .layoutWeight(1)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(panelBackground(this.widthBp))
    .borderRadius(panelRadius(this.widthBp))
    .clip(true)
    .bindSheet(this.showTechnicalInfo, this.technicalInfo(), {
      title: { title: tr('technical_details') },
      height: SheetSize.FIT_CONTENT,
      preferType: SheetType.CENTER,
      dragBar: true,
      onWillDismiss: (action: DismissSheetAction): void => {
        this.showTechnicalInfo = false;
        action.dismiss();
      },
      showClose: true,
      backgroundColor: ThemeColors.bgCard
    })
  }
}
