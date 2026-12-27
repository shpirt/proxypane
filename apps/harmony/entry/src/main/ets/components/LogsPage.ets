import { ListSearchField } from './ListSearchField';
import { LengthMetrics, window } from '@kit.ArkUI';
import { LogEmptyState } from './LogEmptyState';
import { UpdateDelay } from './UpdateDelay';
import { ToolbarAction } from './ToolbarAction';
import { SegmentedControl, SegmentOption } from './SegmentedControl';
import { tr, formatClockTime, formatLogLevel, formatLogMessage, LogEntry, LogLevel, LogRow } from '@proxypane/contract';
import { LogListSource } from '../control/LogListSource';
import {
  isMediumOrLarger, pageCardGap, pageSidePadding, panelBackground, panelRadius, ThemeColors, ThemeFont,
  ThemeMotion, ThemeRadius, ThemeSpacing
} from '../theme/ThemeTokens';

type FilterLevel = LogLevel | 'all';
const LEVELS: FilterLevel[] = ['all', 'info', 'warn', 'error', 'debug', 'trace', 'fatal', 'panic'];
function filterOptions(): SegmentOption[] {
  return LEVELS.map((level: FilterLevel, index: number): SegmentOption => {
    return { id: 'logs-filter-' + index, label: level === 'all' ? tr('all') : formatLogLevel(level) };
  });
}
const TRACK_WIDTH = 486;
const PAGE_SIZE = 4;

function levelColor(level: LogLevel): Resource {
  if (level === 'info') return ThemeColors.accentText;
  if (level === 'warn') return ThemeColors.statusWarn;
  if (level === 'debug' || level === 'trace') return ThemeColors.textSecondary;
  return ThemeColors.statusError;
}

@ComponentV2
export struct LogsPage {
  @Env(SystemProperties.WINDOW_AVOID_AREA) avoidArea: window.UIEnvWindowAvoidAreaInfoVP;
  @Local private emptyArea: Area | undefined = undefined;
  @Param fontScale: number = 1;
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Param bottomInset: number = 0;
  @Param entries: LogRow[] = [];
  @Param hasEntries: boolean = false;
  @Param filter: FilterLevel = 'all';
  @Local private filterPage: number = 0;
  @Local private trackSpace: number = 0;

  private trackWidth(): number {
    return TRACK_WIDTH * Math.max(1, this.fontScale);
  }
  @Param query: string = '';
  // Request the tail in the same layout pass as the search field, before the viewport shrinks.
  @Param searching: boolean = false;
  @Param split: boolean = false;
  @Param autoPullLogs: boolean = false;
  @Param canPullLogs: boolean = false;
  @Param serviceEnded: boolean = false;
  @Param readFailed: boolean = false;
  @Param delayed: boolean = false;
  @Param cleared: boolean = false;
  @Local private following: boolean = true;
  private streamReady: boolean = false;
  private userScrolling: boolean = false;
  private readonly filterSwiper: SwiperController = new SwiperController();
  private readonly stream: Scroller = new Scroller();
  private readonly source: LogListSource = new LogListSource();
  @Event onToggleAutoPull: (isOn: boolean) => void = (): void => {};
  @Event onPullLogs: () => void = (): void => {};
  @Event onFilter: (level: FilterLevel) => void = (): void => {};
  @Event onSearch: (query: string) => void = (): void => {};
  @Event onClearSearch: () => void = (): void => {};
  @BuilderParam searchAction: () => void;
  @BuilderParam processPanel: () => void;

  aboutToAppear(): void {
    this.source.update(this.entries);
    this.revealFilter();
  }

  @Monitor('filter')
  private revealFilter(): void {
    this.filterPage = Math.floor(LEVELS.indexOf(this.filter) / PAGE_SIZE);
  }

  @Monitor('entries')
  private updateTail(): void {
    if (!this.source.update(this.entries)) return;
    if (this.entries.length === 0) {
      this.following = true;
    } else {
      this.alignTail();
    }
  }

