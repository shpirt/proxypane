import { ToolbarAction } from './ToolbarAction';
import { UtilityHeader } from './UtilityHeader';
import { SymbolGlyphModifier } from '@kit.ArkUI';
import {
  CoreCapabilityEntry, CoreDescriptor, formatClockTime, ProcessEvent, ProcessGroup, processMessage,
  unavailableCoreDescriptor
} from '@proxypane/contract';
import {
  isMediumOrLarger, panelBackground, panelRadius, ThemeColors, ThemeFont, ThemeMotion, ThemeSpacing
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
  const year = date.getFullYear() === new Date().getFullYear() ? '' : date.getFullYear() + ' 年 ';
  return year + (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日';
}

function capabilityLabel(key: string): string {
  switch (key) {
    case 'groups': return '策略组';
    case 'nodeSelection': return '节点选择';
    case 'probe': return '节点延迟测速';
    case 'traffic': return '流量统计';
    case 'connections': return '活跃连接管理';
    case 'networkChange': return '网络切换';
    case 'tunFd': return '虚拟网卡';
    case 'egressBypass': return '出口保护';
    case 'dnsPolicy': return 'DNS 策略';
    case 'routingModes': return '路由模式';
    case 'ipv6': return 'IPv6';
    default: return key.toUpperCase();
  }
}

@Component
export struct ProcessLogPanel {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop bottomInset: number = 0;
  @Prop groups: ProcessGroup[] = [];
  @Prop liveKey: string = '';
  @Prop readFailed: boolean = false;
  @Prop coreDescriptor: CoreDescriptor = unavailableCoreDescriptor('not_ready');
  @State private showTechnicalInfo: boolean = false;
  @State private showHistory: boolean = false;
  @State private expanded: string[] = [];
  @State private refreshAngle: number = 0;
  onBack?: () => void;
  onRefresh: () => void = (): void => {};
  onClear: () => void = (): void => {};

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
      case 'stopped': return '主动断开';
      case 'cancelled': return '已取消';
      case 'cleanup_failed': return '清理失败';
      case 'stop_pending': return '断开未确认';
      case 'interrupted': return '连接意外中断';
      case 'ended': return '服务已结束';
      case 'lost': return '失去联系';
      case 'connected': return '已连接';
      case 'attached': return '接入已有会话';
      case 'failed': return '连接失败';
      case 'service': return '应用与服务';
      case 'end_pending': return '结束未确认';
      default: return '结果未确认';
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
      title: '清空进程日志？',
      message: '本地进程记录将被删除，内核日志不受影响。',
      primaryButton: { value: '取消', action: (): void => {} },
      secondaryButton: {
        value: '清空',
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
        Text(row.group.key ? row.group.range : '其他事件').fontSize(ThemeFont.caption).fontColor(ThemeColors.textMuted)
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
      .accessibilityDescription(this.expanded.includes(row.group.key) ? '收起' : '展开')
      .onClick((): void => { this.toggleGroup(row.group.key); })

      if (this.expanded.includes(row.group.key)) {
        Column({ space: 12 }) {
          if (row.group.partial) {
            Text('缺少连接起始记录')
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
              Text(formatClockTime(event.time, true))
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textMuted)
                .fontFeature('tnum')
              Text(event.role === 'vpn' ? 'VPN' : '应用')
                .fontSize(ThemeFont.caption)
                .fontColor(event.role === 'vpn' ? ThemeColors.accentText : ThemeColors.textSecondary)
                .width(30)
              Text(processMessage(event.kind))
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
        this.coreDescriptor.bridgeAbiVersion + ' · ' + this.coreDescriptor.configDialect : '内核未链接')
        .id('core-info').fontSize(ThemeFont.body).fontColor(ThemeColors.textPrimary)
      if (this.coreDescriptor.coreRevision.length > 0) {
        Text('提交 ' + this.coreDescriptor.coreRevision.slice(0, 12))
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
          Text(cap.support === 'supported' ? '支持' : (cap.support === 'unverified' ? '未验证' : '不支持'))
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
      MenuItem({ content: '技术信息', symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.info_circle')) })
        .id('logs-tech-toggle')
        .onClick((): void => { this.showTechnicalInfo = true; })
      MenuItem({ content: '清空进程日志', symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.trash')) })
        .id('clear-lifecycle-logs-btn')
        .enabled(this.groups.length > 0 || this.readFailed)
        .onClick((): void => { this.confirmClear(); })
    }
  }

  @Builder
  private historyActions() {
    Row({ space: this.onBack ? 3 : 0 }) {
      Button({ type: ButtonType.Circle }) {
        if (this.onBack) {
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
      .accessibilityText('刷新进程日志')
      .onClick((): void => { this.refresh(); })
      Button({ type: ButtonType.Circle }) {
        if (this.onBack) {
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
      .accessibilityText('进程日志更多操作')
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
      Text('进程日志')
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
      Text('历史连接记录')
        .fontSize(ThemeFont.body).fontColor(ThemeColors.textSecondary).layoutWeight(1)
      Text((this.attemptCount() - RECENT_ATTEMPTS) + ' 次')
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
    .accessibilityDescription(this.showHistory ? '收起' : '展开')
    .onClick((): void => { this.showHistory = !this.showHistory; })
  }

  build() {
    Column() {
      if (this.onBack) {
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
            Text(this.readFailed ? '读取进程记录失败' : '暂无进程记录')
              .fontSize(ThemeFont.body)
              .fontColor(this.readFailed ? ThemeColors.statusError : ThemeColors.textMuted)
              .padding({ top: 24, bottom: 24 })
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
    .bindSheet($$this.showTechnicalInfo, this.technicalInfo(), {
      title: { title: '技术信息' },
      height: SheetSize.FIT_CONTENT,
      preferType: SheetType.CENTER,
      dragBar: true,
      showClose: true,
      backgroundColor: ThemeColors.bgCard
    })
  }
}
