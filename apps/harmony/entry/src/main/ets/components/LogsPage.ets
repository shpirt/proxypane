import { ToolbarAction } from './ToolbarAction';
import { SegmentedControl, SegmentOption } from './SegmentedControl';
import { formatClockTime, formatLogLevel, formatLogMessage, LogEntry, LogLevel, LogRow } from '@proxypane/contract';
import { LogListSource, logRowKey } from '../control/LogListSource';
import {
  isMediumOrLarger, panelBackground, panelRadius, standardContentMaxWidth, ThemeColors, ThemeFont, ThemeMotion,
  ThemeRadius, ThemeSpacing
} from '../theme/ThemeTokens';

type FilterLevel = LogLevel | 'all';
const LEVELS: FilterLevel[] = ['all', 'info', 'warn', 'error', 'debug', 'trace', 'fatal', 'panic'];
const FILTER_OPTIONS: SegmentOption[] = LEVELS.map((level: FilterLevel, index: number): SegmentOption => {
  return { id: 'logs-filter-' + index, label: level === 'all' ? '全部' : formatLogLevel(level) };
});
const TRACK_WIDTH = 486;
const PAGE_SIZE = 4;
const COMMON_LEVELS = FILTER_OPTIONS.slice(0, PAGE_SIZE);
const OTHER_LEVELS = FILTER_OPTIONS.slice(PAGE_SIZE);

function levelColor(level: LogLevel): Resource {
  if (level === 'info') return ThemeColors.accentText;
  if (level === 'warn') return ThemeColors.statusWarn;
  if (level === 'debug' || level === 'trace') return ThemeColors.textSecondary;
  return ThemeColors.statusError;
}

@Component
export struct LogsPage {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop @Watch('alignTail') bottomInset: number = 0;
  @Prop @Watch('updateTail') entries: LogRow[] = [];
  @Prop hasEntries: boolean = false;
  @Prop @Watch('revealFilter') filter: FilterLevel = 'all';
  @State private filterPage: number = 0;
  @State private compactFilters: boolean = true;
  @Prop query: string = '';
  @Prop searching: boolean = false;
  @Prop split: boolean = false;
  @Prop autoPullLogs: boolean = false;
  @Prop canPullLogs: boolean = false;
  @Prop serviceEnded: boolean = false;
  @Prop failed: boolean = false;
  @Prop cleared: boolean = false;
  @State private following: boolean = true;
  private streamReady: boolean = false;
  private userScrolling: boolean = false;
  private readonly filterSwiper: SwiperController = new SwiperController();
  private readonly stream: Scroller = new Scroller();
  private readonly source: LogListSource = new LogListSource();
  onToggleAutoPull: (isOn: boolean) => void = (): void => {};
  onPullLogs: () => void = (): void => {};
  onFilter: (level: FilterLevel) => void = (): void => {};
  onSearch: (query: string) => void = (): void => {};
  @BuilderParam actions: () => void;
  @BuilderParam processPanel: () => void;

  aboutToAppear(): void {
    this.source.update(this.entries);
    this.compactFilters = !isMediumOrLarger(this.widthBp);
    this.revealFilter();
  }

  private revealFilter(): void {
    this.filterPage = Math.floor(LEVELS.indexOf(this.filter) / PAGE_SIZE);
  }

  private updateTail(): void {
    if (!this.source.update(this.entries)) return;
    if (this.entries.length === 0) {
      this.following = true;
    } else {
      this.alignTail();
    }
  }

  private alignTail(): void {
    if (this.streamReady && this.following && !this.userScrolling && this.source.totalCount() > 0) {
      this.stream.scrollToIndex(this.source.totalCount() - 1, false, ScrollAlign.END);
    }
  }

  private emptyText(): string {
    if (this.failed && this.canPullLogs) return '读取日志失败';
    if (this.hasEntries) {
      if (this.query.trim().length > 0) return '没有匹配的日志';
      if (this.filter === 'panic') return '暂无 Panic 日志';
      if (this.filter !== 'all') return '暂无' + formatLogLevel(this.filter) + '日志';
    }
    if (this.cleared) return '已清空当前显示';
    if (this.serviceEnded) return '本次连接没有可显示的日志';
    return this.canPullLogs ? '暂无内核日志' : '连接后可查看运行日志';
  }

