import { BusinessError } from '@kit.BasicServicesKit';
import { ListSearchField } from './ListSearchField';
import { SegmentedControl, SegmentOption } from './SegmentedControl';
import {
  tr, ConnectionCounts,
  ConnectionRecord,
  ConnectionRowPresentation,
  ConnectionSortMode,
  ConnectionStateFilter,
  countConnections,
  filterAndSortConnections,
  isConnectionActive,
  presentConnectionRow
} from '@proxypane/contract';
import {
  isMediumOrLarger,
  pageCardGap,
  pageSidePadding,
  ThemeColors,
  ThemeFont,
  ThemeMotion,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';

@Component
struct ConnectionRowCard {
  @Prop record: ConnectionRecord = {
    id: '',
    domain: '',
    destination: '',
    source: '',
    network: 'tcp',
    ipVersion: 4,
    protocol: '',
    inbound: '',
    inboundType: '',
    rule: '',
    outbound: '',
    outboundType: '',
    chain: [],
    uploadBytes: '0',
    downloadBytes: '0',
    uploadRate: '0',
    downloadRate: '0',
    createdAtMs: 0,
    closedAtMs: null
  };
  @Prop nowMs: number = 0;
  @Prop rowIndex: number = 0;
  @Prop compact: boolean = false;
  onTap: (id: string) => void = (): void => {};

  private presentation(): ConnectionRowPresentation {
    return presentConnectionRow(this.record, this.nowMs);
  }

  @Builder
  private speedOrTime() {
    Text(this.presentation().rightTopText)
      .fontSize(this.presentation().rightTopMuted || this.compact ? 12.5 : 13.5)
      .fontWeight(this.presentation().rightTopMuted ? FontWeight.Regular : FontWeight.Medium)
      .fontColor(this.presentation().rightTopMuted ? ThemeColors.textMuted : ThemeColors.textPrimary)
      .fontFeature("'tnum' 1")
      .minFontSize(12)
      .maxFontSize(this.presentation().rightTopMuted || this.compact ? 12.5 : 13.5)
      .maxLines(1)
      .constraintSize({ maxWidth: this.compact ? '74%' : '55%' })
      .textAlign(TextAlign.End)
      .textOverflow({ overflow: TextOverflow.Ellipsis })
  }

  build() {
    Button({ type: ButtonType.Normal, stateEffect: false }) {
      Column({ space: this.compact ? 6 : 8 }) {
        Row({ space: 8 }) {
          Circle({ width: 7, height: 7 })
            .fill(isConnectionActive(this.record) ? ThemeColors.statusOk : ThemeColors.textMuted)
          Text(this.presentation().title)
            .fontSize(ThemeFont.rowLabel)
            .minFontSize(13)
            .maxFontSize(ThemeFont.rowLabel)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.textPrimary)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .ellipsisMode(EllipsisMode.CENTER)
            .layoutWeight(1)
          if (!this.compact) {
            this.speedOrTime()
          }
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)

        if (this.compact) {
          Row({ space: 8 }) {
            Text(this.presentation().metaTail)
              .fontSize(12.5)
              .fontColor(ThemeColors.textMuted)
              .layoutWeight(1)
            this.speedOrTime()
          }
          .width('100%')
        }

        Row({ space: 8 }) {
          Text() {
            Span(`${this.presentation().protocolLabel} · `)
            Span(this.presentation().outboundLabel)
              .fontColor(this.presentation().isRejected ? ThemeColors.statusError : ThemeColors.textMuted)
            if (!this.compact) {
              Span(` · ${this.presentation().metaTail}`)
            }
          }
          .fontSize(12.5)
          .fontColor(ThemeColors.textMuted)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)

          Text(this.presentation().totalsText)
            .fontSize(12.5)
            .fontColor(ThemeColors.textMuted)
            .fontFeature("'tnum' 1")
            .minFontSize(12)
            .maxFontSize(12.5)
            .maxLines(1)
            .constraintSize({ maxWidth: '60%' })
            .textAlign(TextAlign.End)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .width('100%')
        .alignItems(VerticalAlign.Center)
      }
      .width('100%')
      .constraintSize({ minHeight: 78 })
      .justifyContent(FlexAlign.Center)
      .padding({ left: 16, right: 16, top: 14, bottom: 14 })
    }
    .id(`conn-row-${this.rowIndex}`)
    .width('100%')
    .padding(0)
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
    .hoverEffect(HoverEffect.Highlight)
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.99 })
    .onClick((): void => {
      this.onTap(this.record.id);
    })
  }
}

