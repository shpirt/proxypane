import { SegmentedControl, SegmentOption } from './SegmentedControl';
import { formatClockTime, LogEntry } from '@proxypane/contract';
import { isMediumOrLarger, standardContentMaxWidth, ThemeColors, ThemeFont, ThemeMotion, ThemeRadius } from '../theme/ThemeTokens';

const LEVELS: string[] = ['全部', '信息', '警告', '错误'];
const FILTER_OPTIONS: SegmentOption[] = LEVELS.map((label: string, index: number): SegmentOption => {
  return { id: 'logs-filter-' + index, label: label };
});
const KEYS: string[] = ['', 'info', 'warn', 'error'];

export function visibleLogs(entries: LogEntry[], filter: number, query: string): LogEntry[] {
  const term = query.trim().toLowerCase();
  return entries.filter((entry: LogEntry): boolean =>
    (!filter || entry.level === KEYS[filter]) && entry.text.toLowerCase().includes(term));
}

export function logLevelLabel(entry: LogEntry): string {
  return LEVELS[KEYS.indexOf(entry.level)];
}

@Component
export struct LogsPage {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop @Watch('updateTail') entries: LogEntry[] = [];
  @Prop hasEntries: boolean = false;
  @Prop filter: number = 0;
  @Prop query: string = '';
  @Prop searching: boolean = false;
  @Prop split: boolean = false;
  @Prop autoPullLogs: boolean = false;
  @Prop canPullLogs: boolean = false;
  @Prop serviceEnded: boolean = false;
  @Prop failed: boolean = false;
  @Prop cleared: boolean = false;
  @Prop dropped: number = 0;
  @State private following: boolean = true;
  private streamReady: boolean = false;
  private readonly stream: Scroller = new Scroller();
  onToggleAutoPull: (isOn: boolean) => void = (): void => {};
  onPullLogs: () => void = (): void => {};
  onFilter: (level: number) => void = (): void => {};
  onSearch: (query: string) => void = (): void => {};
  @BuilderParam actions: () => void;
  @BuilderParam processPanel: () => void;

  private updateTail(): void {
    if (this.entries.length === 0) {
      this.following = true;
    } else if (this.following && this.streamReady) {
      this.stream.scrollToIndex(this.entries.length - 1, false, ScrollAlign.END);
    }
  }

  private emptyText(): string {
    if (this.hasEntries) return '没有匹配的日志';
    if (this.cleared) return '已清空当前显示';
    if (this.serviceEnded) return '本次连接没有可显示的日志';
    return this.canPullLogs ? '暂无内核日志' : '连接后可查看运行日志';
  }

  @Builder
  private filters() {
    Row({ space: 12 }) {
      Row() {
        SegmentedControl({
          selected: this.filter,
          options: FILTER_OPTIONS,
          onSelect: (index: number): void => { this.onFilter(index); }
        })
        .width('100%')
        .constraintSize({ maxWidth: isMediumOrLarger(this.widthBp) ? 500 : '100%' })
      }
      .layoutWeight(1)
      if (isMediumOrLarger(this.widthBp)) {
        this.actions()
      }
    }
    .width('100%')
    if (this.searching) {
      Search({ value: this.query, placeholder: '搜索域名、规则或错误' })
        .id('logs-search-input')
        .height(44)
        .backgroundColor(ThemeColors.bgCard)
        .onChange((value: string): void => { this.onSearch(value); })
        .transition(ThemeMotion.slideFade(-8))
    }
  }