  @Builder
  private emptyStream() {
    Column({ space: 12 }) {
      Text(this.emptyText())
        .fontSize(ThemeFont.rowValue)
        .fontColor(ThemeColors.textSecondary)
        .textAlign(TextAlign.Center)
      if (this.failed && this.canPullLogs) {
        Button('重新读取')
          .id('logs-retry-btn')
          .height(44).fontSize(ThemeFont.rowValue)
          .fontColor(ThemeColors.accentText)
          .backgroundColor(isMediumOrLarger(this.widthBp) ? ThemeColors.bgSub : ThemeColors.bgCard)
          .onClick((): void => { this.onPullLogs(); })
      }
    }
    .id('logs-empty')
    .width('100%').height('100%')
    .padding({ left: 16, right: 16, top: this.query.trim().length > 0 ? 24 : 0 })
    .justifyContent(this.query.trim().length > 0 ? FlexAlign.Start : FlexAlign.Center)
  }

  @Builder
  private levelTrack() {
    if (this.compactFilters) {
      Row({ space: 6 }) {
        Swiper(this.filterSwiper) {
          SegmentedControl({
            selected: LEVELS.indexOf(this.filter),
            options: COMMON_LEVELS,
            showTrack: false,
            onSelect: (index: number): void => { this.onFilter(LEVELS[index]); }
          })
          SegmentedControl({
            selected: LEVELS.indexOf(this.filter) - PAGE_SIZE,
            options: OTHER_LEVELS,
            showTrack: false,
            onSelect: (index: number): void => { this.onFilter(LEVELS[index + PAGE_SIZE]); }
          })
        }
        .id('logs-levels')
        .layoutWeight(1)
        .height(44)
        .index(this.filterPage)
        .loop(false)
        .indicator(false)
        .duration(220)
        .backgroundColor(ThemeColors.circleBtnBg)
        .borderRadius(ThemeRadius.pill)
        .clip(true)
        .onChange((index: number): void => { this.filterPage = index; })
        Row() {
          ToolbarAction({
            icon: this.filterPage === 0 ? $r('sys.symbol.chevron_right') : $r('sys.symbol.chevron_left'),
            iconSize: 16
          })
        }
        .id('logs-levels-page-btn')
        .width(44).height(44)
        .focusable(true)
        .accessibilityText(this.filterPage === 0 ? '更多日志级别' : '常用日志级别')
        .onClick((): void => {
          this.filterSwiper.changeIndex(this.filterPage === 0 ? 1 : 0, true);
        })
      }
      .width('100%')
    } else {
      SegmentedControl({
        selected: LEVELS.indexOf(this.filter),
        options: FILTER_OPTIONS,
        onSelect: (index: number): void => { this.onFilter(LEVELS[index]); }
      })
      .id('logs-levels')
      .width(TRACK_WIDTH)
    }
  }

