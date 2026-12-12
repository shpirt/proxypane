import { ProfileEmptyState } from './ProfileEmptyState';
import {
  compareLatencyAsc, GroupMember, NodeGroup, NodeLayoutMode, NodeSortMode, StructuredLatency
} from '@proxypane/contract';
import {
  headerBottomPadding,
  headerTopPadding,
  tabHeaderMinHeight,
  nodeGridColumns,
  isMediumOrLarger,
  standardContentMaxWidth,
  tabBottomPadding,
  ThemeColors,
  ThemeFont,
  ThemeMotion,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';

interface MemberCell {
  member: GroupMember;
  idx: number;
}

interface MemberChunkRow {
  key: string;
  cells: MemberCell[];
  padIndexes: number[];
}

function resolveMemberLatency(member: GroupMember, nodeLatencyMap: Record<string, StructuredLatency>): StructuredLatency {
  const mapped = nodeLatencyMap[member.id];
  if (mapped !== undefined) {
    return mapped;
  }
  if (member.delayMs !== null && Number.isFinite(member.delayMs) && member.delayMs >= 0) {
    return { status: 'ok', delayMs: Math.floor(member.delayMs), errorCode: '' };
  }
  return { status: 'unprobed', delayMs: null, errorCode: '' };
}

function formatLatencyText(lat: StructuredLatency): string {
  if (lat.status === 'ok' && lat.delayMs !== null) {
    return `${lat.delayMs} ms`;
  }
  if (lat.status === 'timeout') {
    return '超时';
  }
  if (lat.status === 'unsupported') {
    return '不支持';
  }
  if (lat.status === 'error') {
    return '失败';
  }
  return '';
}

function pickLatencyColor(lat: StructuredLatency): Resource {
  if (lat.status === 'ok' && lat.delayMs !== null) {
    if (lat.delayMs <= 150) {
      return ThemeColors.statusOk;
    }
    if (lat.delayMs <= 350) {
      return ThemeColors.statusWarn;
    }
    return ThemeColors.statusError;
  }
  if (lat.status === 'timeout' || lat.status === 'error') {
    return ThemeColors.statusError;
  }
  return ThemeColors.textMuted;
}

function matchesMember(member: GroupMember, query: string, mode: NodeSortMode,
  latencyMap: Record<string, StructuredLatency>): boolean {
  if (mode === 'hide_timeout') {
    const status = resolveMemberLatency(member, latencyMap).status;
    if (status === 'timeout' || status === 'error') {
      return false;
    }
  }
  return query.length === 0 || member.id.toLowerCase().includes(query) || member.type.toLowerCase().includes(query);
}

// A matching group title includes the whole group, subject to the latency filter.
function memberQuery(group: NodeGroup, search: string): string {
  const query = search.trim().toLowerCase();
  return group.id.toLowerCase().includes(query) ? '' : query;
}

@Component
struct NodeGridTile {
  @Prop memberId: string = '';
  @Prop memberType: string = '';
  @Prop selected: boolean = false;
  @Prop latencyText: string = '';
  @Prop latencyColor: Resource = ThemeColors.textMuted;
  @Prop wide: boolean = false;
  @Prop tileId: string = '';
  @Prop canSelect: boolean = false;
  onSelect: () => void = (): void => {};

  build() {
    Column({ space: 6 }) {
      Row({ space: 4 }) {
        Text(this.memberId)
          .fontSize(this.wide ? 15.5 : 14)
          .fontWeight(this.selected ? FontWeight.Medium : FontWeight.Regular)
          .fontColor(this.selected ? ThemeColors.accentText : ThemeColors.textPrimary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (this.selected) {
          SymbolGlyph($r('sys.symbol.checkmark'))
            .fontSize(14)
            .fontColor([ThemeColors.accentText])
        }
      }
      .width('100%')

      Row({ space: 6 }) {
        Text(this.memberType)
          .fontSize(11.5)
          .fontColor(ThemeColors.textSecondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: '60%' })

        if (this.latencyText.length > 0) {
          Divider().vertical(true).height(10).color(ThemeColors.divider)
          Text(this.latencyText)
            .fontSize(ThemeFont.caption)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.latencyColor)
            .fontFeature("'tnum' 1")
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .id(this.tileId)
    .layoutWeight(1)
    .constraintSize({ minHeight: this.wide ? 61 : 58 })
    .padding({ left: this.wide ? 12 : 10, right: 10, top: 8, bottom: 9 })
    .borderRadius(ThemeRadius.tile)
    .backgroundColor(this.selected ? ThemeColors.tileSelectedBg : Color.Transparent)
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.Center)
    .enabled(this.canSelect)
    .hoverEffect(this.canSelect ? HoverEffect.Highlight : HoverEffect.None)
    .accessibilityText(`${this.memberId} ${this.memberType} ${this.latencyText}${this.selected ? '，当前节点' : ''}`)
    .onClick((): void => {
      if (this.canSelect) {
        this.onSelect();
      }
    })
  }
}

@Component
struct NodeListRow {
  @Prop memberId: string = '';
  @Prop memberType: string = '';
  @Prop selected: boolean = false;
  @Prop latencyText: string = '';
  @Prop latencyColor: Resource = ThemeColors.textMuted;
  @Prop rowId: string = '';
  @Prop showDivider: boolean = false;
  @Prop canSelect: boolean = false;
  onSelect: () => void = (): void => {};

  build() {
    Column() {
      if (this.showDivider) {
        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)
          .margin({ left: 16 })
      }
      Row({ space: 8 }) {
        Text(this.memberId)
          .fontSize(ThemeFont.button)
          .fontWeight(this.selected ? FontWeight.Medium : FontWeight.Regular)
          .fontColor(this.selected ? ThemeColors.accentText : ThemeColors.textPrimary)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (this.selected) {
          SymbolGlyph($r('sys.symbol.checkmark'))
            .fontSize(16)
            .fontColor([ThemeColors.accentText])
        }
        Row({ space: 6 }) {
          Text(this.memberType)
            .fontSize(ThemeFont.caption)
            .fontColor(ThemeColors.textMuted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .layoutWeight(1)
          if (this.latencyText.length > 0) {
            Text(this.latencyText)
              .fontSize(ThemeFont.body)
              .fontColor(this.latencyColor)
              .fontFeature("'tnum' 1")
          }
        }
        .width('36%')
        .constraintSize({ minWidth: 112 })
      }
      .id(this.rowId)
      .width('100%')
      .constraintSize({ minHeight: 48 })
      .padding({ left: 16, right: 16, top: 8, bottom: 8 })
      .backgroundColor(this.selected ? ThemeColors.tileSelectedBg : Color.Transparent)
      .borderRadius(ThemeRadius.tile)
      .enabled(this.canSelect)
      .hoverEffect(this.canSelect ? HoverEffect.Highlight : HoverEffect.None)
      .onClick((): void => {
        if (this.canSelect) {
          this.onSelect();
        }
      })
    }
    .width('100%')
  }
}

@Component
struct NodeGroupCard {
  @Prop group: NodeGroup = { id: '', type: 'selector', selectable: false, selected: '', members: [] };
  @Prop groupIndex: number = 0;
  @Prop expanded: boolean = false;
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop nodeLayout: NodeLayoutMode = 'grid';
  @Prop nodeSortMode: NodeSortMode = 'default';
  @Prop searchQuery: string = '';
  @Prop probing: boolean = false;
  @Prop isConnected: boolean = false;
  @Prop nodesBusy: boolean = false;
  @Prop probeEnabled: boolean = true;
  @Prop nodeSelectionEnabled: boolean = true;
  @Prop nodeLatencyMap: Record<string, StructuredLatency> = {};

  onToggleGroup: (groupId: string) => void = (): void => {};
  onSelectNode: (groupId: string, nodeId: string) => void = (): void => {};
  onProbeGroup: (group: NodeGroup) => void = (): void => {};

  private filteredMembers(): GroupMember[] {
    const query = memberQuery(this.group, this.searchQuery);
    if (query.length === 0 && this.nodeSortMode !== 'hide_timeout') {
      return this.group.members;
    }
    return this.group.members.filter((m: GroupMember): boolean =>
      matchesMember(m, query, this.nodeSortMode, this.nodeLatencyMap));
  }

  private groupCount(): string {
    const count = this.filteredMembers().length;
    const total = this.group.members.length;
    return (count === total ? `${total}` : `${count} / ${total}`) +
      (isMediumOrLarger(this.widthBp) ? ' 个节点' : '');
  }

  private filteredSortedMembers(): GroupMember[] {
    const filtered = this.filteredMembers();
    if (this.nodeSortMode === 'latency_asc') {
      return filtered.slice().sort((a: GroupMember, b: GroupMember): number =>
        compareLatencyAsc(
          resolveMemberLatency(a, this.nodeLatencyMap),
          resolveMemberLatency(b, this.nodeLatencyMap)
        ));
    }
    return filtered;
  }

  private chunkMembers(members: GroupMember[], columns: number): MemberChunkRow[] {
    const rows: MemberChunkRow[] = [];
    for (let i = 0; i < members.length; i += columns) {
      const cells: MemberCell[] = [];
      for (let c = 0; c < columns && i + c < members.length; c++) {
        const m = members[i + c];
        cells.push({ member: m, idx: i + c });
      }
      const padIndexes: number[] = [];
      for (let p = cells.length; p < columns; p++) {
        padIndexes.push(p);
      }
      rows.push({
        // The nested ForEach captures cells, so refresh rows when member metadata changes.
        key: `${columns}:${JSON.stringify(cells)}:${padIndexes.length}`,
        cells: cells,
        padIndexes: padIndexes
      });
    }
    return rows;
  }

  build() {
    Column() {
      Column() {
        Row() {
          Flex({
            direction: isMediumOrLarger(this.widthBp) ? FlexDirection.Row : FlexDirection.Column,
            alignItems: isMediumOrLarger(this.widthBp) ? ItemAlign.Center : ItemAlign.Start,
            justifyContent: isMediumOrLarger(this.widthBp) ? FlexAlign.Start : FlexAlign.Center
          }) {
            Text(this.group.id)
              .fontSize(isMediumOrLarger(this.widthBp) ? 17 : 16)
              .fontWeight(FontWeight.Medium)
              .fontColor(ThemeColors.textPrimary)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .constraintSize({ maxWidth: isMediumOrLarger(this.widthBp) ? '55%' : '100%' })
            if (this.group.selected.length > 0 || !this.group.selectable) {
              Text(this.group.selectable ? `已选 ${this.group.selected}` :
                (this.group.selected.length > 0 ? `自动 · 当前 ${this.group.selected}` : '自动'))
                .fontSize(isMediumOrLarger(this.widthBp) ? 13.5 : 12.5)
                .fontColor(ThemeColors.textMuted)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .margin({ left: isMediumOrLarger(this.widthBp) ? 18 : 0, top: isMediumOrLarger(this.widthBp) ? 0 : 3 })
            }
          }
          .layoutWeight(1)
          .height(isMediumOrLarger(this.widthBp) ? 62 : 71)
          .padding({ left: isMediumOrLarger(this.widthBp) ? 20 : 16, right: 6 })
          .onClick((): void => {
            this.onToggleGroup(this.group.id);
          })

          Row() {
            Text(this.groupCount())
              .fontSize(ThemeFont.caption)
              .fontColor(ThemeColors.textMuted)
              .fontFeature("'tnum' 1")
              .margin({ right: 6 })

            if (this.probeEnabled) {
              Row() {
                if (this.probing) {
                  LoadingProgress()
                    .width(18)
                    .height(18)
                    .color(ThemeColors.accentText)
                } else {
                  SymbolGlyph($r('sys.symbol.bolt'))
                    .fontSize(18)
                    .fontColor([this.isConnected && !this.nodesBusy ?
                      ThemeColors.textSecondary : ThemeColors.textMuted])
                }
              }
              .id(`probe-group-${this.groupIndex}`)
              .width(ThemeSpacing.touchMinHeight)
              .height(ThemeSpacing.touchMinHeight)
              .justifyContent(FlexAlign.Center)
              .enabled(this.isConnected && !this.nodesBusy)
              .accessibilityText(`测试策略组 ${this.group.id} 延迟`)
              .onClick((): void => {
                this.onProbeGroup(this.group);
              })
            }

            Row() {
              SymbolGlyph($r('sys.symbol.chevron_down'))
                .fontSize(16)
                .fontColor([ThemeColors.textSecondary])
                .rotate({ angle: this.expanded ? 180 : 0 })
                .animation({ curve: ThemeMotion.springStandard() })
            }
            .id(`toggle-group-${this.groupIndex}`)
            .width(ThemeSpacing.touchMinHeight)
            .height(ThemeSpacing.touchMinHeight)
            .justifyContent(FlexAlign.Center)
            .accessibilityText(this.expanded ? `收起 ${this.group.id}` : `展开 ${this.group.id}`)
            .onClick((): void => {
              this.onToggleGroup(this.group.id);
            })
          }
          .padding({ right: 4 })
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')

        if (this.expanded) {
          Column() {
            if (this.filteredMembers().length === 0) {
              Divider()
                .strokeWidth('1px')
                .color(ThemeColors.divider)
              Text('未找到匹配的节点')
                .fontSize(ThemeFont.alert)
                .fontColor(ThemeColors.textMuted)
                .textAlign(TextAlign.Center)
                .padding({ top: 18, bottom: 18, left: 16, right: 16 })
                .width('100%')
            } else if (this.nodeLayout === 'grid') {
              Divider().strokeWidth('1px').color(ThemeColors.divider).width('96%')
              Column({ space: 7 }) {
                ForEach(this.chunkMembers(this.filteredSortedMembers(),
                  nodeGridColumns(this.widthBp)), (row: MemberChunkRow): void => {
                  Row({ space: 8 }) {
                    ForEach(row.cells, (cell: MemberCell): void => {
                      NodeGridTile({
                        wide: isMediumOrLarger(this.widthBp),
                        memberId: cell.member.id,
                        memberType: cell.member.type,
                        selected: this.group.selected === cell.member.id,
                        latencyText: formatLatencyText(resolveMemberLatency(cell.member, this.nodeLatencyMap)),
                        latencyColor: pickLatencyColor(resolveMemberLatency(cell.member, this.nodeLatencyMap)),
                        tileId: `node-${this.groupIndex}-${cell.idx}`,
                        canSelect: this.group.selectable && this.nodeSelectionEnabled && !this.nodesBusy,
                        onSelect: (): void => {
                          this.onSelectNode(this.group.id, cell.member.id);
                        }
                      })
                    }, (cell: MemberCell): string => cell.member.id)

                    ForEach(row.padIndexes, (_: number): void => {
                      Blank().layoutWeight(1)
                    }, (padIdx: number): string => `pad-${padIdx}`)
                  }
                  .width('100%')
                }, (row: MemberChunkRow): string => row.key)
              }
              .width('100%')
              .padding({ left: 12, right: 12, top: 10, bottom: 13 })
            } else {
              Divider()
                .strokeWidth('1px')
                .color(ThemeColors.divider)
              Column() {
                ForEach(this.filteredSortedMembers(),
                  (member: GroupMember, mIdx: number): void => {
                    NodeListRow({
                      memberId: member.id,
                      memberType: member.type,
                      selected: this.group.selected === member.id,
                      latencyText: formatLatencyText(resolveMemberLatency(member, this.nodeLatencyMap)),
                      latencyColor: pickLatencyColor(resolveMemberLatency(member, this.nodeLatencyMap)),
                      rowId: `node-${this.groupIndex}-${mIdx}`,
                      showDivider: mIdx > 0,
                      canSelect: this.group.selectable && this.nodeSelectionEnabled && !this.nodesBusy,
                      onSelect: (): void => {
                        this.onSelectNode(this.group.id, member.id);
                      }
                    })
                  },
                  (member: GroupMember): string => JSON.stringify(member))
              }
              .width('100%')
            }
          }
          .width('100%')
          .clip(true)
          .transition(TransitionEffect.OPACITY.animation(ThemeMotion.fadeFast()))
        }
      }
      .width('100%')
      .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
  }
}

@Component
export struct NodesTab {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop profilesCount: number = 0;
  @Prop groups: NodeGroup[] = [];
  @Prop isConnected: boolean = false;
  @Prop runtimeGroupsState: 'idle' | 'loading' | 'loaded' | 'error' = 'idle';
  @Prop groupsEnabled: boolean = true;
  @Prop nodeSelectionEnabled: boolean = true;
  @Prop probeEnabled: boolean = true;
  @Prop bridgeAbiVersion: string = '';
  @Prop nodesBusy: boolean = false;
  @Prop probingGroupId: string = '';
  @Prop nodeLayout: NodeLayoutMode = 'grid';
  @Prop nodeSortMode: NodeSortMode = 'default';
  @Prop nodeLatencyMap: Record<string, StructuredLatency> = {};
  @Prop expandedGroupIds: string[] = [];

  @State private searchOpen: boolean = false;
  @State private searchQuery: string = '';
  @State private collapsedMatches: string[] = [];

  onOpenAddProfile: () => void = (): void => {};
  onImportLocal: () => void = (): void => {};
  onOpenSortSheet: () => void = (): void => {};
  onToggleGroup: (groupId: string) => void = (): void => {};
  onToggleAllGroups: () => void = (): void => {};
  onSelectNode: (groupId: string, nodeId: string) => void = (): void => {};
  onProbeGroup: (group: NodeGroup) => void = (): void => {};
  onReloadGroups: () => void = (): void => {};

  private visibleIndexes(): number[] {
    const indexes: number[] = [];
    for (let i = 0; i < this.groups.length; i++) {
      const group = this.groups[i];
      const query = memberQuery(group, this.searchQuery);
      if ((query.length === 0 && this.nodeSortMode !== 'hide_timeout') ||
        group.members.some((m: GroupMember): boolean => matchesMember(m, query, this.nodeSortMode, this.nodeLatencyMap))) {
        indexes.push(i);
      }
    }
    return indexes;
  }

  private isGroupExpanded(groupId: string): boolean {
    return this.searchQuery.trim().length > 0 ? !this.collapsedMatches.includes(groupId) :
      this.expandedGroupIds.includes(groupId);
  }

  private anyGroupExpanded(): boolean {
    return this.visibleIndexes().some((i: number): boolean => this.isGroupExpanded(this.groups[i].id));
  }

  private toggleGroup(id: string): void {
    if (this.searchQuery.trim().length === 0) {
      this.onToggleGroup(id);
      return;
    }
    this.collapsedMatches = this.isGroupExpanded(id) ? this.collapsedMatches.concat([id]) :
      this.collapsedMatches.filter((item: string): boolean => item !== id);
  }

  private setQuery(value: string): void {
    this.collapsedMatches = [];
    this.searchQuery = value;
  }

  build() {
    Column() {
      Row() {
        Row() {
          Text('节点')
            .fontSize(ThemeFont.appTitle)
            .fontWeight(FontWeight.Bold)
            .fontColor(ThemeColors.textPrimary)
            .layoutWeight(1)

          if (this.groupsEnabled && this.profilesCount > 0 && this.groups.length > 0) {
            Row({ space: 2 }) {
              Row() {
                Row() {
                  SymbolGlyph($r('sys.symbol.magnifyingglass'))
                    .fontSize(18)
                    .fontColor([this.searchOpen ? ThemeColors.accentText : ThemeColors.textPrimary])
                    .animation(ThemeMotion.colorFast())
                }
                .width(36)
                .height(36)
                .borderRadius(ThemeRadius.pill)
                .backgroundColor(ThemeColors.circleBtnBg)
                .justifyContent(FlexAlign.Center)
              }
              .id('nodes-search-toggle-btn')
              .width(ThemeSpacing.touchMinHeight)
              .height(ThemeSpacing.touchMinHeight)
              .justifyContent(FlexAlign.Center)
              .accessibilityText('搜索节点')
              .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.92 })
              .onClick((): void => {
                this.getUIContext().animateTo({ curve: ThemeMotion.springSnappy() }, (): void => {
                  this.searchOpen = !this.searchOpen;
                  if (!this.searchOpen) {
                    this.setQuery('');
                  }
                });
              })

              Row() {
                Row() {
                  SymbolGlyph($r('sys.symbol.slider_horizontal_2'))
                    .fontSize(18)
                    .fontColor([(this.nodeLayout !== 'grid' || this.nodeSortMode !== 'default') ?
                      ThemeColors.accentText : ThemeColors.textPrimary])
                    .animation(ThemeMotion.colorFast())
                }
                .width(36)
                .height(36)
                .borderRadius(ThemeRadius.pill)
                .backgroundColor(ThemeColors.circleBtnBg)
                .justifyContent(FlexAlign.Center)
              }
              .id('nodes-sort-btn')
              .width(ThemeSpacing.touchMinHeight)
              .height(ThemeSpacing.touchMinHeight)
              .justifyContent(FlexAlign.Center)
              .accessibilityText('排序与视图')
              .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.92 })
              .onClick((): void => {
                this.onOpenSortSheet();
              })

              Row() {
                Row() {
                  SymbolGlyph($r('sys.symbol.chevron_up_2'))
                    .fontSize(18)
                    .fontColor([ThemeColors.textPrimary])
                    .rotate({ angle: this.anyGroupExpanded() ? 0 : 180 })
                }
                .width(36)
                .height(36)
                .borderRadius(ThemeRadius.pill)
                .backgroundColor(ThemeColors.circleBtnBg)
                .justifyContent(FlexAlign.Center)
              }
              .id('nodes-toggle-all-btn')
              .width(ThemeSpacing.touchMinHeight)
              .height(ThemeSpacing.touchMinHeight)
              .justifyContent(FlexAlign.Center)
              .accessibilityText(this.anyGroupExpanded() ? '全部收起' : '全部展开')
              .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.92 })
              .onClick((): void => {
                if (this.searchQuery.trim().length > 0) {
                  this.collapsedMatches = this.anyGroupExpanded() ?
                    this.visibleIndexes().map((i: number): string => this.groups[i].id) : [];
                } else {
                  this.onToggleAllGroups();
                }
              })
            }
          }
        }
        .width('100%')
        .constraintSize({ minHeight: tabHeaderMinHeight(this.widthBp), maxWidth: standardContentMaxWidth(this.widthBp) })
        .padding({
          left: 2,
          right: 0,
          top: headerTopPadding(this.widthBp),
          bottom: headerBottomPadding(this.widthBp)
        })
      }
      .width('100%')
      .padding({ left: 16, right: 16 })
      .justifyContent(FlexAlign.Center)

      if (!this.groupsEnabled) {
        Column({ space: 6 }) {
          Text('节点组与延迟探测不可用')
            .fontSize(ThemeFont.rowLabel)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.statusWarn)
          Text(`当前内核 ABI（${this.bridgeAbiVersion.length > 0 ? this.bridgeAbiVersion : 'unavailable'}）未提供运行时策略组、选节点与探测接口。`)
            .fontSize(ThemeFont.caption)
            .fontColor(ThemeColors.textSecondary)
        }
        .width('100%')
        .padding(16)
        .margin({ left: 16, right: 16, top: 4 })
        .backgroundColor(ThemeColors.alertAmberBg)
        .borderRadius(ThemeRadius.card)
        .alignItems(HorizontalAlign.Start)
      } else if (this.profilesCount === 0) {
        ProfileEmptyState({
          widthBp: this.widthBp,
          icon: $r('sys.symbol.worldclock'),
          addId: 'nodes-empty-add-btn',
          importId: 'nodes-empty-import-btn',
          onOpenAddProfile: this.onOpenAddProfile,
          onImportLocal: this.onImportLocal
        })
      } else if (this.groups.length === 0) {
        if (this.isConnected && this.runtimeGroupsState === 'loading') {
          Column() {
            Column({ space: 12 }) {
              LoadingProgress()
                .width(32)
                .height(32)
                .color(ThemeColors.accentText)

              Text('正在加载节点列表…')
                .fontSize(17)
                .fontWeight(FontWeight.Bold)
                .fontColor(ThemeColors.textPrimary)

              Text('正在从运行中的 VPN 服务同步当前策略组与节点状态')
                .fontSize(ThemeFont.body)
                .fontColor(ThemeColors.textSecondary)
                .textAlign(TextAlign.Center)
                .lineHeight(20)
            }
            .id('nodes-loading-card')
            .width('100%')
            .constraintSize({ maxWidth: 480 })
            .padding({ top: 36, bottom: 36, left: 22, right: 22 })
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.card)
            .alignItems(HorizontalAlign.Center)
          }
          .layoutWeight(1)
          .width('100%')
          .padding({ left: 16, right: 16, bottom: tabBottomPadding(this.widthBp) })
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
        } else if (this.isConnected && this.runtimeGroupsState === 'error') {
          Column() {
            Column({ space: 10 }) {
              Column() {
                SymbolGlyph($r('sys.symbol.exclamationmark_triangle'))
                  .fontSize(24)
                  .fontColor([ThemeColors.statusError])
              }
              .width(48)
              .height(48)
              .borderRadius(ThemeRadius.pill)
              .backgroundColor(ThemeColors.alertRedBg)
              .justifyContent(FlexAlign.Center)
              .alignItems(HorizontalAlign.Center)
              .margin({ bottom: 4 })

              Text('节点列表加载失败')
                .fontSize(17)
                .fontWeight(FontWeight.Bold)
                .fontColor(ThemeColors.textPrimary)

              Text('无法从运行中的 VPN 服务读取策略组，请点击下方按钮重试')
                .fontSize(ThemeFont.body)
                .fontColor(ThemeColors.textSecondary)
                .textAlign(TextAlign.Center)
                .lineHeight(20)
                .margin({ bottom: 8 })

              Button('重新加载')
                .id('nodes-reload-btn')
                .height(ThemeSpacing.touchMinHeight)
                .padding({ left: 24, right: 24 })
                .borderRadius(ThemeRadius.pill)
                .fontSize(ThemeFont.button)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.onAccent)
                .backgroundColor(ThemeColors.accentFill)
                .enabled(!this.nodesBusy)
                .onClick((): void => {
                  this.onReloadGroups();
                })
            }
            .id('nodes-error-card')
            .width('100%')
            .constraintSize({ maxWidth: 480 })
            .padding({ top: 36, bottom: 36, left: 22, right: 22 })
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.card)
            .alignItems(HorizontalAlign.Center)
          }
          .layoutWeight(1)
          .width('100%')
          .padding({ left: 16, right: 16, bottom: tabBottomPadding(this.widthBp) })
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
        } else {
          Column() {
            Column({ space: 10 }) {
              Column() {
                SymbolGlyph($r('sys.symbol.worldclock'))
                  .fontSize(24)
                  .fontColor([ThemeColors.textMuted])
              }
              .width(48)
              .height(48)
              .borderRadius(ThemeRadius.pill)
              .backgroundColor(ThemeColors.bgSub)
              .justifyContent(FlexAlign.Center)
              .alignItems(HorizontalAlign.Center)
              .margin({ bottom: 4 })

              Text('当前配置未定义策略组')
                .fontSize(17)
                .fontWeight(FontWeight.Bold)
                .fontColor(ThemeColors.textPrimary)

              Text('该配置将直接按内置出口运行，无需手动切换节点')
                .fontSize(ThemeFont.body)
                .fontColor(ThemeColors.textSecondary)
                .textAlign(TextAlign.Center)
                .lineHeight(20)
            }
            .width('100%')
            .constraintSize({ maxWidth: 480 })
            .padding({ top: 36, bottom: 36, left: 22, right: 22 })
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.card)
            .alignItems(HorizontalAlign.Center)
          }
          .layoutWeight(1)
          .width('100%')
          .padding({ left: 16, right: 16, bottom: tabBottomPadding(this.widthBp) })
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
        }
      } else {
        if (this.searchOpen) {
          Row() {
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.magnifyingglass'))
                .fontSize(17)
                .fontColor([ThemeColors.textMuted])

              TextInput({ placeholder: '搜索分组、节点或协议', text: this.searchQuery })
                .id('nodes-search-input')
                .layoutWeight(1)
                .height(ThemeSpacing.touchMinHeight)
                .backgroundColor(Color.Transparent)
                .fontColor(ThemeColors.textPrimary)
                .placeholderColor(ThemeColors.textMuted)
                .padding(0)
                .onChange((value: string): void => {
                  this.setQuery(value);
                })

              if (this.searchQuery.length > 0) {
                Row() {
                  SymbolGlyph($r('sys.symbol.xmark'))
                    .fontSize(16)
                    .fontColor([ThemeColors.textMuted])
                }
                .id('nodes-search-clear-btn')
                .width(ThemeSpacing.touchMinHeight)
                .height(ThemeSpacing.touchMinHeight)
                .justifyContent(FlexAlign.Center)
                .onClick((): void => {
                  this.setQuery('');
                })
              }
            }
            .width('100%')
            .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
            .height(ThemeSpacing.touchMinHeight)
            .padding({ left: 14, right: 6 })
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.pill)
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 8 })
          .justifyContent(FlexAlign.Center)
          .transition(ThemeMotion.slideFade(-8))
        }

        List({ space: ThemeSpacing.cardGap }) {
          if (this.visibleIndexes().length === 0) {
            ListItem() {
              Column({ space: 10 }) {
                Text('没有匹配的分组或节点')
                  .fontSize(ThemeFont.button)
                  .fontColor(ThemeColors.textMuted)
                if (this.searchQuery.length > 0) {
                  Button('清除搜索')
                    .fontColor(ThemeColors.accentText)
                    .backgroundColor(ThemeColors.bgCard)
                    .onClick((): void => { this.setQuery(''); })
                } else {
                  Button('调整筛选')
                    .fontColor(ThemeColors.accentText)
                    .backgroundColor(ThemeColors.bgCard)
                    .onClick((): void => { this.onOpenSortSheet(); })
                }
              }
              .width('100%')
              .padding(32)
            }
          }
          ForEach(this.visibleIndexes(), (gIdx: number): void => {
            ListItem() {
              // Read the state array so a reused card receives the latest selection.
              NodeGroupCard({
                group: this.groups[gIdx],
                groupIndex: gIdx,
                expanded: this.isGroupExpanded(this.groups[gIdx].id),
                widthBp: this.widthBp,
                nodeLayout: this.nodeLayout,
                nodeSortMode: this.nodeSortMode,
                searchQuery: this.searchQuery,
                probing: this.probingGroupId === this.groups[gIdx].id,
                isConnected: this.isConnected,
                nodesBusy: this.nodesBusy || (this.probingGroupId.length > 0 && this.probingGroupId !== this.groups[gIdx].id),
                probeEnabled: this.probeEnabled,
                nodeSelectionEnabled: this.nodeSelectionEnabled,
                nodeLatencyMap: this.nodeLatencyMap,
                onToggleGroup: (groupId: string): void => {
                  this.toggleGroup(groupId);
                },
                onSelectNode: (groupId: string, nodeId: string): void => {
                  this.onSelectNode(groupId, nodeId);
                },
                onProbeGroup: (target: NodeGroup): void => {
                  this.onProbeGroup(target);
                }
              })
            }
          }, (gIdx: number): string => `${gIdx}:${this.groups[gIdx].id}`)
        }
        .layoutWeight(1)
        .width('100%')
        .padding({ left: 16, right: 16 })
        .contentStartOffset(4)
        .contentEndOffset(tabBottomPadding(this.widthBp))
        .scrollBar(BarState.Off)
      }
    }
    .width('100%')
    .height('100%')
  }
}