const CONNECTION_FILTERS: ConnectionStateFilter[] = ['active', 'closed', 'all'];

@Component
struct ConnectionsEmptyCard {
  @Prop idStr: string = '';
  @Prop symbol: Resource = $r('sys.symbol.link');
  @Prop iconColor: Resource = ThemeColors.textMuted;
  @Prop iconBg: Resource = ThemeColors.bgSub;
  @Prop title: string = '';
  @Prop desc: string = '';
  @Prop btnLabel: string = '';
  @Prop primaryBtn: boolean = false;
  @Prop framed: boolean = true;
  @Prop alignTop: boolean = false;
  onAction: () => void = (): void => {};

  build() {
    Column() {
      Column({ space: 10 }) {
        Column() {
          SymbolGlyph(this.symbol)
            .fontSize(22)
            .fontColor([this.iconColor])
        }
        .width(48)
        .height(48)
        .borderRadius(ThemeRadius.pill)
        .backgroundColor(this.iconBg)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .margin({ bottom: 4 })

        Text(this.title)
          .fontSize(this.framed ? 17 : 16.5)
          .fontWeight(this.framed ? FontWeight.Bold : FontWeight.Medium)
          .fontColor(ThemeColors.textPrimary)

        Text(this.desc)
          .fontSize(ThemeFont.body)
          .fontColor(ThemeColors.textSecondary)
          .textAlign(TextAlign.Center)
          .lineHeight(20)

        if (this.btnLabel.length > 0) {
          Button(this.btnLabel)
            .id(`${this.idStr}-btn`)
            .height(38)
            .padding({ left: 20, right: 20 })
            .borderRadius(ThemeRadius.pill)
            .fontSize(ThemeFont.body)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.primaryBtn ? ThemeColors.onAccent : ThemeColors.accentText)
            .backgroundColor(this.primaryBtn ? ThemeColors.accentFill :
              (this.framed ? ThemeColors.bgSub : ThemeColors.bgCard))
            .margin({ top: 4 })
            .onClick((): void => {
              this.onAction();
            })
        }
      }
      .id(this.idStr)
      .width('100%')
      .constraintSize({ maxWidth: 480 })
      .padding(this.framed ? { top: 36, bottom: 32, left: 22, right: 22 } :
        { top: this.alignTop ? 28 : 20, bottom: 24, left: 22, right: 22 })
      .backgroundColor(this.framed ? ThemeColors.bgCard : Color.Transparent)
      .borderRadius(this.framed ? ThemeRadius.card : 0)
      .alignItems(HorizontalAlign.Center)
    }
    .layoutWeight(1)
    .width('100%')
    .padding({ left: 16, right: 16, bottom: 24 })
    .justifyContent(this.alignTop ? FlexAlign.Start : FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }
}

@Component
export struct ConnectionsPage {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop isConnected: boolean = false;
  @Prop connectionsEnabled: boolean = false;
  @Prop @Watch('indexSnapshot') connections: ConnectionRecord[] = [];
  @Prop nowMs: number = 0;
  @Prop loading: boolean = false;
  @Prop refreshFailed: boolean = false;
  @Prop hasSnapshot: boolean = false;
  @Prop busy: boolean = false;
  @Prop @Watch('filterChanged') tab: ConnectionStateFilter = 'active';
  @Prop sortMode: ConnectionSortMode = 'date';
  @Prop searchOpen: boolean = false;
  @Prop @Watch('filterChanged') searchQuery: string = '';