  @SyncMonitor('bottomInset', 'searching')
  private alignTail(): void {
    if (this.streamReady && this.following && !this.userScrolling && this.source.totalCount() > 0) {
      this.stream.scrollToIndex(this.tailIndex(this.source.totalCount()), false, ScrollAlign.END);
    }
  }

  private loadFailed(): boolean {
    return this.readFailed && this.canPullLogs && !this.hasEntries && !this.cleared;
  }

  // Only an interrupted one-shot read has a cursor that needs a manual continuation.
  private canContinue(): boolean {
    return this.readFailed && this.canPullLogs && this.hasEntries && !this.autoPullLogs;
  }

  private tailIndex(count: number): number {
    return this.canContinue() ? count : Math.max(0, count - 1);
  }

  private emptyText(): string {
    if (this.loadFailed()) return tr(this.autoPullLogs ? 'rereading_logs' : 'could_not_read_logs');
    if (this.canContinue()) return tr('no_matching_read_logs');
    if (this.hasEntries) {
      if (this.query.trim().length > 0) return tr('no_matching_logs');
      if (this.filter !== 'all') return tr('no_logs_at_level', [String(formatLogLevel(this.filter))]);
    }
    if (this.cleared) return tr('view_cleared');
    if (this.serviceEnded) return tr('no_logs_for_this_connection');
    return this.canPullLogs ? tr('no_kernel_logs') : tr('connect_to_view_logs');
  }

  @Computed
  get compactHeight(): number | undefined {
    if (!this.emptyArea || this.entries.length > 0) return undefined;
    // The keyboard can cover part of the panel without resizing it.
    const keyboard = this.avoidArea?.keyboard.bottomRect;
    const height = Number(this.emptyArea.height);
    const visible = keyboard && keyboard.height > 0 ?
      Math.min(height, keyboard.top - Number(this.emptyArea.globalPosition.y)) : height;
    // Allow for the vertical padding, icon, gap and one line of scaled text.
    if (visible >= 28 + 24 + 48 + 14 + 24 * Math.max(1, this.fontScale)) return undefined;
    return Math.max(0, Math.floor(visible));
  }

  @Builder
  private readAction() {
    Button(tr(this.hasEntries ? 'continue_loading' : 'reload'), { buttonStyle: ButtonStyleMode.TEXTUAL })
      .id(this.hasEntries ? 'logs-continue-btn' : 'logs-retry-btn')
      .constraintSize({ minHeight: this.compactHeight === undefined ? ThemeSpacing.touchMinHeight :
        Math.min(this.compactHeight, ThemeSpacing.touchMinHeight), minWidth: 84 })
      .fontSize(ThemeFont.button)
      .fontWeight(FontWeight.Medium)
      .fontColor(ThemeColors.accentText)
      .onClick((): void => { this.onPullLogs(); })
  }

  @Builder
  private emptyStream() {
    Column() {
      Flex({
        direction: this.compactHeight === undefined ? FlexDirection.Column : FlexDirection.Row,
        space: { main: LengthMetrics.vp(10) },
        alignItems: ItemAlign.Center,
        justifyContent: this.compactHeight === undefined && !this.loadFailed() && this.query.trim().length > 0 ?
          FlexAlign.Start : FlexAlign.Center
      }) {
        LogEmptyState({
          title: this.emptyText(), textId: 'logs-empty-title', widthBp: this.widthBp,
          inline: this.compactHeight !== undefined,
          icon: this.loadFailed() || this.canContinue() ? undefined :
            (this.query.trim().length > 0 ? $r('sys.symbol.magnifyingglass') : $r('sys.symbol.doc_text'))
        })
        if ((this.loadFailed() && !this.autoPullLogs) || this.canContinue()) {
          this.readAction()
        }
      }
      .width('100%').height(this.compactHeight ?? '100%')
      .padding(this.compactHeight === undefined ?
        { left: 22, right: 22, top: this.query.trim().length > 0 ? 28 : 20, bottom: 24 } : { left: 12, right: 12 })
    }
    .id('logs-empty')
    .width('100%').height('100%')
    .onAreaChange((_old: Area, area: Area): void => { this.emptyArea = area; })
  }

