import { FeedbackLine } from './FeedbackLine';
import { ProfileEmptyState } from './ProfileEmptyState';
import { ProfileMeta } from '@proxypane/profile-store';
import {
  headerBottomPadding,
  headerTopPadding,
  tabHeaderMinHeight,
  isMediumOrLarger,
  isLargeBreakpoint,
  standardContentMaxWidth,
  tabBottomPadding,
  ThemeColors,
  ThemeFont,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';
import {
  formatExpireDate,
  formatProfileSummaryLine,
  formatProfileSource,
  formatProfileUpdate,
  quotaExceeded,
  quotaPercent,
  quotaUsageText
} from './ProfileFormat';

@Component
struct ProfileListCard {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop item: ProfileMeta = new ProfileMeta();
  @Prop index: number = 0;
  @Prop isSelected: boolean = false;
  @Prop isRunning: boolean = false;
  @Prop sessionActive: boolean = false;
  @Prop profileBusy: boolean = false;
  @Prop refreshing: boolean = false;
  @State private hovered: boolean = false;
  @State private hoveredAction: string = '';

  onSelectProfile: (id: string) => void = (): void => {};
  onRefreshProfile: (id: string) => void = (): void => {};
  onMoreProfile: (id: string) => void = (): void => {};

  private statusLabel(): string {
    if (this.item.status === 'unreadable') {
      return '需重新导入';
    }
    if (this.item.status === 'url_unreadable') {
      return '需修复链接';
    }
    if (this.sessionActive && this.isRunning) {
      return '使用中';
    }
    if (this.sessionActive && this.isSelected && !this.isRunning) {
      return '待重连';
    }
    return '';
  }

  private statusColor(): Resource {
    if (this.item.status === 'unreadable') {
      return ThemeColors.statusError;
    }
    if (this.item.status === 'url_unreadable') {
      return ThemeColors.statusWarn;
    }
    if (this.sessionActive && this.isRunning) {
      return ThemeColors.statusOk;
    }
    return ThemeColors.statusWarn;
  }

  @Builder
  private buildUsage() {
    if (this.item.quota !== null) {
      Column({ space: 5 }) {
        Row({ space: 8 }) {
          Text(quotaUsageText(this.item.quota))
            .fontSize(ThemeFont.caption)
            .fontWeight(quotaExceeded(this.item.quota) ? FontWeight.Medium : FontWeight.Regular)
            .fontColor(quotaExceeded(this.item.quota) ?
              ThemeColors.statusError : ThemeColors.textSecondary)
            .fontFeature("'tnum' 1")
            .layoutWeight(1)

          if (formatExpireDate(this.item.quota.expire).length > 0) {
            Text(`${formatExpireDate(this.item.quota.expire)} 到期`)
              .fontSize(ThemeFont.caption)
              .fontColor(ThemeColors.textMuted)
              .fontFeature("'tnum' 1")
          }
        }
        .width('100%')

        if (this.item.quota.total > 0) {
          Row() {
            Row()
              .width(`${quotaPercent(this.item.quota)}%`)
              .height(3)
              .borderRadius(ThemeRadius.pill)
              .backgroundColor(quotaExceeded(this.item.quota) ?
                ThemeColors.statusError : ThemeColors.accentText)
          }
          .width('100%')
          .height(3)
          .borderRadius(ThemeRadius.pill)
          .backgroundColor(ThemeColors.bgSub)
        }
      }
      .width('100%')
      .margin({ top: 3 })
    }
  }

  build() {
    Column() {
      Row() {
        Row({ space: 12 }) {
          Column() {
            Circle({ width: 10, height: 10 })
              .fill(ThemeColors.accentText)
              .opacity(this.isSelected ? 1 : 0)
          }
          .width(20)
          .height(20)
          .margin({ top: isMediumOrLarger(this.widthBp) ? 0 : 2 })
          .borderRadius(ThemeRadius.pill)
          .border({
            width: this.isSelected ? 2 : 1.5,
            color: this.isSelected ? ThemeColors.accentText : ThemeColors.textMuted
          })
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)

          Column({ space: 4 }) {
            Row({ space: 8 }) {
              Text(this.item.name)
                .fontSize(isMediumOrLarger(this.widthBp) ? 17 : 16)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.textPrimary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .constraintSize({ maxWidth: this.statusLabel().length > 0 ? '70%' : '100%' })

              if (this.statusLabel().length > 0) {
                Text(this.statusLabel())
                  .fontSize(ThemeFont.caption)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.statusColor())
              }
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)

            if (isMediumOrLarger(this.widthBp)) {
              Text(formatProfileSummaryLine(this.item))
                .fontSize(13)
                .fontColor(ThemeColors.textMuted)
                .maxLines(2)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')
            } else {
              Flex({ wrap: FlexWrap.Wrap }) {
                Text(formatProfileSource(this.item))
                  .fontSize(12)
                  .fontColor(ThemeColors.textMuted)
                  .margin({ right: 10 })
                Text(formatProfileUpdate(this.item, true))
                  .fontSize(12)
                  .fontColor(ThemeColors.textMuted)
              }
              .width('100%')
            }

            if (!isMediumOrLarger(this.widthBp)) {
              this.buildUsage()
            }
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          if (isMediumOrLarger(this.widthBp) && this.item.quota !== null) {
            Column() {
              this.buildUsage()
            }
            .width('30%')
            .constraintSize({ minWidth: isLargeBreakpoint(this.widthBp) ? 235 : 180, maxWidth: 275 })
          }
        }
        .id(`profile-select-${this.index}`)
        .layoutWeight(1)
        .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) ? 94 : 84 })
        .padding({ left: isMediumOrLarger(this.widthBp) ? 22 : 14, right: 12, top: 15, bottom: 15 })
        .alignItems(isMediumOrLarger(this.widthBp) || this.item.quota === null ? VerticalAlign.Center : VerticalAlign.Top)
        .accessibilityText(`${this.item.name}，${this.isSelected ? '已选中' : '未选中'}，${this.statusLabel()}`)
        .hoverEffect(HoverEffect.None)
        .enabled(!this.profileBusy)
        .onClick((): void => {
          this.onSelectProfile(this.item.id);
        })

        Row() {
          if (this.item.source === 'subscription') {
            Row() {
              if (this.refreshing) {
                LoadingProgress()
                  .width(18)
                  .height(18)
                  .color(ThemeColors.accentText)
              } else {
                SymbolGlyph($r('sys.symbol.arrow_clockwise'))
                  .fontSize(18)
                  .fontColor([this.profileBusy ? ThemeColors.textMuted : ThemeColors.textSecondary])
              }
            }
            .id(`profile-refresh-${this.index}`)
            .width(ThemeSpacing.touchMinHeight)
            .height(ThemeSpacing.touchMinHeight)
            .justifyContent(FlexAlign.Center)
            .enabled(!this.profileBusy)
            .borderRadius(ThemeRadius.pill)
            .backgroundColor(this.hoveredAction === 'refresh' ? ThemeColors.hoverAction : Color.Transparent)
            .hoverEffect(HoverEffect.None)
            .onHover((over: boolean): void => {
              this.hoveredAction = over ? 'refresh' : '';
            })
            .accessibilityText(`更新订阅 ${this.item.name}`)
            .onClick((): void => {
              this.onRefreshProfile(this.item.id);
            })
          }

          Row() {
            SymbolGlyph($r('sys.symbol.dot_grid_1x2'))
              .fontSize(18)
              .fontColor([this.profileBusy ? ThemeColors.textMuted : ThemeColors.textSecondary])
          }
          .id(`profile-more-${this.index}`)
          .width(ThemeSpacing.touchMinHeight)
          .height(ThemeSpacing.touchMinHeight)
          .justifyContent(FlexAlign.Center)
          .enabled(!this.profileBusy)
          .borderRadius(ThemeRadius.pill)
          .backgroundColor(this.hoveredAction === 'more' ? ThemeColors.hoverAction : Color.Transparent)
          .hoverEffect(HoverEffect.None)
          .onHover((over: boolean): void => {
            this.hoveredAction = over ? 'more' : '';
          })
          .accessibilityText(`${this.item.name} 更多操作`)
          .onClick((): void => {
            this.onMoreProfile(this.item.id);
          })
        }
        .alignItems(VerticalAlign.Center)
      }
      .width('100%')
      .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
      .padding({ right: isMediumOrLarger(this.widthBp) ? 11 : 4 })
      .backgroundColor(this.hovered || this.hoveredAction.length > 0 ? ThemeColors.hoverCard : ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
      .border({ width: '1px', color: this.hovered || this.hoveredAction.length > 0 ? ThemeColors.hoverEdge : Color.Transparent })
      .alignItems(VerticalAlign.Center)
      .hoverEffect(HoverEffect.None)
      .onHover((over: boolean): void => {
        this.hovered = over;
      })
    }
    .width('100%')
    .alignItems(HorizontalAlign.Center)
  }
}