  @Builder
  private filters() {
    Row({ space: 12 }) {
      Row() {
        this.levelTrack()
      }
      .layoutWeight(1)
      .onAreaChange((_old: Area, area: Area): void => {
        const compact = Number(area.width) < TRACK_WIDTH;
        if (this.compactFilters !== compact) {
          this.compactFilters = compact;
          this.revealFilter();
        }
      })
      if (isMediumOrLarger(this.widthBp)) {
        this.actions()
      }
    }
    .width('100%')
    if (this.searching) {
      Search({ value: this.query, placeholder: '搜索域名、规则或错误' })
        .id('logs-search-input')
        .cancelButton({ style: CancelButtonStyle.INPUT })
        .height(ThemeSpacing.touchMinHeight)
        .margin({ top: 0, bottom: 0 })
        .searchIcon({ size: 17, color: ThemeColors.textMuted })
        .placeholderColor(ThemeColors.textMuted)
        .fontColor(ThemeColors.textPrimary)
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
        Text(this.serviceEnded ? '连接已结束 · 只读' : '未连接')
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 56 })
    .padding({ left: 16, right: 12 })
    Divider().color(ThemeColors.divider).strokeWidth('1px')
      .margin(isMediumOrLarger(this.widthBp) ? 0 : { left: ThemeSpacing.pageHorizontal, right: ThemeSpacing.pageHorizontal })
  }

  @Builder
  private line(entry: LogEntry) {
    Row({ space: 8 }) {
      Text(formatClockTime(entry.tsMs, true))
        .fontSize(ThemeFont.caption)
        .fontFeature('tnum')
        .fontColor(ThemeColors.textMuted)
      Text(formatLogLevel(entry.level))
        .fontSize(ThemeFont.caption)
        .fontWeight(FontWeight.Medium)
        .fontColor(levelColor(entry.level))
      Text(formatLogMessage(entry))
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
  private gap(count: number) {
    Row({ space: 10 }) {
      Divider().layoutWeight(1).color(ThemeColors.divider).strokeWidth('1px')
      Text('中间有 ' + count + ' 条日志未能读取')
        .fontSize(ThemeFont.caption)
        .fontColor(ThemeColors.textMuted)
        .textAlign(TextAlign.Center)
        .flexShrink(1)
      Divider().layoutWeight(1).color(ThemeColors.divider).strokeWidth('1px')
    }
    .id('logs-gap')
    .width('100%')
    .padding({ top: 6, bottom: 6 })
  }

  @Builder
  private streamContent() {
    Stack({ alignContent: Alignment.Bottom }) {
      // Keep one list and scroller alive while a filter has no matches.
      List({ scroller: this.stream, initialIndex: Math.max(0, this.entries.length - 1) }) {
        LazyForEach(this.source, (row: LogRow, index: number) => {
          ListItem() {
            Column() {
              if (row.missedBefore > 0) {
                this.gap(row.missedBefore)
              } else if (index > 0) {
                Divider().color(ThemeColors.divider).strokeWidth('1px')
              }
              this.line(row.entry)
            }
            .padding(isMediumOrLarger(this.widthBp) ? 0 :
              { left: ThemeSpacing.pageHorizontal, right: ThemeSpacing.pageHorizontal })
          }
        }, (row: LogRow): string => logRowKey(row))
      }
      .id(this.entries.length > 0 ? 'logs-text' : 'logs-stream')
      .width('100%').height('100%')
      .contentEndOffset(this.bottomInset)
      .scrollBar(isMediumOrLarger(this.widthBp) ? BarState.Auto : BarState.Off)
      .maintainVisibleContentPosition(!this.following)
      .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: false })
      .onSizeChange((): void => { this.alignTail(); })
      // Only a user scroll can opt out of following. Resizing the search area also moves the list.
      .onWillScroll((offset: number, _state: ScrollState, source: ScrollSource): void => {
        if (offset !== 0 && (source === ScrollSource.DRAG || source === ScrollSource.FLING ||
          source === ScrollSource.OTHER_USER_INPUT || source === ScrollSource.SCROLL_BAR ||
          source === ScrollSource.SCROLL_BAR_FLING)) {
          this.userScrolling = true;
        }
      })
      .onScrollStop((): void => {
        if (!this.userScrolling) return;
        this.userScrolling = false;
        this.following = this.entries.length === 0 || this.stream.isAtEnd();
      })
      .onReachEnd((): void => { this.following = true; })
      .onDisAppear((): void => {
        this.userScrolling = false;
        this.streamReady = false;
      })
      .onAppear((): void => { this.streamReady = true; })
      if (!this.following && this.entries.length > 0) {
        Button('回到最新')
          .id('logs-latest-btn')
          .height(42).margin({ bottom: this.bottomInset + 12 })
          .backgroundColor(ThemeColors.accentFill).fontColor(ThemeColors.onAccent)
          .onClick((): void => {
            this.following = true;
            this.stream.scrollEdge(Edge.Bottom);
          })
      }
      if (this.entries.length === 0) {
        this.emptyStream()
      } else if (this.failed && this.canPullLogs) {
        Button('读取失败，点按刷新')
          .id('logs-retry-btn')
          .fontColor(ThemeColors.statusError).backgroundColor(ThemeColors.alertRedBg)
          .margin({ bottom: this.bottomInset + 12 })
          .onClick((): void => { this.onPullLogs(); })
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding(isMediumOrLarger(this.widthBp) ? { left: 12, right: 12 } : 0)
  }

  build() {
    Column() {
      Column({ space: isMediumOrLarger(this.widthBp) ? 12 : 4 }) {
        if (isMediumOrLarger(this.widthBp)) {
          this.filters()
        } else {
          Column({ space: 10 }) {
            this.filters()
          }
          .width('100%')
          .padding({ left: 16, right: 16 })
        }
        Row({ space: this.widthBp >= WidthBreakpoint.WIDTH_LG ? 16 : 12 }) {
          Column() {
            this.kernelHeader()
            this.streamContent()
          }
          .layoutWeight(this.split && isMediumOrLarger(this.widthBp) ? 61 : 1)
          .height('100%')
          .borderRadius(panelRadius(this.widthBp))
          .backgroundColor(panelBackground(this.widthBp))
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
    .padding({ bottom: isMediumOrLarger(this.widthBp) ? 16 : 0 })
  }
}
