import {
  ConnectionCounts,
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
  standardContentMaxWidth,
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
  onTap: (id: string) => void = (): void => {};

  private presentation(): ConnectionRowPresentation {
    return presentConnectionRow(this.record, this.nowMs);
  }

  build() {
    Column({ space: 8 }) {
      Row({ space: 10 }) {
        Circle({ width: 7, height: 7 })
          .fill(isConnectionActive(this.record) ? ThemeColors.statusOk : ThemeColors.textMuted)
        Text(this.presentation().title)
          .fontSize(15.5)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.textPrimary)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)

        Text(this.presentation().rightTopText)
          .fontSize(this.presentation().rightTopMuted ? 12.5 : 13.5)
          .fontWeight(this.presentation().rightTopMuted ? FontWeight.Regular : FontWeight.Medium)
          .fontColor(this.presentation().rightTopMuted ? ThemeColors.textMuted : ThemeColors.textPrimary)
          .fontFeature("'tnum' 1")
          .maxLines(2)
          .constraintSize({ maxWidth: '60%' })
          .textAlign(TextAlign.End)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      Row({ space: 10 }) {
        Text() {
          Span(`${this.presentation().protocolLabel} · `)
          Span(this.presentation().outboundLabel)
            .fontColor(this.presentation().isRejected ? ThemeColors.statusError : ThemeColors.textMuted)
          Span(` · ${this.presentation().metaTail}`)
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
          .maxLines(2)
          .constraintSize({ maxWidth: '60%' })
          .textAlign(TextAlign.End)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .id(`conn-row-${this.rowIndex}`)
    .width('100%')
    .constraintSize({ minHeight: 78 })
    .justifyContent(FlexAlign.Center)
    .padding({ left: 16, right: 16, top: 14, bottom: 14 })
    .backgroundColor(ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
    .hoverEffect(HoverEffect.Highlight)
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.99 })
    .onClick((): void => {
      this.onTap(this.record.id);
    })
  }
}

@Component
struct ConnectionSegmentButton {
  @Prop label: string = '';
  @Prop count: number = 0;
  @Prop selected: boolean = false;
  @Prop btnId: string = '';
  onPick: () => void = (): void => {};

  build() {
    Button() {
      Text(`${this.label} ${this.count}`)
        .fontSize(ThemeFont.body)
        .fontWeight(this.selected ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.selected ? ThemeColors.accentText : ThemeColors.textSecondary)
        .fontFeature("'tnum' 1")
        .maxLines(1)
    }
    .id(this.btnId)
    .layoutWeight(1)
    .height(36)
    .borderRadius(ThemeRadius.pill)
    .backgroundColor(Color.Transparent)
    .animation(ThemeMotion.colorFast())
    .onClick((): void => {
      if (!this.selected) {
        this.onPick();
      }
    })
  }
}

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
          .fontSize(17)
          .fontWeight(FontWeight.Bold)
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
            .backgroundColor(this.primaryBtn ? ThemeColors.accentFill : ThemeColors.bgSub)
            .margin({ top: 4 })
            .onClick((): void => {
              this.onAction();
            })
        }
      }
      .id(this.idStr)
      .width('100%')
      .constraintSize({ maxWidth: 480 })
      .padding({ top: 36, bottom: 32, left: 22, right: 22 })
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
      .alignItems(HorizontalAlign.Center)
    }
    .layoutWeight(1)
    .width('100%')
    .padding({ left: 16, right: 16, bottom: 24 })
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }
}

@Component
export struct ConnectionsPage {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop isConnected: boolean = false;
  @Prop connectionsEnabled: boolean = false;
  @Prop connections: ConnectionRecord[] = [];
  @Prop nowMs: number = 0;
  @Prop loading: boolean = false;
  @Prop refreshFailed: boolean = false;
  @Prop hasSnapshot: boolean = false;
  @Prop busy: boolean = false;
  @Prop tab: ConnectionStateFilter = 'active';
  @Prop sortMode: ConnectionSortMode = 'date';
  @Prop searchOpen: boolean = false;
  @Prop searchQuery: string = '';