  onChangeTab: (tab: ConnectionStateFilter) => void = (): void => {};
  onSearchQueryChange: (q: string) => void = (): void => {};
  onClearSearch: () => void = (): void => {};
  onReload: () => void = (): void => {};
  onOpenDetail: (id: string) => void = (): void => {};
  onCloseConnection: (id: string) => void = (): void => {};
  onReturnHome: () => void = (): void => {};

  @State private latest: Map<string, ConnectionRecord> = new Map();
  @State private heldOrder: string[] = [];
  private readonly listScroller: ListScroller = new ListScroller();
  private slidingId: string = '';

  aboutToAppear(): void {
    this.indexSnapshot();
  }

  private indexSnapshot(): void {
    const next = new Map<string, ConnectionRecord>();
    this.connections.forEach((record: ConnectionRecord) => {
      next.set(record.id, record);
    });
    this.latest = next;
    const sliding = next.get(this.slidingId);
    if (this.slidingId && (!sliding || !isConnectionActive(sliding))) this.releaseSwipe();
  }

  private collapseActions(): void {
    try {
      this.listScroller.closeAllSwipeActions();
    } catch (error) {
      // Filtering can remove the list before its controller receives the collapse request.
      if ((error as BusinessError)?.code !== 100004) throw error as Error;
      this.releaseSwipe();
    }
  }

  private filterChanged(): void {
    if (!this.slidingId) return;
    this.collapseActions();
    this.releaseSwipe();
  }

  private releaseSwipe(): void {
    if (!this.slidingId) return;
    this.slidingId = '';
    this.heldOrder = [];
  }

  private swipeOffset(id: string, offset: number): void {
    if (offset === 0) {
      if (this.slidingId === id) this.releaseSwipe();
      return;
    }
    if (this.slidingId === id) return;
    const record = this.latest.get(id);
    if (!record || !isConnectionActive(record)) return;
    this.slidingId = id;
    this.heldOrder = this.filtered().map((item: ConnectionRecord): string => item.id);
  }

  // Full Repeat retains the original item for a stable key. Only its ID is reliable.
  private current(item: ConnectionRecord): ConnectionRecord {
    return this.latest.get(item.id) ?? item;
  }

  private filterOptions(): SegmentOption[] {
    const counts: ConnectionCounts = countConnections(this.connections);
    return [
      { id: 'conn-tab-active', label: tr('tab_active', [String(counts.active)]) },
      { id: 'conn-tab-closed', label: tr('tab_closed', [String(counts.closed)]) },
      { id: 'conn-tab-all', label: tr('tab_all', [String(counts.all)]) }
    ];
  }

  private filtered(): ConnectionRecord[] {
    const rows = filterAndSortConnections(this.connections, this.tab, this.searchQuery, this.sortMode);
    if (!this.heldOrder.length) return rows;
    const rank = new Map<string, number>();
    this.heldOrder.forEach((id: string, index: number) => {
      rank.set(id, index);
    });
    const last = rank.size;
    return rows.sort((a: ConnectionRecord, b: ConnectionRecord): number =>
      (rank.get(a.id) ?? last) - (rank.get(b.id) ?? last));
  }

  @Builder
  private rowCard(row: RepeatItem<ConnectionRecord>) {
    ConnectionRowCard({
      record: this.current(row.item),
      nowMs: this.nowMs,
      rowIndex: row.index,
      compact: this.widthBp === WidthBreakpoint.WIDTH_MD,
      onTap: (id: string): void => {
        this.onOpenDetail(id);
      }
    })
  }