  @Builder
  private levelTrack() {
    if (this.trackSpace < this.trackWidth()) {
      Row({ space: 6 }) {
        Swiper(this.filterSwiper) {
          SegmentedControl({
            selected: LEVELS.indexOf(this.filter),
            options: filterOptions().slice(0, PAGE_SIZE),
            showTrack: false,
            onSelect: (index: number): void => { this.onFilter(LEVELS[index]); }
          })
          SegmentedControl({
            selected: LEVELS.indexOf(this.filter) - PAGE_SIZE,
            options: filterOptions().slice(PAGE_SIZE),
            showTrack: false,
            onSelect: (index: number): void => { this.onFilter(LEVELS[index + PAGE_SIZE]); }
          })
        }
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
        .accessibilityText(this.filterPage === 0 ? tr('more_log_levels') : tr('common_log_levels'))
        .onClick((): void => {
          this.filterSwiper.changeIndex(this.filterPage === 0 ? 1 : 0, true);
        })
      }
      .width('100%')
    } else {
      SegmentedControl({
        selected: LEVELS.indexOf(this.filter),
        options: filterOptions(),
        onSelect: (index: number): void => { this.onFilter(LEVELS[index]); }
      })
      .width(this.trackWidth())
    }
  }

  @Builder
  private filters() {
    if (this.showLevels()) {
      Row() {
        this.levelTrack()
      }
      .id('logs-levels')
      .width('100%')
      .onAreaChange((_old: Area, area: Area): void => {
        this.trackSpace = Number(area.width);
      })
    }
    if (this.searching) {
      ListSearchField({
        idPrefix: 'logs',
        placeholder: tr('search_domains_rules_or_errors'),
        query: this.query,
        fieldColor: isMediumOrLarger(this.widthBp) ? ThemeColors.bgCanvas : ThemeColors.bgCard,
        onChangeQuery: (value: string): void => { this.onSearch(value); },
        onClear: (): void => { this.onClearSearch(); }
      })
      .width('100%')
      .transition(ThemeMotion.slideFade(-8))
    }
  }