  @Builder
  private kernelHeader() {
    Row({ space: 8 }) {
      Text('内核日志')
        .fontSize(ThemeFont.rowLabel)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.textPrimary)
      if (this.canPullLogs) {
        Blank()
        Text('自动刷新').fontSize(ThemeFont.caption).fontColor(ThemeColors.textSecondary)
        Toggle({ type: ToggleType.Switch, isOn: this.autoPullLogs })
          .id('auto-logs-toggle')
          .accessibilityText('自动刷新内核日志')
          .onChange((isOn: boolean): void => { this.onToggleAutoPull(isOn); })
      } else {
        Text(this.serviceEnded ? '已结束 · 只读' : '未连接')
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 56 })
    .padding({ left: 16, right: 12 })
    Divider().color(ThemeColors.divider).strokeWidth('1px')
  }

  @Builder
  private line(entry: LogEntry) {
    Row({ space: 8 }) {
      Text(formatClockTime(entry.tsMs, true))
        .fontSize(ThemeFont.caption)
        .fontFeature('tnum')
        .fontColor(ThemeColors.textMuted)
      Text(logLevelLabel(entry))
        .fontSize(ThemeFont.caption)
        .fontWeight(FontWeight.Medium)
        .fontColor(entry.level === 'info' ? ThemeColors.accentText :
          (entry.level === 'error' ? ThemeColors.statusError : ThemeColors.statusWarn))
      Text(entry.text)
        .fontSize(ThemeFont.body)
        .fontColor(ThemeColors.textPrimary)
        .wordBreak(WordBreak.BREAK_ALL)
        .layoutWeight(1)
    }
    .alignItems(VerticalAlign.Top)
    .width('100%')
    .padding({ top: 11, bottom: 11 })
  }

  @Builder
  private streamContent() {
    Stack({ alignContent: Alignment.Bottom }) {
      if (this.entries.length > 0) {
        List({ scroller: this.stream }) {
          ForEach(this.entries, (entry: LogEntry) => {
            ListItem() {
              this.line(entry)
            }
          }, (entry: LogEntry): string => entry.seq + '-' + entry.tsMs)
        }
        .id('logs-text')
        .width('100%').height('100%')
        .divider({ strokeWidth: '1px', color: ThemeColors.divider })
        .maintainVisibleContentPosition(true)
        .onDidScroll((offset: number, state: ScrollState): void => {
          if (offset < 0 && state !== ScrollState.Idle) {
            this.following = false;
          }
        })
        .onReachEnd((): void => { this.following = true; })
        .onDisAppear((): void => { this.streamReady = false; })
        .onAppear((): void => {
          this.streamReady = true;
          if (this.following) {
            this.stream.scrollToIndex(this.entries.length - 1, false, ScrollAlign.END);
          }
        })
        if (!this.following) {
          Button('回到最新')
            .id('logs-latest-btn')
            .height(42).margin({ bottom: 12 })
            .backgroundColor(ThemeColors.accentFill).fontColor(ThemeColors.onAccent)
            .onClick((): void => {
              this.following = true;
              this.stream.scrollEdge(Edge.Bottom);
            })
        }
      } else {
        Column({ space: 12 }) {
          Text(this.emptyText())
            .fontSize(ThemeFont.body).fontColor(ThemeColors.textMuted)
          if (this.hasEntries) {
            Button('清除筛选')
              .fontColor(ThemeColors.accentText).backgroundColor(Color.Transparent)
              .onClick((): void => {
                this.onFilter(0);
                this.onSearch('');
              })
          }
        }
        .id('logs-empty')
        .width('100%').height('100%')
        .padding({ top: 44 })
      }
      if (this.failed && this.canPullLogs) {
        Button('读取失败，点按刷新')
          .id('logs-retry-btn')
          .fontColor(ThemeColors.statusError).backgroundColor(ThemeColors.alertRedBg)
          .margin({ bottom: 12 })
          .onClick((): void => { this.onPullLogs(); })
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding({ left: 12, right: 12 })
  }

  build() {
    Column() {
      Column({ space: 12 }) {
        this.filters()
        Row({ space: this.widthBp >= WidthBreakpoint.WIDTH_LG ? 16 : 12 }) {
          Column() {
            this.kernelHeader()
            if (this.dropped > 0) {
              Text('内核已丢弃 ' + this.dropped + ' 条较早日志')
                .fontSize(ThemeFont.caption).fontColor(ThemeColors.textMuted).padding(6)
            }
            this.streamContent()
          }
          .layoutWeight(this.split && isMediumOrLarger(this.widthBp) ? 61 : 1)
          .height('100%')
          .borderRadius(ThemeRadius.card)
          .backgroundColor(ThemeColors.bgCard)
          .clip(true)

          if (this.split && isMediumOrLarger(this.widthBp)) {
            Column() {
              this.processPanel()
            }
            .layoutWeight(this.widthBp >= WidthBreakpoint.WIDTH_LG ? 39 : 54)
            .height('100%')
            .transition(TransitionEffect.OPACITY.combine(TransitionEffect.translate({ x: 12 }))
              .animation({ duration: 180, curve: Curve.EaseOut }))
          }
        }
        .width('100%')
        .layoutWeight(1)
        .alignItems(VerticalAlign.Top)
      }
      .width('100%')
      .height('100%')
      .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
    }
    .width('100%').height('100%')
    .padding({ bottom: 16 })
  }
}
