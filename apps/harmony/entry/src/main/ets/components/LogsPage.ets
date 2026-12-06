import { CoreCapabilityEntry, CoreDescriptor, unavailableCoreDescriptor } from '@proxypane/contract';
import {
  isLargeBreakpoint,
  isMediumOrLarger,
  ThemeColors,
  ThemeFont,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';

@Component
export struct LogsPage {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop logsText: string = '';
  @Prop hasLogLines: boolean = false;
  @Prop lifecycleLogsText: string = '';
  @Prop autoPullLogs: boolean = false;
  @Prop logBusy: boolean = false;
  @Prop canPullLogs: boolean = false;
  @Prop serviceEnded: boolean = false;
  @Prop diagStatusText: string = '';
  @Prop coreDescriptor: CoreDescriptor = unavailableCoreDescriptor('not_ready');
  @State private techExpanded: boolean = false;
  onToggleAutoPull: (isOn: boolean) => void = (): void => {};
  onPullLogs: () => void = (): void => {};
  onClearLogs: () => void = (): void => {};
  onRefreshLifecycleLogs: () => void = (): void => {};
  onClearLifecycleLogs: () => void = (): void => {};
  onCopyDiagnostic: () => void = (): void => {};

  private capabilityColor(support: string): Resource {
    if (support === 'supported') {
      return ThemeColors.statusOk;
    }
    if (support === 'unverified') {
      return ThemeColors.statusWarn;
    }
    return ThemeColors.textMuted;
  }

  private coreSummaryLine(): string {
    if (!this.coreDescriptor.linked) {
      return '内核：未链接';
    }
    return `${this.coreDescriptor.coreId} ${this.coreDescriptor.coreVersion} · ABI ${this.coreDescriptor.bridgeAbiVersion} · ${this.coreDescriptor.configDialect}`;
  }

  private contentMaxWidth(): Length {
    if (isLargeBreakpoint(this.widthBp)) {
      return 960;
    }
    if (isMediumOrLarger(this.widthBp)) {
      return 720;
    }
    return '100%';
  }

  build() {
    Scroll() {
      Column() {
      Column({ space: 12 }) {
        Column({ space: 10 }) {
          Row({ space: 6 }) {
            Text('内核日志')
              .fontSize(ThemeFont.rowLabel)
              .fontWeight(FontWeight.Medium)
              .fontColor(ThemeColors.textPrimary)
              .layoutWeight(1)

            Text('自动刷新')
              .fontSize(ThemeFont.caption)
              .fontColor(ThemeColors.textMuted)

            Toggle({ type: ToggleType.Switch, isOn: this.autoPullLogs })
              .id('auto-logs-toggle')
              .accessibilityText('自动刷新日志开关')
              .onChange((isOn: boolean): void => {
                this.onToggleAutoPull(isOn);
              })

            Button('刷新')
              .id('logs-btn')
              .type(ButtonType.Normal)
              .backgroundColor(Color.Transparent)
              .fontColor(this.canPullLogs && !this.logBusy ? ThemeColors.accentText : ThemeColors.textMuted)
              .fontSize(ThemeFont.body)
              .fontWeight(FontWeight.Medium)
              .padding({ left: 8, right: 8 })
              .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })
              .enabled(!this.logBusy && this.canPullLogs)
              .accessibilityText('拉取脱敏日志')
              .onClick((): void => {
                this.onPullLogs();
              })

            Button('清空')
              .id('clear-logs-btn')
              .type(ButtonType.Normal)
              .backgroundColor(Color.Transparent)
              .fontColor(ThemeColors.accentText)
              .fontSize(ThemeFont.body)
              .fontWeight(FontWeight.Medium)
              .padding({ left: 8, right: 4 })
              .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })
              .accessibilityText('清空日志显示')
              .onClick((): void => {
                this.onClearLogs();
              })
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)

          Column() {
            if (this.hasLogLines) {
              Scroll() {
                Text(this.logsText)
                  .id('logs-text')
                  .fontSize(ThemeFont.caption)
                  .fontColor(ThemeColors.textPrimary)
                  .lineHeight(18)
                  .width('100%')
              }
              .align(Alignment.TopStart)
              .width('100%')
              .constraintSize({ minHeight: 120, maxHeight: 280 })
              .scrollBar(BarState.Auto)
              .nestedScroll({
                scrollForward: NestedScrollMode.SELF_FIRST,
                scrollBackward: NestedScrollMode.SELF_FIRST
              })
            } else if (!this.canPullLogs) {
              Text('连接开启后将在此显示运行日志')
                .id('logs-text')
                .fontSize(ThemeFont.alert)
                .fontColor(ThemeColors.textMuted)
                .textAlign(TextAlign.Center)
                .width('100%')
                .padding({ top: 18, bottom: 18 })
            } else {
              Text('日志已清空')
                .id('logs-text')
                .fontSize(ThemeFont.alert)
                .fontColor(ThemeColors.textMuted)
                .textAlign(TextAlign.Center)
                .width('100%')
                .padding({ top: 18, bottom: 18 })
            }
          }
          .width('100%')
          .padding(12)
          .backgroundColor(ThemeColors.bgSub)
          .borderRadius(ThemeRadius.control)
        }
        .width('100%')
        .padding(ThemeSpacing.cardPadding)
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)

        Column({ space: 10 }) {
          Row({ space: 6 }) {
            Text('进程监控日志')
              .fontSize(ThemeFont.rowLabel)
              .fontWeight(FontWeight.Medium)
              .fontColor(ThemeColors.textPrimary)
              .layoutWeight(1)

            Button('刷新')
              .id('refresh-lifecycle-logs-btn')
              .type(ButtonType.Normal)
              .backgroundColor(Color.Transparent)
              .fontColor(ThemeColors.accentText)
              .fontSize(ThemeFont.body)
              .fontWeight(FontWeight.Medium)
              .padding({ left: 8, right: 8 })
              .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })
              .accessibilityText('刷新进程监控日志')
              .onClick((): void => {
                this.onRefreshLifecycleLogs();
              })

            Button('清空')
              .id('clear-lifecycle-logs-btn')
              .type(ButtonType.Normal)
              .backgroundColor(Color.Transparent)
              .fontColor(ThemeColors.accentText)
              .fontSize(ThemeFont.body)
              .fontWeight(FontWeight.Medium)
              .padding({ left: 8, right: 4 })
              .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })
              .accessibilityText('清空进程监控日志')
              .onClick((): void => {
                this.onClearLifecycleLogs();
              })
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)

          Column() {
            if (this.lifecycleLogsText.length > 0) {
              Scroll() {
                Text(this.lifecycleLogsText)
                  .id('lifecycle-logs-text')
                  .fontSize(ThemeFont.caption)
                  .fontColor(ThemeColors.textPrimary)
                  .lineHeight(18)
                  .width('100%')
              }
              .align(Alignment.TopStart)
              .width('100%')
              .constraintSize({ minHeight: 100, maxHeight: 240 })
              .scrollBar(BarState.Auto)
              .nestedScroll({
                scrollForward: NestedScrollMode.SELF_FIRST,
                scrollBackward: NestedScrollMode.SELF_FIRST
              })
            } else {
              Text('暂无进程监控记录（持久化保存在本地，进程被系统回收后仍会保留）')
                .fontSize(ThemeFont.alert)
                .fontColor(ThemeColors.textMuted)
                .textAlign(TextAlign.Center)
                .width('100%')
                .padding({ top: 18, bottom: 18 })
            }
          }
          .width('100%')
          .padding(12)
          .backgroundColor(ThemeColors.bgSub)
          .borderRadius(ThemeRadius.control)
        }
        .width('100%')
        .padding(ThemeSpacing.cardPadding)
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)

        Column({ space: 10 }) {
          Text('问题反馈')
            .fontSize(ThemeFont.rowLabel)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.textPrimary)
            .width('100%')

          Text('遇到连接异常时，可复制脱敏后的运行状态与日志用于反馈（已自动隐去订阅链接与凭据）。')
            .fontSize(ThemeFont.body)
            .fontColor(ThemeColors.textMuted)
            .lineHeight(19)
            .width('100%')

          Button('复制诊断信息')
            .id('copy-diag-btn')
            .width('100%')
            .height(ThemeSpacing.touchMinHeight)
            .borderRadius(ThemeRadius.pill)
            .fontSize(ThemeFont.button)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.accentText)
            .backgroundColor(ThemeColors.bgSub)
            .accessibilityText('复制脱敏诊断报告')
            .onClick((): void => {
              this.onCopyDiagnostic();
            })

          if (this.diagStatusText.length > 0) {
            Text(this.diagStatusText)
              .id('diag-status-text')
              .fontSize(ThemeFont.caption)
              .fontColor(ThemeColors.statusOk)
              .width('100%')
          }
        }
        .width('100%')
        .padding(ThemeSpacing.cardPadding)
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
        .alignItems(HorizontalAlign.Start)

        Column() {
          Row({ space: 10 }) {
            Text('技术信息')
              .fontSize(ThemeFont.rowLabel)
              .fontColor(ThemeColors.textPrimary)
              .layoutWeight(1)

            SymbolGlyph(this.techExpanded ? $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
              .fontSize(16)
              .fontColor([ThemeColors.textMuted])
          }
          .id('logs-tech-toggle')
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 12, bottom: 12 })
          .onClick((): void => {
            this.techExpanded = !this.techExpanded;
          })

          if (this.techExpanded) {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)

            Column({ space: 10 }) {
              Text(this.coreSummaryLine())
                .id('core-info')
                .fontSize(ThemeFont.body)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.textPrimary)
                .width('100%')

              if (this.coreDescriptor.linked && this.coreDescriptor.coreRevision.length > 0) {
                Text(`提交：${this.coreDescriptor.coreRevision.slice(0, 12)}`)
                  .fontSize(ThemeFont.caption)
                  .fontColor(ThemeColors.textMuted)
                  .width('100%')
              }

              Column({ space: 8 }) {
                ForEach(this.coreDescriptor.capabilities, (cap: CoreCapabilityEntry): void => {
                  Row({ space: 10 }) {
                    Column({ space: 2 }) {
                      Text(cap.key)
                        .fontSize(ThemeFont.alert)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(ThemeColors.textPrimary)
                      Text(cap.reason)
                        .fontSize(ThemeFont.caption)
                        .fontColor(ThemeColors.textMuted)
                    }
                    .layoutWeight(1)
                    .alignItems(HorizontalAlign.Start)

                    Text(cap.support)
                      .fontSize(ThemeFont.caption)
                      .fontWeight(FontWeight.Medium)
                      .fontColor(this.capabilityColor(cap.support))
                  }
                  .width('100%')
                }, (cap: CoreCapabilityEntry): string => cap.key)
              }
              .width('100%')
            }
            .width('100%')
            .padding(16)
            .alignItems(HorizontalAlign.Start)
          }
        }
        .width('100%')
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
      }
      .width('100%')
      .constraintSize({ maxWidth: this.contentMaxWidth() })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 24 })
      .alignItems(HorizontalAlign.Center)
    }
    .align(Alignment.Top)
    .width('100%')
    .height('100%')
    .backgroundColor(ThemeColors.bgCanvas)
  }
}