@Component
export struct ProfilesTab {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop profiles: ProfileMeta[] = [];
  @Prop selectedProfileId: string = '';
  @Prop runningProfileId: string = '';
  @Prop sessionActive: boolean = false;
  @Prop profileBusy: boolean = false;
  @Prop refreshingProfileId: string = '';
  @Prop userErrorText: string = '';

  onOpenAddProfile: () => void = (): void => {};
  onImportLocal: () => void = (): void => {};
  onRefreshAll: () => void = (): void => {};
  onSelectProfile: (id: string) => void = (): void => {};
  onRefreshProfile: (id: string) => void = (): void => {};
  onMoreProfile: (id: string) => void = (): void => {};

  private hasSubscriptions(): boolean {
    for (let i = 0; i < this.profiles.length; i++) {
      if (this.profiles[i].source === 'subscription') {
        return true;
      }
    }
    return false;
  }

  @Builder
  private buildAddMenu() {
    Menu() {
      MenuItem({ content: '添加订阅链接' })
        .id('add-menu-subscription')
        .onClick((): void => {
          this.onOpenAddProfile();
        })

      MenuItem({ content: '从本地文件导入 (.json)' })
        .id('add-menu-local')
        .onClick((): void => {
          this.onImportLocal();
        })
    }
  }

