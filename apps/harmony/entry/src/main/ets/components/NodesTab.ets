import {
  compareLatencyAsc, GroupMember, NodeGroup, NodeLayoutMode, NodeSortMode, StructuredLatency
} from '@proxypane/contract';
import {
  headerBottomPadding,
  headerTopPadding,
  tabHeaderMinHeight,
  nodeGridColumns,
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

@Component
struct NodeGridTile {
  @Prop memberId: string = '';
  @Prop memberType: string = '';
  @Prop selected: boolean = false;
  @Prop latencyText: string = '';
  @Prop latencyColor: Resource = ThemeColors.textMuted;
  @Prop tileId: string = '';
  @Prop canSelect: boolean = false;
  onSelect: () => void = (): void => {};

  build() {
    Column({ space: 6 }) {
      Text(this.memberId)
        .fontSize(ThemeFont.rowValue)
        .fontWeight(this.selected ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(ThemeColors.textPrimary)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')

      Row({ space: 6 }) {
        Text(this.memberType.length > 0 ? this.memberType : 'outbound')
          .fontSize(11.5)
          .fontColor(ThemeColors.textSecondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)

        if (this.latencyText.length > 0) {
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
    .constraintSize({ minHeight: 58 })
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .borderRadius(13)
    .backgroundColor(this.selected ? ThemeColors.tileSelectedBg : ThemeColors.bgSub)
    .border({
      width: 1,
      color: this.selected ? ThemeColors.tileSelectedRing : Color.Transparent
    })
    .animation(ThemeMotion.colorFast())
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.SpaceBetween)
    .hoverEffect(HoverEffect.Highlight)
    .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.97 })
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
            .fontWeight(this.selected ? FontWeight.Medium : FontWeight.Regular)
            .fontColor(ThemeColors.textPrimary)
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })

          if (this.memberType.length > 0) {
            Text(this.memberType)
              .fontSize(ThemeFont.caption)
              .fontColor(ThemeColors.textMuted)
              .maxLines(1)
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
      .hoverEffect(HoverEffect.Highlight)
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

  private selectedMember(): GroupMember | undefined {
    for (let i = 0; i < this.group.members.length; i++) {
      if (this.group.members[i].id === this.group.selected) {
        return this.group.members[i];
      }
    }
    return undefined;
  }

  private filteredSortedMembers(): GroupMember[] {
    const q = this.searchQuery.trim().toLowerCase();
    const filtered: GroupMember[] = [];
    for (let i = 0; i < this.group.members.length; i++) {
      const m = this.group.members[i];
      if (this.nodeSortMode === 'hide_timeout') {
        const lat = resolveMemberLatency(m, this.nodeLatencyMap);
        if (lat.status === 'timeout' || lat.status === 'error') {
          continue;
        }
      }
      if (q.length > 0 &&
        m.id.toLowerCase().indexOf(q) < 0 &&
        m.type.toLowerCase().indexOf(q) < 0) {
        continue;
      }
      filtered.push(m);
    }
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
          Column({ space: 3 }) {
            Row({ space: 6 }) {
              Text(this.group.id)
                .fontSize(ThemeFont.rowLabel)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.textPrimary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: this.group.selectable ? '100%' : '78%' })

              if (!this.group.selectable) {
                Text('自动')
                  .fontSize(ThemeFont.tabLabel)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.textMuted)
                  .backgroundColor(ThemeColors.bgSub)
                  .borderRadius(6)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 })
              }
            }
            .width('100%')

            if (!this.expanded && this.group.selected.length > 0) {
              Row({ space: 6 }) {
                Text(`已选 ${this.group.selected}`)
                  .fontSize(12.5)
                  .fontColor(ThemeColors.textSecondary)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .constraintSize({ maxWidth: '75%' })

                if (this.selectedMember() !== undefined &&
                  formatLatencyText(resolveMemberLatency(this.selectedMember() as GroupMember,
                    this.nodeLatencyMap)).length > 0) {
                  Text(formatLatencyText(resolveMemberLatency(this.selectedMember() as GroupMember,
                    this.nodeLatencyMap)))
                    .fontSize(12.5)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(pickLatencyColor(resolveMemberLatency(this.selectedMember() as GroupMember,
                      this.nodeLatencyMap)))
                    .fontFeature("'tnum' 1")
                }
              }
              .width('100%')
            }
          }
          .layoutWeight(1)
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 14, right: 6, top: 10, bottom: 10 })
          .alignItems(HorizontalAlign.Start)
          .justifyContent(FlexAlign.Center)
          .onClick((): void => {
            this.onToggleGroup(this.group.id);
          })

          Row() {
            Text(`${this.group.members.length}`)
              .fontSize(ThemeFont.caption)
              .fontWeight(FontWeight.Medium)
              .fontColor(ThemeColors.textSecondary)
              .fontFeature("'tnum' 1")
              .height(22)
              .constraintSize({ minWidth: 24 })
              .padding({ left: 7, right: 7 })
              .borderRadius(ThemeRadius.pill)
              .backgroundColor(ThemeColors.bgSub)
              .textAlign(TextAlign.Center)
              .margin({ right: 2 })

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
            if (this.filteredSortedMembers().length === 0) {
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
              Column({ space: 8 }) {
                ForEach(this.chunkMembers(this.filteredSortedMembers(),
                  nodeGridColumns(this.widthBp)), (row: MemberChunkRow): void => {
                  Row({ space: 8 }) {
                    ForEach(row.cells, (cell: MemberCell): void => {
                      NodeGridTile({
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
              .padding({ left: 12, right: 12, top: 2, bottom: 12 })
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

  onOpenAddProfile: () => void = (): void => {};
  onImportLocal: () => void = (): void => {};
  onOpenSortSheet: () => void = (): void => {};
  onToggleGroup: (groupId: string) => void = (): void => {};
  onToggleAllGroups: () => void = (): void => {};
  onSelectNode: (groupId: string, nodeId: string) => void = (): void => {};
  onProbeGroup: (group: NodeGroup) => void = (): void => {};
  onReloadGroups: () => void = (): void => {};

  private isGroupExpanded(groupId: string): boolean {
    return this.expandedGroupIds.indexOf(groupId) >= 0;
  }

  private anyGroupExpanded(): boolean {
    for (let i = 0; i < this.groups.length; i++) {
      if (this.expandedGroupIds.indexOf(this.groups[i].id) >= 0) {
        return true;
      }
    }
    return false;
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
                    this.searchQuery = '';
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
                  SymbolGlyph($r('sys.symbol.chevron_down'))
                    .fontSize(18)
                    .fontColor([ThemeColors.textPrimary])
                    .rotate({ angle: this.anyGroupExpanded() ? 180 : 0 })
                    .animation({ curve: ThemeMotion.springStandard() })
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
                this.onToggleAllGroups();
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

            Text('暂无可用节点')
              .fontSize(17)
              .fontWeight(FontWeight.Bold)
              .fontColor(ThemeColors.textPrimary)

            Text('添加订阅链接或导入本地配置文件后，即可在此选择节点')
              .fontSize(ThemeFont.body)
              .fontColor(ThemeColors.textSecondary)
              .textAlign(TextAlign.Center)
              .lineHeight(20)
              .margin({ bottom: 8 })

            Column({ space: 10 }) {
              Button('添加订阅链接')
                .id('nodes-empty-add-btn')
                .width('100%')
                .height(ThemeSpacing.touchMinHeight)
                .borderRadius(ThemeRadius.pill)
                .fontSize(ThemeFont.button)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.onAccent)
                .backgroundColor(ThemeColors.accentFill)
                .onClick((): void => {
                  this.onOpenAddProfile();
                })

              Button('从本地文件导入')
                .id('nodes-empty-import-btn')
                .width('100%')
                .height(ThemeSpacing.touchMinHeight)
                .borderRadius(ThemeRadius.pill)
                .fontSize(ThemeFont.button)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.accentText)
                .backgroundColor(ThemeColors.bgSub)
                .onClick((): void => {
                  this.onImportLocal();
                })
            }
            .width('100%')
            .constraintSize({ maxWidth: 240 })
          }
          .width('100%')
          .padding({ top: 36, bottom: 36, left: 22, right: 22 })
          .backgroundColor(ThemeColors.bgCard)
          .borderRadius(ThemeRadius.card)
          .alignItems(HorizontalAlign.Center)
        }
        .layoutWeight(1)
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 24 })
        .justifyContent(FlexAlign.Center)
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

              TextInput({ placeholder: '搜索节点名称或协议', text: this.searchQuery })
                .id('nodes-search-input')
                .layoutWeight(1)
                .height(ThemeSpacing.touchMinHeight)
                .backgroundColor(Color.Transparent)
                .fontColor(ThemeColors.textPrimary)
                .placeholderColor(ThemeColors.textMuted)
                .padding(0)
                .onChange((value: string): void => {
                  this.searchQuery = value;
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
                  this.searchQuery = '';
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
          ForEach(this.groups, (group: NodeGroup, gIdx: number): void => {
            ListItem() {
              // Read the state array so a reused card receives the latest selection.
              NodeGroupCard({
                group: this.groups[gIdx],
                groupIndex: gIdx,
                expanded: this.isGroupExpanded(group.id),
                widthBp: this.widthBp,
                nodeLayout: this.nodeLayout,
                nodeSortMode: this.nodeSortMode,
                searchQuery: this.searchQuery,
                probing: this.probingGroupId === group.id,
                isConnected: this.isConnected,
                nodesBusy: this.nodesBusy || (this.probingGroupId.length > 0 && this.probingGroupId !== group.id),
                probeEnabled: this.probeEnabled,
                nodeSelectionEnabled: this.nodeSelectionEnabled,
                nodeLatencyMap: this.nodeLatencyMap,
                onToggleGroup: (groupId: string): void => {
                  this.onToggleGroup(groupId);
                },
                onSelectNode: (groupId: string, nodeId: string): void => {
                  this.onSelectNode(groupId, nodeId);
                },
                onProbeGroup: (target: NodeGroup): void => {
                  this.onProbeGroup(target);
                }
              })
            }
          }, (group: NodeGroup, gIdx: number): string => `${gIdx}:${group.id}`)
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