  onChangeTab: (tab: ConnectionStateFilter) => void = (): void => {};
  onSearchQueryChange: (q: string) => void = (): void => {};
  onClearSearch: () => void = (): void => {};
  onReload: () => void = (): void => {};
  onOpenDetail: (id: string) => void = (): void => {};
  onCloseConnection: (id: string) => void = (): void => {};
  onReturnHome: () => void = (): void => {};

  private activeTabIndex(): number {
    if (this.tab === 'closed') {
      return 1;
    }
    if (this.tab === 'all') {
      return 2;
    }
    return 0;
  }

  private counts(): ConnectionCounts {
    return countConnections(this.connections);
  }

  private filtered(): ConnectionRecord[] {
    return filterAndSortConnections(this.connections, this.tab, this.searchQuery, this.sortMode);
  }

  @Builder
  private buildSwipeDisconnect(id: string) {
    Row() {
      Button('断开')
        .id(`conn-swipe-close-${id}`)
        .width(72)
        .height('100%')
        .borderRadius(ThemeRadius.card)
        .fontSize(ThemeFont.body)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.onAccent)
        .backgroundColor(ThemeColors.statusError)
        .enabled(!this.busy)
        .onClick((): void => {
          this.onCloseConnection(id);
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
          title: '暂无活跃连接',
          desc: '连接 VPN 后可查看实时请求和出站记录',
          btnLabel: '返回首页',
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
          title: '当前内核版本暂不支持连接管理',
          desc: '当前无法追踪和断开单条连接',
          btnLabel: '返回首页',
          primaryBtn: true,
          onAction: (): void => {
            this.onReturnHome();
          }
        })
      } else {
        Column({ space: 10 }) {
          Row() {
            Stack({ alignContent: Alignment.Start }) {
              Row()
                .width('33.3333%')
                .height(36)
                .borderRadius(ThemeRadius.pill)
                .backgroundColor(ThemeColors.bgCard)
                .shadow({ radius: 4, color: '#14000000', offsetX: 0, offsetY: 1 })
                .translate({ x: `${this.activeTabIndex() * 100}%` })
                .animation({ curve: ThemeMotion.springSnappy() })

              Row() {
                ConnectionSegmentButton({
                  label: '活跃',
                  count: this.counts().active,
                  selected: this.tab === 'active',
                  btnId: 'conn-tab-active',
                  onPick: (): void => {
                    this.onChangeTab('active');
                  }
                })
                ConnectionSegmentButton({
                  label: '已关闭',
                  count: this.counts().closed,
                  selected: this.tab === 'closed',
                  btnId: 'conn-tab-closed',
                  onPick: (): void => {
                    this.onChangeTab('closed');
                  }
                })
                ConnectionSegmentButton({
                  label: '全部',
                  count: this.counts().all,
                  selected: this.tab === 'all',
                  btnId: 'conn-tab-all',
                  onPick: (): void => {
                    this.onChangeTab('all');
                  }
                })
              }
              .width('100%')
            }
            .width('100%')
            .constraintSize({ maxWidth: isMediumOrLarger(this.widthBp) ? 340 : '100%' })
            .padding(3)
            .backgroundColor(ThemeColors.circleBtnBg)
            .borderRadius(ThemeRadius.pill)
          }
          .width('100%')
          .justifyContent(FlexAlign.Start)

          if (this.searchOpen) {
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.magnifyingglass'))
                .fontSize(17)
                .fontColor([ThemeColors.textMuted])

              TextInput({ placeholder: '搜索域名、节点或规则', text: this.searchQuery })
                .id('conn-search-input')
                .layoutWeight(1)
                .height(ThemeSpacing.touchMinHeight)
                .backgroundColor(Color.Transparent)
                .fontColor(ThemeColors.textPrimary)
                .placeholderColor(ThemeColors.textMuted)
                .padding(0)
                .onChange((value: string): void => {
                  this.onSearchQueryChange(value);
                })

              if (this.searchQuery.length > 0) {
                Row() {
                  SymbolGlyph($r('sys.symbol.xmark'))
                    .fontSize(16)
                    .fontColor([ThemeColors.textMuted])
                }
                .id('conn-search-clear-btn')
                .width(ThemeSpacing.touchMinHeight)
                .height(ThemeSpacing.touchMinHeight)
                .justifyContent(FlexAlign.Center)
                .onClick((): void => {
                  this.onClearSearch();
                })
              }
            }
            .width('100%')
            .height(ThemeSpacing.touchMinHeight)
            .padding({ left: 14, right: 6 })
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.pill)
            .transition(ThemeMotion.slideFade(-8))
          }
        }
        .width('100%')
        .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
        .padding({ top: 4, bottom: 12 })

        Stack({ alignContent: Alignment.Bottom }) {
          Column() {
            if (this.loading && this.connections.length === 0) {
              Column() {
                Column({ space: 12 }) {
                  LoadingProgress()
                    .width(32)
                    .height(32)
                    .color(ThemeColors.accentText)

                  Text('正在同步连接列表…')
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
                title: '暂时无法加载连接',
                desc: '请稍后再试',
                btnLabel: '重试',
                primaryBtn: true,
                onAction: (): void => {
                  this.onReload();
                }
              })
            } else if (this.filtered().length === 0) {
              ConnectionsEmptyCard({
                idStr: 'conn-empty-filtered',
                symbol: $r('sys.symbol.magnifyingglass'),
                iconColor: ThemeColors.textMuted,
                iconBg: ThemeColors.bgSub,
                title: this.searchQuery.trim().length > 0 ? '没有匹配的连接' : '当前分类暂无记录',
                desc: this.searchQuery.trim().length > 0 ?
                  '可尝试其它域名、节点或清空搜索' : '新的网络请求建立后会自动出现在此列表中',
                btnLabel: this.searchQuery.trim().length > 0 ? '清空搜索' : '',
                primaryBtn: false,
                onAction: (): void => {
                  this.onClearSearch();
                }
              })
            } else {
              Column() {
                List({ space: 10 }) {
                  Repeat<ConnectionRecord>(this.filtered()).each((row: RepeatItem<ConnectionRecord>) => {
                    ListItem() {
                      ConnectionRowCard({
                        record: row.item,
                        nowMs: this.nowMs,
                        rowIndex: row.index,
                        onTap: (id: string): void => {
                          this.onOpenDetail(id);
                        }
                      })
                    }
                    .swipeAction(
                      isConnectionActive(row.item) && !this.busy ?
                        { end: this.buildSwipeDisconnect(row.item.id) } : undefined
                    )
                  }).key((item: ConnectionRecord): string => item.id)
                }
                .width('100%')
                .layoutWeight(1)
                .lanes(isMediumOrLarger(this.widthBp) ? 2 : 1, 14)
                .contentStartOffset(2)
                .contentEndOffset(this.refreshFailed && this.hasSnapshot ? 84 : 24)
                .scrollBar(BarState.Off)
              }
              .layoutWeight(1)
              .width('100%')
              .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
            }
          }
          .width('100%')
          .height('100%')
          if (this.refreshFailed && this.hasSnapshot) {
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.exclamationmark_triangle'))
                .fontSize(16)
                .fontColor([ThemeColors.statusWarn])
              Text('刷新失败，显示上次记录')
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textSecondary)
                .layoutWeight(1)
              Button('重试', { buttonStyle: ButtonStyleMode.TEXTUAL })
                .id('conn-refresh-retry')
                .height(ThemeSpacing.touchMinHeight)
                .constraintSize({ minWidth: ThemeSpacing.touchMinHeight })
                .fontColor(ThemeColors.accentText)
                .accessibilityText('重新加载连接列表')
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
    .padding({ left: this.isConnected && this.connectionsEnabled ? 16 : 0,
      right: this.isConnected && this.connectionsEnabled ? 16 : 0 })
    .backgroundColor(ThemeColors.bgCanvas)
    .alignItems(HorizontalAlign.Center)
  }
}
