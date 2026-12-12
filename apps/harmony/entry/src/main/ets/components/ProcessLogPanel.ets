import {
  CoreCapabilityEntry, CoreDescriptor, formatClockTime, ProcessEvent, ProcessGroup, processMessage,
  unavailableCoreDescriptor
} from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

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
  @Prop groups: ProcessGroup[] = [];
  @Prop liveKey: string = '';
  @Prop readFailed: boolean = false;
  @Prop coreDescriptor: CoreDescriptor = unavailableCoreDescriptor('not_ready');
  @State private techExpanded: boolean = false;
  @State private expanded: string[] = [];
  onRefresh: () => void = (): void => {};
  onClear: () => void = (): void => {};
  onCopyDiagnostic: () => void = (): void => {};

  aboutToAppear(): void {
    if (this.groups.length > 0) {
      this.expanded = [this.groups[0].key];
    }
  }

  private toggleGroup(key: string): void {
    this.expanded = this.expanded.includes(key) ?
      this.expanded.filter((k: string): boolean => k !== key) : this.expanded.concat([key]);
  }

  private outcome(group: ProcessGroup): string {
    // Process death can leave an established session without a terminal event.
    return group.outcome === '已连接' && group.key !== this.liveKey ? '结束未确认' : group.outcome;
  }

  private indicator(outcome: string): Resource {
    if (outcome === '已连接') {
      return ThemeColors.statusOk;
    }
    if (outcome === '连接失败' || outcome === '清理失败') {
      return ThemeColors.statusError;
    }
    if (outcome === '连接意外中断' || outcome === '断开未确认' || outcome === '失去联系') {
      return ThemeColors.statusWarn;
    }
    return ThemeColors.textMuted;
  }

  private confirmClear(): void {
    this.getUIContext().showAlertDialog({
      title: '清空进程监控日志？',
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
  private groupRow(group: ProcessGroup, index: number) {
    Column() {
      if (group.key.length > 0 && (index === 0 ||
        dateLabel(group.events[0]) !== dateLabel(this.groups[index - 1].events[0]))) {
        Text(dateLabel(group.events[0]))
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
          .width('100%')
          .padding({ top: 4, bottom: 8 })
      }
      Divider().color(ThemeColors.divider).strokeWidth('1px')
      Row({ space: 7 }) {
        Circle().width(6).height(6).fill(this.indicator(this.outcome(group)))
        Text(this.outcome(group))
          .fontSize(ThemeFont.body)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.textPrimary)
          .layoutWeight(1)
        Text(group.range).fontSize(ThemeFont.caption).fontColor(ThemeColors.textMuted)
        SymbolGlyph(this.expanded.includes(group.key) ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
          .fontSize(14)
          .fontColor([ThemeColors.textMuted])
      }
      .id('process-group-' + index)
      .width('100%')
      .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
      .accessibilityGroup(true)
      .accessibilityDescription(this.expanded.includes(group.key) ? '收起' : '展开')
      .onClick((): void => { this.toggleGroup(group.key); })

      if (this.expanded.includes(group.key)) {
        Column({ space: 12 }) {
          ForEach(group.events, (event: ProcessEvent, i: number) => {
            if ((group.key === '' && i === 0) ||
              (i > 0 && dateLabel(event) !== dateLabel(group.events[i - 1]))) {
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
      }
    }
    .width('100%')
  }

  @Builder
  private technicalInfo() {
    Column() {
      Row() {
        Text('技术信息')
          .fontSize(ThemeFont.rowLabel)
          .fontColor(ThemeColors.textPrimary)
          .fontWeight(FontWeight.Medium)
          .layoutWeight(1)
        SymbolGlyph(this.techExpanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
          .fontSize(15).fontColor([ThemeColors.textMuted])
      }
      .id('logs-tech-toggle')
      .width('100%')
      .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
      .onClick((): void => { this.techExpanded = !this.techExpanded; })

      if (this.techExpanded) {
        Divider().strokeWidth('1px').color(ThemeColors.divider)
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
        .padding({ top: 14, bottom: 16 })
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16 })
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
  }

  build() {
    Scroll() {
      Column({ space: 12 }) {
        Column() {
          Row() {
            Text('进程监控日志')
              .fontSize(ThemeFont.rowLabel)
              .fontWeight(FontWeight.Medium)
              .fontColor(ThemeColors.textPrimary)
              .layoutWeight(1)
            Button('刷新')
              .id('refresh-lifecycle-logs-btn')
              .fontSize(ThemeFont.body).fontColor(ThemeColors.accentText)
              .backgroundColor(Color.Transparent).height(44).padding({ left: 8, right: 8 })
              .onClick((): void => { this.onRefresh(); })
            Button('清空')
              .id('clear-lifecycle-logs-btn')
              .fontSize(ThemeFont.body).fontColor(ThemeColors.accentText)
              .backgroundColor(Color.Transparent).height(44).padding({ left: 8, right: 8 })
              .enabled(this.groups.length > 0 || this.readFailed)
              .onClick((): void => { this.confirmClear(); })
          }
          .width('100%')
          .constraintSize({ minHeight: 54 })
          if (this.readFailed || this.groups.length === 0) {
            Text(this.readFailed ? '读取进程记录失败' : '暂无进程记录')
              .fontSize(ThemeFont.body)
              .fontColor(this.readFailed ? ThemeColors.statusError : ThemeColors.textMuted)
              .padding({ top: 18, bottom: 32 })
          } else {
            Column() {
              ForEach(this.groups, (group: ProcessGroup, index: number) => {
                this.groupRow(group, index)
              })
            }
            .id('lifecycle-logs-text')
            .width('100%')
          }
        }
        .width('100%')
        .padding({ left: 16, right: 12, bottom: 4 })
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
        this.technicalInfo()
        Button('复制脱敏诊断报告')
          .id('copy-diag-btn')
          .fontSize(ThemeFont.button)
          .fontColor(ThemeColors.accentText)
          .backgroundColor(ThemeColors.bgCard)
          .width('100%').height(44)
          .onClick((): void => { this.onCopyDiagnostic(); })
        Text('报告不包含进程监控日志')
          .fontSize(ThemeFont.caption).fontColor(ThemeColors.textMuted)
      }
      .width('100%')
      .padding({ bottom: 4 })
    }
    .align(Alignment.Top)
    .width('100%')
    .height('100%')
    .borderRadius(ThemeRadius.card)
    .clip(true)
  }
}
