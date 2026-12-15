import { tr } from '@proxypane/contract';
import { ProfileCatalog } from '../control/ProfileCatalog';
import { ToolbarAction } from './ToolbarAction';
import { ProfileSelectionMark } from './ProfileSelectionMark';
import { FeedbackLine } from './FeedbackLine';
import { ProfileEmptyState } from './ProfileEmptyState';
import { ProfileForms } from './ProfileSheets';
import { ProfileMeta, UiProfileController } from '@proxypane/profile-store';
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
  profileRefreshFailure,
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
  @Prop refreshingProfileId: string = '';
  @State private hovered: boolean = false;
  @State private hoveredAction: string = '';

  onSelectProfile: (id: string) => void = (): void => {};
  onRefreshProfile: (id: string) => void = (): void => {};
  onMoreProfile: (id: string) => void = (): void => {};

  private statusLabel(): string {
    if (this.item.status === 'unreadable') {
      return tr('reimport_required');
    }
    if (this.item.status === 'url_unreadable') {
      return tr('fix_url');
    }
    if (this.sessionActive && this.isRunning) {
      return tr('in_use');
    }
    if (this.sessionActive && this.isSelected && !this.isRunning) {
      return tr('reconnect_to_apply');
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
            Text(tr('expiry', [String(formatExpireDate(this.item.quota.expire))]))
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
    }
  }

  build() {
    Column() {
      Column() {
        Row() {
          Row({ space: 12 }) {
            ProfileSelectionMark({ selected: this.isSelected })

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

              if (profileRefreshFailure(this.item).length > 0) {
                Text(tr('update_failed_reason', [String(profileRefreshFailure(this.item))]))
                  .id(`profile-refresh-error-${this.index}`)
                  .fontSize(ThemeFont.caption)
                  .fontColor(ThemeColors.statusError)
                  .width('100%')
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
          .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) ? 94 : (this.item.quota !== null ? 64 : 76) })
          .padding({
            left: isMediumOrLarger(this.widthBp) ? 22 : 16,
            right: isMediumOrLarger(this.widthBp) ? 12 : 4,
            top: isMediumOrLarger(this.widthBp) ? 15 : 14,
            bottom: isMediumOrLarger(this.widthBp) ? 15 : (this.item.quota !== null ? 10 : 14)
          })
          .alignItems(VerticalAlign.Center)
          .accessibilityText(tr('profile_accessibility', [this.item.name,
            this.isSelected ? tr('selected') : tr('not_selected'), this.statusLabel()]) +
            (profileRefreshFailure(this.item).length > 0 ? tr('update_failed_suffix', [String(profileRefreshFailure(this.item))]) : ''))
          .hoverEffect(HoverEffect.None)
          .enabled(!this.profileBusy)
          .onClick((): void => {
            this.onSelectProfile(this.item.id);
          })

          Row() {
            if (this.item.source === 'subscription') {
              Row() {
                if (this.refreshingProfileId === this.item.id) {
                  LoadingProgress()
                    .width(18)
                    .height(18)
                    .color(ThemeColors.accentText)
                } else {
                  SymbolGlyph($r('sys.symbol.arrow_clockwise'))
                    .fontSize(18)
                    .fontColor([this.refreshingProfileId.length > 0 ? ThemeColors.textMuted : ThemeColors.textSecondary])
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
              .accessibilityText(tr('refresh_subscription', [String(this.item.name)]))
              .onClick((): void => {
                this.onRefreshProfile(this.item.id);
              })
            }

            Row() {
              SymbolGlyph($r('sys.symbol.dot_grid_1x2'))
                .fontSize(18)
                .fontColor([this.refreshingProfileId.length > 0 ? ThemeColors.textMuted : ThemeColors.textSecondary])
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
            .accessibilityText(tr('item_more_actions', [String(this.item.name)]))
            .onClick((): void => {
              this.onMoreProfile(this.item.id);
            })
          }
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .padding({ right: isMediumOrLarger(this.widthBp) ? 11 : 6 })
        .alignItems(VerticalAlign.Center)

        if (!isMediumOrLarger(this.widthBp) && this.item.quota !== null) {
          Column() {
            this.buildUsage()
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 0, bottom: 14 })
          .enabled(!this.profileBusy)
          .onClick((): void => {
            this.onSelectProfile(this.item.id);
          })
        }
      }
      .width('100%')
      .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
      .backgroundColor(this.hovered || this.hoveredAction.length > 0 ? ThemeColors.hoverCard : ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
      .border({ width: '1px', color: this.hovered || this.hoveredAction.length > 0 ? ThemeColors.hoverEdge : Color.Transparent })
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
  @ObjectLink catalog: ProfileCatalog;
  @Prop runningProfileId: string = '';
  @Prop sessionActive: boolean = false;

  @ObjectLink forms: ProfileForms;
  controller: UiProfileController | undefined = undefined;

  private hasSubscriptions(): boolean {
    for (let i = 0; i < this.catalog.profiles.length; i++) {
      if (this.catalog.profiles[i].source === 'subscription') {
        return true;
      }
    }
    return false;
  }

  @Builder
  private buildAddMenu() {
    Menu() {
      MenuItem({ content: tr('add_subscription_url') })
        .id('add-menu-subscription')
        .onClick((): void => {
          this.forms.open('add');
        })

      MenuItem({ content: tr('import_local_file_json') })
        .id('add-menu-local')
        .onClick((): void => {
          this.controller?.runImportLocal();
        })
    }
  }

  build() {
    Column() {
      Row() {
        Row() {
          Text(tr('profiles'))
            .fontSize(ThemeFont.appTitle)
            .fontWeight(FontWeight.Bold)
            .fontColor(ThemeColors.textPrimary)
            .layoutWeight(1)

          if (this.catalog.profiles.length > 0) {
            Row({ space: 4 }) {
              if (this.hasSubscriptions()) {
                Row() {
                  ToolbarAction({
                    icon: $r('sys.symbol.arrow_clockwise'),
                    iconSize: 16,
                    label: tr('update_all'),
                    compact: !isMediumOrLarger(this.widthBp)
                  })
                }
                .id('profiles-refresh-all-btn')
                .focusable(true)
                .constraintSize({ minWidth: ThemeSpacing.touchMinHeight })
                .height(ThemeSpacing.touchMinHeight)
                .justifyContent(FlexAlign.Center)
                .enabled(!this.catalog.busy)
                // Selection also locks actions briefly. Dim the toolbar only for subscription refreshes.
                .opacity(this.catalog.refreshingProfileId.length > 0 ? 0.45 : 1)
                .accessibilityText(tr('update_all_subscriptions'))
                .onClick((): void => {
                  this.controller?.refreshAll();
                })
              }

              Row() {
                ToolbarAction({ icon: $r('sys.symbol.plus'), label: tr('add'), primary: true, iconSize: 15 })
              }
              .id('profiles-add-btn')
              .focusable(true)
              .height(ThemeSpacing.touchMinHeight)
              .padding({ left: 2, right: 2 })
              .justifyContent(FlexAlign.Center)
              .enabled(!this.catalog.busy)
              .accessibilityText(tr('add_profile'))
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

      if (this.catalog.profiles.length === 0) {
        ProfileEmptyState({
          widthBp: this.widthBp,
          icon: $r('sys.symbol.doc_text'),
          errorText: this.catalog.error,
          errorId: 'profiles-error-banner',
          addId: 'profiles-empty-add-btn',
          importId: 'profiles-empty-import-btn',
          onOpenAddProfile: (): void => { this.forms.open('add'); },
          onImportLocal: (): void => { this.controller?.runImportLocal(); }
        })
      } else {
        Stack({ alignContent: Alignment.Bottom }) {
          List({ space: ThemeSpacing.cardGap }) {
            ForEach(this.catalog.profiles, (item: ProfileMeta, index: number): void => {
              ListItem() {
                // Read the state array so a reused row receives replacement metadata.
                ProfileListCard({
                  widthBp: this.widthBp,
                  item: this.catalog.profiles[index],
                  index: index,
                  isSelected: item.id === this.catalog.selectedProfileId,
                  isRunning: item.id === this.runningProfileId,
                  sessionActive: this.sessionActive,
                  profileBusy: this.catalog.busy,
                  refreshingProfileId: this.catalog.refreshingProfileId,
                  onSelectProfile: (id: string): void => {
                    if (id !== this.catalog.selectedProfileId) this.controller?.runSelect(id);
                  },
                  onRefreshProfile: (id: string): void => {
                    this.controller?.refreshSingle(id);
                  },
                  onMoreProfile: (id: string): void => {
                    this.forms.open('more', id);
                  }
                })
              }
            }, (item: ProfileMeta, index: number): string => `${index}:${item.id}`)
          }
          .height('100%')
          .width('100%')
          .padding({ left: 16, right: 16 })
          .contentStartOffset(4)
          .contentEndOffset(tabBottomPadding(this.widthBp) + (this.catalog.error.length > 0 ? 56 : 0))
          .scrollBar(BarState.Off)
          if (this.catalog.error.length > 0) {
            Row() {
              FeedbackLine({ errorId: 'profiles-error-banner', message: this.catalog.error })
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