  @Builder
  private buildSwipeDisconnect(id: string) {
    Row() {
      Button(tr('disconnect'))
        .id(`conn-swipe-close-${id}`)
        .constraintSize({ minWidth: 72 })
        .padding({ left: 12, right: 12 })
        .height('100%')
        .borderRadius(ThemeRadius.card)
        .fontSize(ThemeFont.body)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.onAccent)
        .backgroundColor(ThemeColors.statusError)
        .enabled(!this.busy)
        .onClick((): void => {
          const record = this.latest.get(id);
          this.collapseActions();
          if (record && isConnectionActive(record) && !this.busy) this.onCloseConnection(id);
        })
    }
    .height('100%')
    .padding({ left: 8 })
  }

  build() {
    Column() {
      if (!this.isConnected) {
        ConnectionsEmptyCard({
          idStr: 'conn-empty-disconnected',
          symbol: $r('sys.symbol.link'),
          iconColor: ThemeColors.textMuted,
          iconBg: ThemeColors.bgSub,
          title: tr('no_active_connections'),
          desc: tr('connect_to_view_connections'),
          btnLabel: tr('go_home'),
          primaryBtn: true,
          onAction: (): void => {
            this.onReturnHome();
          }
        })
      } else if (!this.connectionsEnabled) {
        ConnectionsEmptyCard({
          idStr: 'conn-empty-unsupported',
          symbol: $r('sys.symbol.link'),
          iconColor: ThemeColors.textMuted,
          iconBg: ThemeColors.bgSub,
          title: tr('connections_unsupported'),
          desc: tr('individual_connections_unsupported'),
          btnLabel: tr('go_home'),
          primaryBtn: true,
          onAction: (): void => {
            this.onReturnHome();
          }
        })
      } else {
        Column({ space: 10 }) {
          SegmentedControl({
            selected: CONNECTION_FILTERS.indexOf(this.tab),
            options: this.filterOptions(),
            onSelect: (index: number): void => { this.onChangeTab(CONNECTION_FILTERS[index]); }
          })
          .width('100%')
          .constraintSize({ maxWidth: isMediumOrLarger(this.widthBp) ? 340 : '100%' })

          if (this.searchOpen) {
            ListSearchField({
              idPrefix: 'conn',
              placeholder: tr('search_domains_nodes_or_rules'),
              query: this.searchQuery,
              onChangeQuery: (value: string): void => { this.onSearchQueryChange(value); },
              onClear: (): void => { this.onClearSearch(); }
            })
            .width('100%')
            .transition(ThemeMotion.slideFade(-8))
          }
        }
        .width('100%')
        .alignItems(HorizontalAlign.Start)
        .padding({ bottom: 12 })

        Stack({ alignContent: Alignment.Bottom }) {
          Column() {
            if (this.loading && this.connections.length === 0) {
              Column() {
                Column({ space: 12 }) {
                  LoadingProgress()
                    .width(32)
                    .height(32)
                    .color(ThemeColors.accentText)

                  Text(tr('syncing_connections'))
                    .fontSize(17)
                    .fontWeight(FontWeight.Bold)
                    .fontColor(ThemeColors.textPrimary)
                }
                .id('conn-loading-card')
                .width('100%')
                .constraintSize({ maxWidth: 480 })
                .padding({ top: 36, bottom: 36, left: 22, right: 22 })
                .backgroundColor(ThemeColors.bgCard)
                .borderRadius(ThemeRadius.card)
                .alignItems(HorizontalAlign.Center)
              }
              .layoutWeight(1)
              .width('100%')
              .padding({ left: 16, right: 16, bottom: 24 })
              .justifyContent(FlexAlign.Center)
              .alignItems(HorizontalAlign.Center)
            } else if (this.refreshFailed && !this.hasSnapshot) {
              ConnectionsEmptyCard({
                idStr: 'conn-error-card',
                symbol: $r('sys.symbol.exclamationmark_triangle'),
                iconColor: ThemeColors.statusError,
                iconBg: ThemeColors.alertRedBg,
                title: tr('could_not_load_connections'),
                desc: tr('try_again_later'),
                btnLabel: tr('retry'),
                primaryBtn: true,
                onAction: (): void => {
                  this.onReload();
                }
              })
            } else if (this.filtered().length === 0) {
              ConnectionsEmptyCard({
                idStr: 'conn-empty-filtered',
                symbol: this.searchQuery.trim().length > 0 ? $r('sys.symbol.magnifyingglass') : $r('sys.symbol.link'),
                iconColor: ThemeColors.textMuted,
                iconBg: ThemeColors.bgCard,
                title: this.searchQuery.trim().length > 0 ? tr('no_matching_connections') : tr('no_entries_in_this_category'),
                desc: this.searchQuery.trim().length > 0 ?
                  tr('connection_search_hint') : tr('new_requests_appear_here_automatically'),
                btnLabel: this.searchQuery.trim().length > 0 ? tr('clear_search') : '',
                primaryBtn: false,
                framed: false,
                alignTop: this.searchQuery.trim().length > 0,
                onAction: (): void => {
                  this.onClearSearch();
                }
              })
            } else {
              List({ space: 10, scroller: this.listScroller }) {
                Repeat<ConnectionRecord>(this.filtered()).each((row: RepeatItem<ConnectionRecord>) => {
                  // A retained ListItem can keep its old swipe builder after swipeAction is cleared.
                  if (isConnectionActive(this.current(row.item))) {
                    ListItem() {
                      this.rowCard(row)
                    }
                    .borderRadius(ThemeRadius.card)
                    .clip(true)
                    .swipeAction({
                      end: this.buildSwipeDisconnect(row.item.id),
                      onOffsetChange: (offset: number): void => this.swipeOffset(row.item.id, offset)
                    })
                  } else {
                    ListItem() {
                      this.rowCard(row)
                    }
                  }
                }).key((item: ConnectionRecord): string => item.id)
              }
              .width('100%')
              .layoutWeight(1)
              .lanes(isMediumOrLarger(this.widthBp) ? 2 : 1, pageCardGap(this.widthBp))
              .contentStartOffset(2)
              .contentEndOffset(this.refreshFailed && this.hasSnapshot ? 84 : 24)
              .scrollBar(BarState.Off)
            }
          }
          .width('100%')
          .height('100%')
          if (this.refreshFailed && this.hasSnapshot) {
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.exclamationmark_triangle'))
                .fontSize(16)
                .fontColor([ThemeColors.statusError])
              Text(tr('refresh_failed_showing_previous_entries'))
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textSecondary)
                .layoutWeight(1)
              Button(tr('retry'), { buttonStyle: ButtonStyleMode.TEXTUAL })
                .id('conn-refresh-retry')
                .height(ThemeSpacing.touchMinHeight)
                .constraintSize({ minWidth: ThemeSpacing.touchMinHeight })
                .fontColor(ThemeColors.accentText)
                .accessibilityText(tr('reload_connections'))
                .onClick((): void => { this.onReload(); })
            }
            .id('conn-refresh-status')
            .width('100%')
            .constraintSize({ maxWidth: 480 })
            .padding({ left: 16, right: 8, top: 4, bottom: 4 })
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.card)
            .shadow({ radius: 14, color: '#1A000000', offsetY: 3 })
            .margin({ bottom: 14 })
          }
        }
        .width('100%')
        .layoutWeight(1)
      }
    }
    .width('100%')
    .height('100%')
    .padding({ left: this.isConnected && this.connectionsEnabled ? pageSidePadding(this.widthBp) : 0,
      right: this.isConnected && this.connectionsEnabled ? pageSidePadding(this.widthBp) : 0 })
    .backgroundColor(ThemeColors.bgCanvas)
    .alignItems(HorizontalAlign.Center)
  }
}
