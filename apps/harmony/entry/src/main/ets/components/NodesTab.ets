import { SettingsPresentation } from '../control/SettingsPresentation';
import { LengthMetrics } from '@kit.ArkUI';
import { ListSearchField } from './ListSearchField';
import { NodeSortSheet } from './NodeSortSheet';
import { ToolbarAction } from './ToolbarAction';
import {
  filteredNodeMembers, nodeGridColumns, resolveMemberLatency, sortedNodeMembers, visibleNodeIndexes
} from '../control/NodeList';
import { ProfileEmptyState } from './ProfileEmptyState';
import {
  tr, CoreDescriptor, GroupMember, isControlEnabled, NodeGroup, NodeLayoutMode, NodeSortMode, SessionPreferencesStore,
  StructuredLatency, UiNodesController, UiNodesState
} from '@proxypane/contract';
import {
  tabHeaderPadding,
  tabHeaderMinHeight,
  nodeGridColumnLimit,
  isLargeBreakpoint,
  isMediumOrLarger,
  formatLatencyText, latencyColor,
  pageCardGap,
  pageSidePadding,
  tabBottomPadding,
  ThemeColors,
  ThemeFont,
  ThemeMotion,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';

function groupInset(widthBp: WidthBreakpoint): number {
  if (isLargeBreakpoint(widthBp)) return 24;
  return isMediumOrLarger(widthBp) ? ThemeSpacing.cardPadding : 12;
}

function gridGap(widthBp: WidthBreakpoint): number {
  if (isLargeBreakpoint(widthBp)) return 16;
  return isMediumOrLarger(widthBp) ? 12 : 8;
}

interface MemberCell {
  id: string;
  idx: number;
}

interface MemberChunkRow {
  key: string;
  cells: MemberCell[];
  padIndexes: number[];
}

@ComponentV2
struct NodeListRow {
  @Param inset: number = ThemeSpacing.cardPadding;
  @Param memberId: string = '';
  @Param memberType: string = '';
  @Param selected: boolean = false;
  @Param latencyText: string = '';
  @Param latencyColor: Resource = ThemeColors.textMuted;
  @Param rowId: string = '';
  @Param showDivider: boolean = false;
  @Param canSelect: boolean = false;
  @Event onSelect: () => void = (): void => {};

  build() {
    Column() {
      if (this.showDivider) {
        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)
          .margin({ left: this.inset + 32, right: this.inset })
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
      .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
      .padding({ left: this.inset, right: this.inset, top: 10, bottom: 10 })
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

@ComponentV2
struct NodeGroupCard {
  @Require @Param columns: number;
  @Require @Param group: NodeGroup;
  @Param groupIndex: number = 0;
  @Param expanded: boolean = false;
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Param nodeLayout: NodeLayoutMode = 'grid';
  @Param nodeSortMode: NodeSortMode = 'default';
  @Param searchQuery: string = '';
  @Param probing: boolean = false;
  @Param isConnected: boolean = false;
  @Param nodesBusy: boolean = false;
  @Param probeEnabled: boolean = true;
  @Param nodeSelectionEnabled: boolean = true;
  @Param nodeLatencyMap: Record<string, StructuredLatency> = {};

  @Event onToggleGroup: (groupId: string) => void = (): void => {};
  @Event onSelectNode: (groupId: string, nodeId: string) => void = (): void => {};
  @Event onProbeGroup: (group: NodeGroup) => void = (): void => {};

  private groupCount(): string {
    const count = filteredNodeMembers(this.group, this.searchQuery, this.nodeSortMode,
      this.nodeSortMode === 'hide_timeout' ? this.nodeLatencyMap : {}).length;
    const total = this.group.members.length;
    const label = count === total ? String(total) : `${count} / ${total}`;
    return isMediumOrLarger(this.widthBp) ? tr('node_count', [label]) : label;
  }

  @Computed
  get members(): GroupMember[] {
    return sortedNodeMembers(this.group, this.searchQuery, this.nodeSortMode,
      this.nodeSortMode === 'default' ? {} : this.nodeLatencyMap);
  }

  private chunkMembers(members: GroupMember[], columns: number): MemberChunkRow[] {
    const rows: MemberChunkRow[] = [];
    for (let i = 0; i < members.length; i += columns) {
      const cells: MemberCell[] = [];
      for (let c = 0; c < columns && i + c < members.length; c++) {
        const m = members[i + c];
        cells.push({ id: m.id, idx: i + c });
      }
      const padIndexes: number[] = [];
      for (let p = cells.length; p < columns; p++) {
        padIndexes.push(p);
      }
      rows.push({
        // A retained row captures only positions and IDs. Read metadata from the current projection.
        key: `${columns}:${JSON.stringify(cells)}`,
        cells: cells,
        padIndexes: padIndexes
      });
    }
    return rows;
  }

  private canSelectMember(): boolean {
    return this.group.selectable && this.nodeSelectionEnabled && !this.nodesBusy;
  }

  private latencyAt(index: number): StructuredLatency | undefined {
    const member = this.members[index];
    return member ? resolveMemberLatency(member, this.nodeLatencyMap) : undefined;
  }

  private cellLatency(cell: MemberCell): string {
    return formatLatencyText(this.latencyAt(cell.idx));
  }

  // Rows retain their cells across selection and probe updates. Read reactive
  // group and latency properties here, rather than capturing their initial values.
  @Builder
  private buildNodeGridTile(cell: MemberCell) {
    Column({ space: 6 }) {
      Row({ space: 4 }) {
        Text(cell.id)
          .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.rowLabel : ThemeFont.rowValue)
          .fontWeight(FontWeight.Regular)
          .fontColor(ThemeColors.textPrimary)
          .maxLines(isMediumOrLarger(this.widthBp) ? 2 : 1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)
        if (this.group.selected === cell.id) {
          SymbolGlyph($r('sys.symbol.checkmark'))
            .fontSize(isMediumOrLarger(this.widthBp) ? 18 : 14)
            .fontColor([ThemeColors.accentText])
        }
      }
      .width('100%')

      Row({ space: 6 }) {
        Text(this.members[cell.idx]?.type ?? '')
          .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.body : 11.5)
          .fontColor(ThemeColors.textMuted)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .constraintSize({ maxWidth: this.cellLatency(cell).length > 0 ? '60%' : '100%' })
          .flexShrink(1)

        if (this.cellLatency(cell).length > 0) {
          Divider().vertical(true).height(10).color(ThemeColors.divider)
          Text(this.cellLatency(cell))
            .fontSize(ThemeFont.caption)
            .maxLines(1)
            .flexShrink(0)
            .fontWeight(FontWeight.Medium)
            .fontColor(latencyColor(this.latencyAt(cell.idx)))
            .fontFeature("'tnum' 1")
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .id(`node-${this.groupIndex}-${cell.idx}`)
    .layoutWeight(1)
    .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) ? 76 : 58 })
    .padding(isMediumOrLarger(this.widthBp) ? { left: 16, right: 16, top: 12, bottom: 12 } :
      { left: 9, right: 9, top: 7, bottom: 8 })
    .borderRadius(ThemeRadius.tile)
    .backgroundColor(this.group.selected === cell.id ? ThemeColors.tileSelectedBg : (isMediumOrLarger(this.widthBp) ? ThemeColors.bgSub : Color.Transparent))
    .border({ width: 1, color: this.group.selected === cell.id ? ThemeColors.tileSelectedRing : Color.Transparent })
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.Center)
    .enabled(this.canSelectMember())
    .accessibilitySelected(this.group.selected === cell.id)
    .hoverEffect(this.canSelectMember() ? HoverEffect.Highlight : HoverEffect.None)
    .accessibilityText(`${cell.id} ${this.members[cell.idx]?.type ?? ''} ${this.cellLatency(cell)}${this.group.selected === cell.id ? tr('current_node_suffix') : ''}`)
    .onClick((): void => {
      if (this.canSelectMember()) {
        this.onSelectNode(this.group.id, cell.id);
      }
    })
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
              Text(this.group.selectable ? tr('node_selected', [String(this.group.selected)]) :
                (this.group.selected.length > 0 ? tr('node_auto_selection', [String(this.group.selected)]) : tr('auto')))
                .fontSize(isMediumOrLarger(this.widthBp) ? 13.5 : 12.5)
                .fontColor(ThemeColors.textMuted)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .margin({ left: isMediumOrLarger(this.widthBp) ? 18 : 0, top: isMediumOrLarger(this.widthBp) ? 0 : 3 })
            }
          }
          .layoutWeight(1)
          .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) ? 68 : 71 })
          .padding({ left: isLargeBreakpoint(this.widthBp) ? 24 : 16, right: 6, top: 10, bottom: 10 })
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
                Row() {
                  if (this.probing) {
                    LoadingProgress()
                      .width(16)
                      .height(16)
                      .color(ThemeColors.accentText)
                  } else {
                    SymbolGlyph($r('sys.symbol.bolt'))
                      .fontSize(16)
                      .fontColor([this.isConnected && !this.nodesBusy ?
                        ThemeColors.textSecondary : ThemeColors.textMuted])
                  }
                }
                .width(32)
                .height(32)
                .borderRadius(ThemeRadius.pill)
                .backgroundColor(ThemeColors.bgSub)
                .justifyContent(FlexAlign.Center)
              }
              .id(`probe-group-${this.groupIndex}`)
              .width(ThemeSpacing.touchMinHeight)
              .height(ThemeSpacing.touchMinHeight)
              .justifyContent(FlexAlign.Center)
              .enabled(this.isConnected && !this.nodesBusy)
              .opacity(this.isConnected && !this.nodesBusy ? 1 : 0.45)
              .hoverEffect(this.isConnected && !this.nodesBusy ? HoverEffect.Highlight : HoverEffect.None)
              .accessibilityText(tr('test_group_latency', [String(this.group.id)]))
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
            .accessibilityText(this.expanded ? tr('collapse_group', [String(this.group.id)]) : tr('expand_group', [String(this.group.id)]))
            .onClick((): void => {
              this.onToggleGroup(this.group.id);
            })
          }
          .padding({ right: isLargeBreakpoint(this.widthBp) ? 10 : 4 })
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')

        if (this.expanded) {
          Column() {
            if (this.group.members.length === 0) {
              Divider()
                .strokeWidth('1px')
                .color(ThemeColors.divider)
              Text(tr('no_matching_nodes'))
                .fontSize(ThemeFont.alert)
                .fontColor(ThemeColors.textMuted)
                .textAlign(TextAlign.Center)
                .padding({ top: 18, bottom: 18, left: 16, right: 16 })
                .width('100%')
            } else if (this.nodeLayout === 'grid') {
              Column({ space: gridGap(this.widthBp) }) {
                Divider().strokeWidth('1px').color(ThemeColors.divider)
                ForEach(this.chunkMembers(this.members, this.columns), (row: MemberChunkRow): void => {
                  Flex({ alignItems: ItemAlign.Stretch, space: { main: LengthMetrics.vp(gridGap(this.widthBp)) } }) {
                    ForEach(row.cells, (cell: MemberCell): void => {
                      this.buildNodeGridTile(cell)
                    }, (cell: MemberCell, index: number): string => `${index}:${cell.id}`)

                    ForEach(row.padIndexes, (_: number): void => {
                      Blank().layoutWeight(1)
                    }, (padIdx: number): string => `pad-${padIdx}`)
                  }
                  .width('100%')
                }, (row: MemberChunkRow): string => row.key)
              }
              .width('100%')
              .padding({
                left: groupInset(this.widthBp), right: groupInset(this.widthBp), bottom: groupInset(this.widthBp)
              })
            } else {
              Divider()
                .strokeWidth('1px')
                .color(ThemeColors.divider)
              Column() {
                ForEach(this.members,
                  (member: GroupMember, mIdx: number): void => {
                    NodeListRow({
                      inset: isLargeBreakpoint(this.widthBp) ? 24 : ThemeSpacing.cardPadding,
                      memberId: member.id,
                      memberType: this.members[mIdx]?.type ?? '',
                      selected: this.group.selected === member.id,
                      latencyText: formatLatencyText(this.latencyAt(mIdx)),
                      latencyColor: latencyColor(this.latencyAt(mIdx)),
                      rowId: `node-${this.groupIndex}-${mIdx}`,
                      showDivider: mIdx > 0,
                      canSelect: this.canSelectMember(),
                      onSelect: (): void => {
                        this.onSelectNode(this.group.id, member.id);
                      }
                    })
                  },
                  (member: GroupMember, index: number): string => `${index}:${member.id}`)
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
      .id(`node-group-${this.groupIndex}`)
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
  }
}

// The controller owns the groups and operations. The view keeps the last projection
// and the offline revision that may be shown during the first online read.
@ObservedV2
export class NodesPresentation {
  @Trace snapshot: UiNodesState = {
    nodeGroups: [], offlineNodeGroups: [], runtimeGroupsState: 'idle', memberTypeMap: {},
    nodeLatencyMap: {}, expandedGroupIds: [], nodesBusy: false,
    nodesProbeBusy: false, probingGroupId: ''
  };
  @Trace offlineRef: string = '';
  @Trace initialSync: boolean = false;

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

@ObservedV2
export class NodeDisplay {
  @Trace layout: NodeLayoutMode = 'grid';
  @Trace sort: NodeSortMode = 'default';
}

@ComponentV2
export struct NodesTab {
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Param fontScale: number = 1;
  @Local private listWidth: number = 0;
  @Param profilesCount: number = 0;
  @Param profileError: string = '';
  @Param isConnected: boolean = false;
  @Require @Param groups: NodeGroup[];
  @Require @Param snapshot: UiNodesState;
  @Require @Param core: CoreDescriptor;
  @Require @Param display: NodeDisplay;
  @Param controller: UiNodesController | undefined = undefined;
  @Param prefs: SessionPreferencesStore | undefined = undefined;
  @Require @Param settings: SettingsPresentation;
  @Local private showNodeSortSheet: boolean = false;
  @Local private searchOpen: boolean = false;
  @Local private searchQuery: string = '';
  @Local private collapsedMatches: string[] = [];

  @Event onOpenAddProfile: () => void = (): void => {};
  @Event onImportLocal: () => void = (): void => {};
  @Event onSaveError: () => void = (): void => {};

  private gridColumns(): number {
    const width = this.listWidth - 2 * (pageSidePadding(this.widthBp) + groupInset(this.widthBp));
    return nodeGridColumns(width, nodeGridColumnLimit(this.widthBp), gridGap(this.widthBp), this.fontScale);
  }

  @Builder
  private buildNodeSortSheet() {
    NodeSortSheet({
      nodeLayout: this.display.layout,
      nodeSortMode: this.display.sort,
      onSetLayout: (mode: NodeLayoutMode): void => {
        this.display.layout = mode;
        this.prefs?.updateNodeLayout(mode).catch(() => { this.onSaveError(); });
        this.showNodeSortSheet = false;
      },
      onSetSort: (mode: NodeSortMode): void => {
        this.display.sort = mode;
        this.prefs?.updateNodeSortMode(mode).catch(() => { this.onSaveError(); });
        this.showNodeSortSheet = false;
      }
    })
  }

  private visibleIndexes(): number[] {
    return visibleNodeIndexes(this.groups, this.searchQuery, this.display.sort,
      this.display.sort === 'hide_timeout' ? this.snapshot.nodeLatencyMap : {});
  }

  private isGroupExpanded(groupId: string): boolean {
    return this.searchQuery.trim().length > 0 ? !this.collapsedMatches.includes(groupId) :
      this.snapshot.expandedGroupIds.includes(groupId);
  }

  private anyGroupExpanded(): boolean {
    return this.visibleIndexes().some((i: number): boolean => this.isGroupExpanded(this.groups[i].id));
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

  private showingStaleGroups(): boolean {
    return this.isConnected && this.snapshot.runtimeGroupsState === 'error';
  }

  build() {
    Column() {
      Row() {
        Text(tr('nodes'))
          .fontSize(ThemeFont.appTitle)
          .fontWeight(FontWeight.Bold)
          .fontColor(ThemeColors.textPrimary)
          .layoutWeight(1)

        if (isControlEnabled(this.core, 'groups') && this.profilesCount > 0 && this.groups.length > 0) {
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
            .accessibilityText(this.searchOpen ? tr('close_search') : tr('search_nodes'))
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
                selected: this.display.layout !== 'grid' || this.display.sort !== 'default'
              })
            }
            .id('nodes-sort-btn')
            .focusable(true)
            .accessibilitySelected(this.display.layout !== 'grid' || this.display.sort !== 'default')
            .width(ThemeSpacing.touchMinHeight)
            .height(ThemeSpacing.touchMinHeight)
            .justifyContent(FlexAlign.Center)
            .accessibilityText(tr('sort_view'))
            .onClick((): void => {
              this.showNodeSortSheet = true;
            })

            if (this.groups.length > 1) {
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
              .accessibilityText(this.anyGroupExpanded() ? tr('collapse_all') : tr('expand_all'))
              .onClick((): void => {
                if (this.searchQuery.trim().length > 0) {
                  this.collapsedMatches = this.anyGroupExpanded() ?
                    this.visibleIndexes().map((i: number): string => this.groups[i].id) : [];
                } else {
                  const groups = this.visibleIndexes().map((i: number): NodeGroup => this.groups[i]);
                  this.getUIContext().animateTo({ curve: ThemeMotion.springStandard() }, (): void => {
                    this.controller?.toggleAllGroupsExpanded(groups);
                  });
                }
              })
            }
          }
        }
      }
      .width('100%')
      .constraintSize({ minHeight: tabHeaderMinHeight(this.widthBp) })
      .padding(tabHeaderPadding(this.widthBp))

      if (!isControlEnabled(this.core, 'groups')) {
        Column({ space: 6 }) {
          Text(tr('groups_and_latency_tests_unavailable'))
            .fontSize(ThemeFont.rowLabel)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.statusWarn)
          Text(tr('groups_abi_unavailable', [String(this.core.bridgeAbiVersion.length > 0 ? this.core.bridgeAbiVersion : tr('unavailable'))]))
            .fontSize(ThemeFont.caption)
            .fontColor(ThemeColors.textSecondary)
        }
        .padding(16)
        .margin({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp), top: 4 })
        .backgroundColor(ThemeColors.alertAmberBg)
        .borderRadius(ThemeRadius.card)
        .alignItems(HorizontalAlign.Start)
      } else if (this.profilesCount === 0) {
        ProfileEmptyState({
          widthBp: this.widthBp,
          icon: $r('sys.symbol.worldclock'),
          errorId: 'nodes-profile-error-banner',
          errorText: this.profileError,
          addId: 'nodes-empty-add-btn',
          importId: 'nodes-empty-import-btn',
          onOpenAddProfile: this.onOpenAddProfile,
          onImportLocal: this.onImportLocal
        })
      } else if (this.groups.length === 0) {
        if (this.isConnected && this.snapshot.runtimeGroupsState === 'loading') {
          Column() {
            Column({ space: 12 }) {
              LoadingProgress()
                .width(32)
                .height(32)
                .color(ThemeColors.accentText)

              Text(tr('loading_nodes'))
                .fontSize(17)
                .fontWeight(FontWeight.Bold)
                .fontColor(ThemeColors.textPrimary)

              Text(tr('syncing_nodes'))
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
          .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp),
            bottom: tabBottomPadding(this.widthBp) })
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
        } else if (this.isConnected && this.snapshot.runtimeGroupsState === 'error') {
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

              Text(tr('could_not_load_nodes'))
                .fontSize(17)
                .fontWeight(FontWeight.Bold)
                .fontColor(ThemeColors.textPrimary)

              Text(tr('groups_read_failed'))
                .fontSize(ThemeFont.body)
                .fontColor(ThemeColors.textSecondary)
                .textAlign(TextAlign.Center)
                .lineHeight(20)
                .margin({ bottom: 8 })

              Button(tr('reload_nodes'))
                .id('nodes-reload-btn')
                .height(ThemeSpacing.touchMinHeight)
                .padding({ left: 24, right: 24 })
                .borderRadius(ThemeRadius.pill)
                .fontSize(ThemeFont.button)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.onAccent)
                .backgroundColor(ThemeColors.accentFill)
                .enabled(!this.snapshot.nodesBusy)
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
          .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp),
            bottom: tabBottomPadding(this.widthBp) })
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

              Text(tr('no_groups_in_this_profile'))
                .fontSize(17)
                .fontWeight(FontWeight.Bold)
                .fontColor(ThemeColors.textPrimary)

              Text(tr('profile_auto_outbound'))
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
          .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp),
            bottom: tabBottomPadding(this.widthBp) })
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
        }
      } else {
        if (this.searchOpen) {
          Row() {
            ListSearchField({
              idPrefix: 'nodes',
              placeholder: tr('search_groups_nodes_or_protocols'),
              query: this.searchQuery,
              onChangeQuery: (value: string): void => { this.setQuery(value); },
              onClear: (): void => { this.setQuery(''); }
            })
          }
          .width('100%')
          .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp), bottom: 8 })
          .transition(ThemeMotion.slideFade(-8))
        }

        List({ space: pageCardGap(this.widthBp) }) {
          if (this.visibleIndexes().length === 0) {
            ListItem() {
              Column({ space: 10 }) {
                Column() {
                  SymbolGlyph($r('sys.symbol.magnifyingglass'))
                    .fontSize(22)
                    .fontColor([ThemeColors.textMuted])
                    .accessibilityLevel('no')
                }
                .width(48)
                .height(48)
                .borderRadius(ThemeRadius.pill)
                .backgroundColor(ThemeColors.bgCard)
                .justifyContent(FlexAlign.Center)
                .alignItems(HorizontalAlign.Center)
                .margin({ bottom: 4 })

                Text(tr('no_matching_groups_or_nodes'))
                  .fontSize(16.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.textPrimary)
                  .textAlign(TextAlign.Center)
                if (this.searchQuery.length > 0) {
                  Button(tr('clear_node_search'))
                    .height(38)
                    .padding({ left: 20, right: 20 })
                    .borderRadius(ThemeRadius.pill)
                    .fontSize(ThemeFont.body)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(ThemeColors.accentText)
                    .backgroundColor(ThemeColors.bgCard)
                    .margin({ top: 4 })
                    .onClick((): void => { this.setQuery(''); })
                } else {
                  Button(tr('adjust_filters'))
                    .height(38)
                    .padding({ left: 20, right: 20 })
                    .borderRadius(ThemeRadius.pill)
                    .fontSize(ThemeFont.body)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(ThemeColors.accentText)
                    .backgroundColor(ThemeColors.bgCard)
                    .margin({ top: 4 })
                    .onClick((): void => { this.showNodeSortSheet = true; })
                }
              }
              .width('100%')
              .padding({ top: 32, bottom: 32, left: 22, right: 22 })
              .alignItems(HorizontalAlign.Center)
            }
          }
          ForEach(this.visibleIndexes(), (gIdx: number): void => {
            ListItem() {
              // Read the state array so a reused card receives the latest selection.
              NodeGroupCard({
                columns: this.gridColumns(),
                group: this.groups[gIdx],
                groupIndex: gIdx,
                expanded: this.isGroupExpanded(this.groups[gIdx].id),
                widthBp: this.widthBp,
                nodeLayout: this.display.layout,
                nodeSortMode: this.display.sort,
                searchQuery: this.searchQuery,
                probing: this.snapshot.probingGroupId === this.groups[gIdx].id,
                isConnected: this.isConnected,
                // The controller serializes node commands. Keep sibling tiles stable during selection.
                nodesBusy: (this.snapshot.probingGroupId.length > 0 &&
                  this.snapshot.probingGroupId !== this.groups[gIdx].id),
                probeEnabled: isControlEnabled(this.core, 'probe'),
                nodeSelectionEnabled: isControlEnabled(this.core, 'nodeSelection'),
                nodeLatencyMap: this.snapshot.nodeLatencyMap,
                onToggleGroup: (groupId: string): void => {
                  this.toggleGroup(groupId);
                },
                onSelectNode: (groupId: string, nodeId: string): void => {
                  this.controller?.runSelectNode(groupId, nodeId);
                },
                onProbeGroup: (target: NodeGroup): void => {
                  this.controller?.runProbeGroup(target, this.settings.nodeProbeUrl);
                }
              })
            }
          }, (gIdx: number): string => `${gIdx}:${this.groups[gIdx].id}`)
        }
        .layoutWeight(1)
        .width('100%')
        .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp) })
        .onSizeChange((_old: SizeOptions, size: SizeOptions): void => {
          const width = Number(size.width);
          if (width > 0 && width !== this.listWidth) this.listWidth = width;
        })
        .contentStartOffset(4)
        .contentEndOffset(this.showingStaleGroups() ? 8 : tabBottomPadding(this.widthBp))
        .scrollBar(BarState.Off)

        if (this.showingStaleGroups()) {
          Row({ space: 8 }) {
            Text(tr('refresh_failed_showing_previous_entries'))
              .fontSize(ThemeFont.caption)
              .fontColor(ThemeColors.statusWarn)
              .layoutWeight(1)
            Button(tr('retry'), { buttonStyle: ButtonStyleMode.TEXTUAL })
              .id('nodes-refresh-retry')
              .height(ThemeSpacing.touchMinHeight)
              .constraintSize({ minWidth: ThemeSpacing.touchMinHeight })
              .fontColor(ThemeColors.accentText)
              .accessibilityText(tr('reload_nodes'))
              .onClick((): void => { this.controller?.runLoadGroups(); })
          }
          .id('nodes-refresh-status')
          .constraintSize({ maxWidth: 480 })
          .padding({ left: 16, right: 8, top: 4, bottom: 4 })
          .backgroundColor(ThemeColors.bgCard)
          .borderRadius(ThemeRadius.card)
          .margin({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp),
            bottom: tabBottomPadding(this.widthBp) })
        }
      }
    }
    .width('100%')
    .height('100%')
    .bindSheet(this.showNodeSortSheet, this.buildNodeSortSheet(), {
      title: { title: tr('sort_view') },
      height: SheetSize.FIT_CONTENT,
      preferType: isMediumOrLarger(this.widthBp) ? SheetType.CENTER : SheetType.BOTTOM,
      detents: [SheetSize.FIT_CONTENT],
      dragBar: true,
      onWillDismiss: (action: DismissSheetAction): void => {
        this.showNodeSortSheet = false;
        action.dismiss();
      },
      showClose: true,
      backgroundColor: ThemeColors.bgCanvas
    })
  }
}
