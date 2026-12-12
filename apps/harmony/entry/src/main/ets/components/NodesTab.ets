import { NodeSortSheet } from './NodeSortSheet';
import { ToolbarAction } from './ToolbarAction';
import { filteredNodeMembers, resolveMemberLatency, sortedNodeMembers, visibleNodeIndexes } from '../control/NodeList';
import { ProfileEmptyState } from './ProfileEmptyState';
import {
  CoreDescriptor, GroupMember, isControlEnabled, NodeGroup, NodeLayoutMode, NodeSortMode, SessionPreferencesStore,
  StructuredLatency, UiNodesController, UiNodesState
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
          .fontWeight(FontWeight.Regular)
          .fontColor(ThemeColors.textPrimary)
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
          .fontColor(ThemeColors.textMuted)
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
    .padding({ left: this.wide ? 11 : 9, right: 9, top: 7, bottom: 8 })
    .borderRadius(ThemeRadius.tile)
    .backgroundColor(this.selected ? ThemeColors.tileSelectedBg : Color.Transparent)
    .border({ width: 1, color: this.selected ? ThemeColors.tileSelectedRing : Color.Transparent })
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.Center)
    .enabled(this.canSelect)
    .accessibilitySelected(this.selected)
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
          .margin({ left: 48 })
      }
      Row({ space: 12 }) {
        Row() {
          if (this.selected) {
            SymbolGlyph($r('sys.symbol.checkmark'))
              .fontSize(18)
              .fontColor([ThemeColors.accentText])
              .transition(ThemeMotion.scaleFade())
          }
        }
        .width(20)
        .justifyContent(FlexAlign.Center)

        Column({ space: 2 }) {
          Text(this.memberId)
            .fontSize(ThemeFont.button)
            .fontWeight(FontWeight.Regular)
            .fontColor(ThemeColors.textPrimary)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
          if (this.memberType.length > 0) {
            Text(this.memberType)
              .fontSize(ThemeFont.caption)
              .fontColor(ThemeColors.textMuted)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        if (this.latencyText.length > 0) {
          Text(this.latencyText)
            .fontSize(ThemeFont.body)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.latencyColor)
            .fontFeature("'tnum' 1")
        }
      }
      .id(this.rowId)
      .width('100%')
      .constraintSize({ minHeight: 50 })
      .padding({ left: 16, right: 16, top: 10, bottom: 10 })
      .accessibilitySelected(this.selected)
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

  private groupCount(): string {
    const count = filteredNodeMembers(this.group, this.searchQuery, this.nodeSortMode,
      this.nodeSortMode === 'hide_timeout' ? this.nodeLatencyMap : {}).length;
    const total = this.group.members.length;
    return (count === total ? `${total}` : `${count} / ${total}`) +
      (isMediumOrLarger(this.widthBp) ? ' 个节点' : '');
  }

  private filteredSortedMembers(): GroupMember[] {
    return sortedNodeMembers(this.group, this.searchQuery, this.nodeSortMode,
      this.nodeSortMode === 'default' ? {} : this.nodeLatencyMap);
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
            if (this.group.members.length === 0) {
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

// The controller owns the groups and operations. The view keeps the last projection
// and the offline revision that may be shown during the first online read.
@Observed
export class NodesPresentation {
  snapshot: UiNodesState = {
    nodeGroups: [], offlineNodeGroups: [], runtimeGroupsState: 'idle', memberTypeMap: {},
    nodeDelayMap: {}, nodeLatencyMap: {}, expandedGroupIds: [], nodesBusy: false,
    nodesProbeBusy: false, probingGroupId: ''
  };
  offlineRef: string = '';
  initialSync: boolean = false;
  layout: NodeLayoutMode = 'grid';
  sort: NodeSortMode = 'default';

  update(next: UiNodesState): void {
    if (!next.nodesBusy || next.runtimeGroupsState !== 'loading') {
      this.initialSync = false;
    } else if (this.snapshot.runtimeGroupsState === 'idle') {
      this.initialSync = true;
    }
    this.snapshot = next;
  }

  visible(online: boolean, profileRef: string): NodeGroup[] {
    const sameRevision = this.initialSync && this.offlineRef.length > 0 && this.offlineRef === profileRef;
    return online && !sameRevision ? this.snapshot.nodeGroups : this.snapshot.offlineNodeGroups;
  }
}

@Component
export struct NodesTab {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop profilesCount: number = 0;
  @Prop isConnected: boolean = false;
  @Prop profileRef: string = '';
  @Require @Prop core: CoreDescriptor;
  @ObjectLink model: NodesPresentation;
  controller: UiNodesController | undefined = undefined;
  prefs: SessionPreferencesStore | undefined = undefined;
  @Prop probeUrl: string = '';
  @State private showNodeSortSheet: boolean = false;
  @State private searchOpen: boolean = false;
  @State private searchQuery: string = '';
  @State private collapsedMatches: string[] = [];

  onOpenAddProfile: () => void = (): void => {};
  onImportLocal: () => void = (): void => {};
  onSaveError: () => void = (): void => {};

  private groups(): NodeGroup[] {
    return this.model.visible(this.isConnected, this.profileRef);
  }

  @Builder
  private buildNodeSortSheet() {
    NodeSortSheet({
      nodeLayout: this.model.layout,
      nodeSortMode: this.model.sort,
      onSetLayout: (mode: NodeLayoutMode): void => {
        this.model.layout = mode;
        this.prefs?.updateNodeLayout(mode).catch(() => { this.onSaveError(); });
        this.showNodeSortSheet = false;
      },
      onSetSort: (mode: NodeSortMode): void => {
        this.model.sort = mode;
        this.prefs?.updateNodeSortMode(mode).catch(() => { this.onSaveError(); });
        this.showNodeSortSheet = false;
      }
    })
  }

  private visibleIndexes(): number[] {
    return visibleNodeIndexes(this.groups(), this.searchQuery, this.model.sort,
      this.model.sort === 'hide_timeout' ? this.model.snapshot.nodeLatencyMap : {});
  }

  private isGroupExpanded(groupId: string): boolean {
    return this.searchQuery.trim().length > 0 ? !this.collapsedMatches.includes(groupId) :
      this.model.snapshot.expandedGroupIds.includes(groupId);
  }

  private anyGroupExpanded(): boolean {
    return this.visibleIndexes().some((i: number): boolean => this.isGroupExpanded(this.groups()[i].id));
  }

  private toggleGroup(id: string): void {
    if (this.searchQuery.trim().length === 0) {
      this.getUIContext().animateTo({ curve: ThemeMotion.springStandard() }, (): void => {
        this.controller?.toggleGroupExpanded(id);
      });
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

          if (isControlEnabled(this.core, 'groups') && this.profilesCount > 0 && this.groups().length > 0) {
            Row({ space: 2 }) {
              Row() {
                ToolbarAction({ icon: $r('sys.symbol.magnifyingglass'), selected: this.searchOpen })
              }
              .id('nodes-search-toggle-btn')
              .focusable(true)
              .accessibilitySelected(this.searchOpen)
              .width(ThemeSpacing.touchMinHeight)
              .height(ThemeSpacing.touchMinHeight)
              .justifyContent(FlexAlign.Center)
              .accessibilityText(this.searchOpen ? '关闭搜索' : '搜索节点')
              .onClick((): void => {
                this.getUIContext().animateTo({ curve: ThemeMotion.springSnappy() }, (): void => {
                  this.searchOpen = !this.searchOpen;
                  if (!this.searchOpen) {
                    this.setQuery('');
                  }
                });
              })

              Row() {
                ToolbarAction({
                  icon: $r('sys.symbol.slider_horizontal_2'),
                  selected: this.model.layout !== 'grid' || this.model.sort !== 'default'
                })
              }
              .id('nodes-sort-btn')
              .focusable(true)
              .accessibilitySelected(this.model.layout !== 'grid' || this.model.sort !== 'default')
              .width(ThemeSpacing.touchMinHeight)
              .height(ThemeSpacing.touchMinHeight)
              .justifyContent(FlexAlign.Center)
              .accessibilityText('排序与视图')
              .onClick((): void => {
                this.showNodeSortSheet = true;
              })

              Row() {
                ToolbarAction({
                  icon: $r('sys.symbol.chevron_up_2'),
                  angle: this.anyGroupExpanded() ? 0 : 180
                })
              }
              .id('nodes-toggle-all-btn')
              .focusable(true)
              .width(ThemeSpacing.touchMinHeight)
              .height(ThemeSpacing.touchMinHeight)
              .justifyContent(FlexAlign.Center)
              .accessibilityText(this.anyGroupExpanded() ? '全部收起' : '全部展开')
              .onClick((): void => {
                if (this.searchQuery.trim().length > 0) {
                  this.collapsedMatches = this.anyGroupExpanded() ?
                    this.visibleIndexes().map((i: number): string => this.groups()[i].id) : [];
                } else {
                  const groups = this.groups();
                  this.getUIContext().animateTo({ curve: ThemeMotion.springStandard() }, (): void => {
                    this.controller?.toggleAllGroupsExpanded(groups);
                  });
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

      if (!isControlEnabled(this.core, 'groups')) {
        Column({ space: 6 }) {
          Text('节点组与延迟探测不可用')
            .fontSize(ThemeFont.rowLabel)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.statusWarn)
          Text(`当前内核 ABI（${this.core.bridgeAbiVersion.length > 0 ? this.core.bridgeAbiVersion : 'unavailable'}）未提供运行时策略组、选节点与探测接口。`)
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
      } else if (this.groups().length === 0) {
        if (this.isConnected && this.model.snapshot.runtimeGroupsState === 'loading') {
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
        } else if (this.isConnected && this.model.snapshot.runtimeGroupsState === 'error') {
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
                .enabled(!this.model.snapshot.nodesBusy)
                .onClick((): void => {
                  this.controller?.runLoadGroups();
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
                    .onClick((): void => { this.showNodeSortSheet = true; })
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
                group: this.groups()[gIdx],
                groupIndex: gIdx,
                expanded: this.isGroupExpanded(this.groups()[gIdx].id),
                widthBp: this.widthBp,
                nodeLayout: this.model.layout,
                nodeSortMode: this.model.sort,
                searchQuery: this.searchQuery,
                probing: this.model.snapshot.probingGroupId === this.groups()[gIdx].id,
                isConnected: this.isConnected,
                nodesBusy: this.model.snapshot.nodesBusy || (this.model.snapshot.probingGroupId.length > 0 &&
                  this.model.snapshot.probingGroupId !== this.groups()[gIdx].id),
                probeEnabled: isControlEnabled(this.core, 'probe'),
                nodeSelectionEnabled: isControlEnabled(this.core, 'nodeSelection'),
                nodeLatencyMap: this.model.snapshot.nodeLatencyMap,
                onToggleGroup: (groupId: string): void => {
                  this.toggleGroup(groupId);
                },
                onSelectNode: (groupId: string, nodeId: string): void => {
                  this.controller?.runSelectNode(groupId, nodeId);
                },
                onProbeGroup: (target: NodeGroup): void => {
                  this.controller?.runProbeGroup(target, this.probeUrl);
                }
              })
            }
          }, (gIdx: number): string => `${gIdx}:${this.groups()[gIdx].id}`)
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
    .bindSheet($$this.showNodeSortSheet, this.buildNodeSortSheet(), {
      title: { title: '排序与视图' },
      height: SheetSize.FIT_CONTENT,
      preferType: isMediumOrLarger(this.widthBp) ? SheetType.CENTER : SheetType.BOTTOM,
      detents: [SheetSize.FIT_CONTENT],
      dragBar: true,
      showClose: true,
      backgroundColor: ThemeColors.bgCanvas
    })
  }
}