  build() {
    Column() {
      Row() {
        Row() {
          Text('配置')
            .fontSize(ThemeFont.appTitle)
            .fontWeight(FontWeight.Bold)
            .fontColor(ThemeColors.textPrimary)
            .layoutWeight(1)

          if (this.profiles.length > 0) {
            Row({ space: 4 }) {
              if (this.hasSubscriptions()) {
                Row() {
                  Row() {
                    Text('全部更新')
                      .fontSize(ThemeFont.body)
                      .fontColor(this.profileBusy ? ThemeColors.textMuted : ThemeColors.textPrimary)
                  }
                  .padding({ left: 10, right: 10 })
                  .height(36)
                  .borderRadius(ThemeRadius.pill)
                  .backgroundColor(ThemeColors.circleBtnBg)
                  .justifyContent(FlexAlign.Center)
                }
                .id('profiles-refresh-all-btn')
                .constraintSize({ minWidth: ThemeSpacing.touchMinHeight })
                .height(ThemeSpacing.touchMinHeight)
                .justifyContent(FlexAlign.Center)
                .enabled(!this.profileBusy)
                .accessibilityText('全部更新订阅')
                .onClick((): void => {
                  this.onRefreshAll();
                })
              }

              Row() {
                Row({ space: 4 }) {
                  SymbolGlyph($r('sys.symbol.plus'))
                    .fontSize(15)
                    .fontColor([ThemeColors.onAccent])
                  Text('添加')
                    .fontSize(ThemeFont.body)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(ThemeColors.onAccent)
                }
                .height(36)
                .padding({ left: 14, right: 14 })
                .borderRadius(ThemeRadius.pill)
                .backgroundColor(ThemeColors.accentFill)
                .alignItems(VerticalAlign.Center)
              }
              .id('profiles-add-btn')
              .height(ThemeSpacing.touchMinHeight)
              .padding({ left: 2, right: 2 })
              .justifyContent(FlexAlign.Center)
              .enabled(!this.profileBusy)
              .accessibilityText('添加配置')
              .bindMenu(this.buildAddMenu())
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

      if (this.profiles.length === 0) {
        ProfileEmptyState({
          widthBp: this.widthBp,
          icon: $r('sys.symbol.doc_text'),
          errorText: this.userErrorText,
          errorId: 'profiles-error-banner',
          addId: 'profiles-empty-add-btn',
          importId: 'profiles-empty-import-btn',
          onOpenAddProfile: this.onOpenAddProfile,
          onImportLocal: this.onImportLocal
        })
      } else {
        Stack({ alignContent: Alignment.Bottom }) {
          List({ space: ThemeSpacing.cardGap }) {
            ForEach(this.profiles, (item: ProfileMeta, index: number): void => {
              ListItem() {
                // Read the state array so a reused row receives replacement metadata.
                ProfileListCard({
                  widthBp: this.widthBp,
                  item: this.profiles[index],
                  index: index,
                  isSelected: item.id === this.selectedProfileId,
                  isRunning: item.id === this.runningProfileId,
                  sessionActive: this.sessionActive,
                  profileBusy: this.profileBusy,
                  refreshing: this.refreshingProfileId === item.id,
                  onSelectProfile: (id: string): void => {
                    this.onSelectProfile(id);
                  },
                  onRefreshProfile: (id: string): void => {
                    this.onRefreshProfile(id);
                  },
                  onMoreProfile: (id: string): void => {
                    this.onMoreProfile(id);
                  }
                })
              }
            }, (item: ProfileMeta, index: number): string => `${index}:${item.id}`)
          }
          .height('100%')
          .width('100%')
          .padding({ left: 16, right: 16 })
          .contentStartOffset(4)
          .contentEndOffset(tabBottomPadding(this.widthBp) + (this.userErrorText.length > 0 ? 56 : 0))
          .scrollBar(BarState.Off)
          if (this.userErrorText.length > 0) {
            Row() {
              FeedbackLine({ errorId: 'profiles-error-banner', message: this.userErrorText })
            }
            .width('100%')
            .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
            .padding({ left: 16, right: 16, top: 4, bottom: 4 })
            .margin({ bottom: tabBottomPadding(this.widthBp) })
            .backgroundColor(ThemeColors.alertRedBg)
            .borderRadius(ThemeRadius.card)
          }
        }
        .width('100%')
        .layoutWeight(1)
      }
    }
    .width('100%')
    .height('100%')
  }
}
