import {
  compareLatencyAsc, GroupMember, NodeGroup, NodeLayoutMode, NodeSortMode, StructuredLatency
} from '@proxypane/contract';
import {
  isLargeBreakpoint,
  isMediumOrLarger,
  nodeGridColumns,
  tabBottomPadding,
  ThemeColors,
  ThemeFont,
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

  private groupMembersFingerprint(group: NodeGroup): string {
    const parts: string[] = [group.selectable ? '1' : '0'];
    for (let i = 0; i < group.members.length; i++) {
      const m = group.members[i];
      parts.push(`${m.id}:${m.type}`);
    }
    return parts.join(',');
  }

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

  private memberLatency(member: GroupMember): StructuredLatency {
    const mapped = this.nodeLatencyMap[member.id];
    if (mapped !== undefined) {
      return mapped;
    }
    if (member.delayMs !== null && Number.isFinite(member.delayMs) && member.delayMs >= 0) {
      return { status: 'ok', delayMs: Math.floor(member.delayMs), errorCode: '' };
    }
    return { status: 'unprobed', delayMs: null, errorCode: '' };
  }

  private latencyLabel(lat: StructuredLatency): string {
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

  private latencyColor(lat: StructuredLatency): Resource {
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

  private selectedMemberInGroup(group: NodeGroup): GroupMember | undefined {
    for (let i = 0; i < group.members.length; i++) {
      if (group.members[i].id === group.selected) {
        return group.members[i];
      }
    }
    return undefined;
  }

  private filteredSortedMembers(members: GroupMember[]): GroupMember[] {
    const q = this.searchQuery.trim().toLowerCase();
    const filtered: GroupMember[] = [];
    for (let i = 0; i < members.length; i++) {
      const m = members[i];
      if (this.nodeSortMode === 'hide_timeout') {
        const lat = this.memberLatency(m);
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
        compareLatencyAsc(this.memberLatency(a), this.memberLatency(b)));
    }
    return filtered;
  }

  private contentMaxWidth(): Length {
    if (this.nodeLayout === 'grid') {
      if (isLargeBreakpoint(this.widthBp)) {
        return 1120;
      }
      if (isMediumOrLarger(this.widthBp)) {
        return 760;
      }
      return '100%';
    }
    return isMediumOrLarger(this.widthBp) ? 760 : '100%';
  }

  private chunkMembers(group: NodeGroup, members: GroupMember[], columns: number): MemberChunkRow[] {
    const rows: MemberChunkRow[] = [];
    for (let i = 0; i < members.length; i += columns) {
      const cells: MemberCell[] = [];
      const keyParts: string[] = [];
      for (let c = 0; c < columns && i + c < members.length; c++) {
        const m = members[i + c];
        const lat = this.latencyLabel(this.memberLatency(m));
        cells.push({ member: m, idx: i + c });
        keyParts.push(`${m.id}:${m.type}:${group.selected === m.id}:${lat}`);
      }
      const padIndexes: number[] = [];
      for (let p = cells.length; p < columns; p++) {
        padIndexes.push(p);
      }
      rows.push({
        key: `${columns}:${keyParts.join('|')}:${padIndexes.length}`,
        cells: cells,
        padIndexes: padIndexes
      });
    }
    return rows;
  }

  @Builder
  private buildNodeTile(group: NodeGroup, gIdx: number, member: GroupMember, mIdx: number) {
    Column({ space: 6 }) {
      Text(member.id)
        .fontSize(ThemeFont.rowValue)
        .fontWeight(group.selected === member.id ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(ThemeColors.textPrimary)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .width('100%')

      Row({ space: 6 }) {
        Text(member.type.length > 0 ? member.type : 'outbound')
          .fontSize(11.5)
          .fontColor(ThemeColors.textSecondary)
          .maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .layoutWeight(1)

        if (this.latencyLabel(this.memberLatency(member)).length > 0) {
          Text(this.latencyLabel(this.memberLatency(member)))
            .fontSize(ThemeFont.caption)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.latencyColor(this.memberLatency(member)))
            .fontFeature("'tnum' 1")
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)
    }
    .id(`node-${gIdx}-${mIdx}`)
    .layoutWeight(1)
    .constraintSize({ minHeight: 58 })
    .padding({ left: 12, right: 12, top: 10, bottom: 10 })
    .borderRadius(13)
    .backgroundColor(group.selected === member.id ? ThemeColors.tileSelectedBg : ThemeColors.bgSub)
    .border({
      width: 1,
      color: group.selected === member.id ? ThemeColors.tileSelectedRing : Color.Transparent
    })
    .alignItems(HorizontalAlign.Start)
    .justifyContent(FlexAlign.SpaceBetween)
    .hoverEffect(HoverEffect.Highlight)
    .onClick((): void => {
      if (group.selectable && this.nodeSelectionEnabled && !this.nodesBusy) {
        this.onSelectNode(group.id, member.id);
      }
    })
  }

  @Builder
  private buildNodeRow(group: NodeGroup, gIdx: number, member: GroupMember, mIdx: number) {
    Row({ space: 12 }) {
      Row() {
        if (group.selected === member.id) {
          SymbolGlyph($r('sys.symbol.checkmark'))
            .fontSize(18)
            .fontColor([ThemeColors.accentText])
        }
      }
      .width(20)
      .justifyContent(FlexAlign.Center)

      Column({ space: 2 }) {
        Text(member.id)
          .fontSize(ThemeFont.button)
          .fontWeight(group.selected === member.id ? FontWeight.Medium : FontWeight.Regular)
          .fontColor(ThemeColors.textPrimary)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })

        if (member.type.length > 0) {
          Text(member.type)
            .fontSize(ThemeFont.caption)
            .fontColor(ThemeColors.textMuted)
            .maxLines(1)
        }
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      if (this.latencyLabel(this.memberLatency(member)).length > 0) {
        Text(this.latencyLabel(this.memberLatency(member)))
          .fontSize(ThemeFont.body)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.latencyColor(this.memberLatency(member)))
          .fontFeature("'tnum' 1")
      }
    }
    .id(`node-${gIdx}-${mIdx}`)
    .width('100%')
    .constraintSize({ minHeight: 50 })
    .padding({ left: 16, right: 16, top: 10, bottom: 10 })
    .hoverEffect(HoverEffect.Highlight)
    .onClick((): void => {
      if (group.selectable && this.nodeSelectionEnabled && !this.nodesBusy) {
        this.onSelectNode(group.id, member.id);
      }
    })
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
              .onClick((): void => {
                this.searchOpen = !this.searchOpen;
                if (!this.searchOpen) {
                  this.searchQuery = '';
                }
              })

              Row() {
                Row() {
                  SymbolGlyph($r('sys.symbol.slider_horizontal_2'))
                    .fontSize(18)
                    .fontColor([(this.nodeLayout !== 'grid' || this.nodeSortMode !== 'default') ?
                      ThemeColors.accentText : ThemeColors.textPrimary])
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
              .onClick((): void => {
                this.onOpenSortSheet();
              })

              Row() {
                Row() {
                  SymbolGlyph(this.anyGroupExpanded() ?
                    $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
                    .fontSize(18)
                    .fontColor([ThemeColors.textPrimary])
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
              .onClick((): void => {
                this.onToggleAllGroups();
              })
            }
          }
        }
        .width('100%')
        .constraintSize({ minHeight: 52, maxWidth: this.contentMaxWidth() })
        .padding({ left: 18, right: 12, top: 6, bottom: 8 })
      }
      .width('100%')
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
            .constraintSize({ maxWidth: this.contentMaxWidth() })
            .height(ThemeSpacing.touchMinHeight)
            .padding({ left: 14, right: 6 })
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.pill)
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 8 })
          .justifyContent(FlexAlign.Center)
        }

        List({ space: ThemeSpacing.cardGap }) {
          ForEach(this.groups, (group: NodeGroup, gIdx: number): void => {
            ListItem() {
              Column() {
                Column() {
                Row() {
                  Column({ space: 3 }) {
                    Row({ space: 6 }) {
                      Text(group.id)
                        .fontSize(ThemeFont.rowLabel)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(ThemeColors.textPrimary)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .constraintSize({ maxWidth: group.selectable ? '100%' : '78%' })

                      if (!group.selectable) {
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

                    if (!this.isGroupExpanded(group.id) && group.selected.length > 0) {
                      Row({ space: 6 }) {
                        Text(`已选 ${group.selected}`)
                          .fontSize(12.5)
                          .fontColor(ThemeColors.textSecondary)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                          .constraintSize({ maxWidth: '75%' })

                        if (this.selectedMemberInGroup(group) !== undefined &&
                          this.latencyLabel(this.memberLatency(this.selectedMemberInGroup(group) as GroupMember)).length > 0) {
                          Text(this.latencyLabel(this.memberLatency(this.selectedMemberInGroup(group) as GroupMember)))
                            .fontSize(12.5)
                            .fontWeight(FontWeight.Medium)
                            .fontColor(this.latencyColor(
                              this.memberLatency(this.selectedMemberInGroup(group) as GroupMember)))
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
                    this.onToggleGroup(group.id);
                  })

                  Row() {
                    Text(`${group.members.length}`)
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
                        if (this.probingGroupId === group.id) {
                          LoadingProgress()
                            .width(18)
                            .height(18)
                            .color(ThemeColors.accentText)
                        } else {
                          SymbolGlyph($r('sys.symbol.bolt'))
                            .fontSize(18)
                            .fontColor([this.isConnected && this.probingGroupId.length === 0 && !this.nodesBusy ?
                              ThemeColors.textSecondary : ThemeColors.textMuted])
                        }
                      }
                      .id(`probe-group-${gIdx}`)
                      .width(ThemeSpacing.touchMinHeight)
                      .height(ThemeSpacing.touchMinHeight)
                      .justifyContent(FlexAlign.Center)
                      .enabled(this.isConnected && this.probingGroupId.length === 0 && !this.nodesBusy)
                      .accessibilityText(`测试策略组 ${group.id} 延迟`)
                      .onClick((): void => {
                        this.onProbeGroup(group);
                      })
                    }

                    Row() {
                      SymbolGlyph(this.isGroupExpanded(group.id) ?
                        $r('sys.symbol.chevron_up') : $r('sys.symbol.chevron_down'))
                        .fontSize(16)
                        .fontColor([ThemeColors.textSecondary])
                    }
                    .id(`toggle-group-${gIdx}`)
                    .width(ThemeSpacing.touchMinHeight)
                    .height(ThemeSpacing.touchMinHeight)
                    .justifyContent(FlexAlign.Center)
                    .accessibilityText(this.isGroupExpanded(group.id) ? `收起 ${group.id}` : `展开 ${group.id}`)
                    .onClick((): void => {
                      this.onToggleGroup(group.id);
                    })
                  }
                  .padding({ right: 4 })
                  .alignItems(VerticalAlign.Center)
                }
                .width('100%')

                if (this.isGroupExpanded(group.id)) {
                  if (this.filteredSortedMembers(group.members).length === 0) {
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
                      ForEach(this.chunkMembers(group, this.filteredSortedMembers(group.members),
                        nodeGridColumns(this.widthBp)), (row: MemberChunkRow): void => {
                        Row({ space: 8 }) {
                          ForEach(row.cells, (cell: MemberCell): void => {
                            this.buildNodeTile(group, gIdx, cell.member, cell.idx)
                          }, (cell: MemberCell): string => `${cell.member.id}:${cell.idx}`)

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
                      ForEach(this.filteredSortedMembers(group.members),
                        (member: GroupMember, mIdx: number): void => {
                          if (mIdx > 0) {
                            Divider()
                              .strokeWidth('1px')
                              .color(ThemeColors.divider)
                              .margin({ left: 48 })
                          }
                          this.buildNodeRow(group, gIdx, member, mIdx)
                        },
                        (member: GroupMember): string =>
                          `${group.id}:${member.id}:${member.type}:${group.selected === member.id}:${this.latencyLabel(this.memberLatency(member))}`)
                    }
                    .width('100%')
                  }
                }
              }
              .width('100%')
              .constraintSize({ maxWidth: this.contentMaxWidth() })
              .backgroundColor(ThemeColors.bgCard)
              .borderRadius(ThemeRadius.card)
              }
              .width('100%')
              .alignItems(HorizontalAlign.Center)
            }
          }, (group: NodeGroup): string =>
            `${this.widthBp}:${group.id}:${group.selected}:${this.groupMembersFingerprint(group)}:${this.isGroupExpanded(group.id)}:${this.nodeLayout}:${this.nodeSortMode}:${this.searchQuery}:${this.probingGroupId}:${this.isConnected}:${this.nodesBusy}`)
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