  @Builder
  private kernelHeader() {
    Row({ space: 8 }) {
      Row() {
        Text(tr('kernel_logs'))
          .fontSize(ThemeFont.rowLabel)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.textPrimary)
        if (this.delayed) {
          UpdateDelay({ keyPrefix: 'logs' })
            .flexShrink(1)
        }
      }
      .layoutWeight(1)
      this.searchAction()
      // Reserve room for the expanded delay indicator even before a read fails.
      if (!this.split || this.widthBp >= WidthBreakpoint.WIDTH_LG) {
        Text(tr('auto_refresh')).fontSize(ThemeFont.caption).fontColor(ThemeColors.textSecondary)
      }
      Toggle({ type: ToggleType.Switch, isOn: this.canPullLogs && this.autoPullLogs })
        .id('auto-logs-toggle')
        .enabled(this.canPullLogs)
        .accessibilityText(tr('auto_refresh_kernel_logs'))
        .onChange((isOn: boolean): void => { this.onToggleAutoPull(isOn); })
    }
    .width('100%')
    .constraintSize({ minHeight: 56 })
    // The native switch track is inset by 2 vp.
    .padding({ left: ThemeSpacing.pageHorizontal, right: ThemeSpacing.pageHorizontal - 2 })
    Divider().color(ThemeColors.divider).strokeWidth('1px')
  }

  @Builder
  private line(entry: LogEntry) {
    Row({ space: isMediumOrLarger(this.widthBp) ? 12 : 8 }) {
      Text(formatClockTime(entry.tsMs, true))
        .fontSize(ThemeFont.caption)
        .fontFeature('tnum')
        .fontColor(ThemeColors.textMuted)
      Text(formatLogLevel(entry.level))
        .fontSize(ThemeFont.caption)
        .fontWeight(FontWeight.Medium)
        .fontColor(levelColor(entry.level))
        .constraintSize({ minWidth: isMediumOrLarger(this.widthBp) ? '38fp' : 0 })
      Text(formatLogMessage(entry))
        .fontSize(ThemeFont.body)
        .fontColor(ThemeColors.textPrimary)
        .wordBreak(WordBreak.BREAK_WORD)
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
      Text(tr('skipped_entries', [String(count)]))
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
      List({ scroller: this.stream, initialIndex: this.tailIndex(this.entries.length) }) {
        LazyForEach(this.source, (row: LogRow) => {
          ListItem() {
            Column() {
              if (row.missedBefore > 0) {
                this.gap(row.missedBefore)
              }
              this.line(row.entry)
            }
            .padding(isMediumOrLarger(this.widthBp) ? 0 :
              { left: ThemeSpacing.pageHorizontal, right: ThemeSpacing.pageHorizontal })
          }
        }, (row: LogRow): string => this.source.key(row))
        if (this.entries.length > 0 && this.canContinue()) {
          ListItem() {
            Row() {
              this.readAction()
            }
            .width('100%')
            .justifyContent(FlexAlign.Center)
          }
        }
      }
      .divider({ strokeWidth: '1px', color: ThemeColors.divider,
        startMargin: isMediumOrLarger(this.widthBp) ? 0 : ThemeSpacing.pageHorizontal,
        endMargin: isMediumOrLarger(this.widthBp) ? 0 : ThemeSpacing.pageHorizontal })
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
      if (this.entries.length === 0) {
        this.emptyStream()
      }
      if (this.entries.length > 0 && !this.following) {
        Button(tr('jump_to_latest'))
          .id('logs-latest-btn')
          .height(42).margin({ bottom: this.bottomInset + 12 })
          .backgroundColor(ThemeColors.accentFill).fontColor(ThemeColors.onAccent)
          .onClick((): void => {
            this.following = true;
            this.stream.scrollEdge(Edge.Bottom);
          })
      }
    }
    .width('100%')
    .layoutWeight(1)
    .padding(isMediumOrLarger(this.widthBp) ? { left: 16, right: 16 } : 0)
  }

  private showLevels(): boolean {
    return !isMediumOrLarger(this.widthBp) || this.hasEntries || this.canPullLogs || this.filter !== 'all';
  }

  build() {
    Column({ space: 4 }) {
      if (!isMediumOrLarger(this.widthBp)) {
        Column({ space: 10 }) {
          this.filters()
        }
        .width('100%')
        .padding({ left: 16, right: 16 })
      }
      Row({ space: pageCardGap(this.widthBp) }) {
        Column() {
          if (isMediumOrLarger(this.widthBp)) {
            this.kernelHeader()
          }
          if (isMediumOrLarger(this.widthBp) && (this.showLevels() || this.searching)) {
            Column({ space: 10 }) {
              this.filters()
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 12, bottom: 12 })
            Divider().color(ThemeColors.divider).strokeWidth('1px')
          }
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
          // Travel the panel's width so its leading edge tracks the resizing kernel panel.
          .transition(TransitionEffect.translate({ x: '100%' }).combine(TransitionEffect.OPACITY))
        }
      }
      .width('100%')
      .layoutWeight(1)
      .alignItems(VerticalAlign.Top)
      .clip(isMediumOrLarger(this.widthBp))
    }
    .width('100%')
    .height('100%')
    .padding(isMediumOrLarger(this.widthBp) ? {
      left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp), bottom: 16
    } : 0)
  }
}
