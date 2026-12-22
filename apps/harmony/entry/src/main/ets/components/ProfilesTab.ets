import { tr } from '@proxypane/contract';
import { ProfileQuotaSummary } from './ProfileQuotaLabels';
import { ProfileSnapshot } from '../control/ProfileCatalog';
import { ToolbarAction } from './ToolbarAction';
import { FeedbackLine } from './FeedbackLine';
import { ProfileEmptyState } from './ProfileEmptyState';
import { ProfileForms } from './ProfileSheets';
import { ProfileMeta, UiProfileController } from '@proxypane/profile-store';
import {
  tabHeaderPadding,
  tabHeaderMinHeight,
  isMediumOrLarger,
  isLargeBreakpoint,
  pageCardGap,
  pageSidePadding,
  tabBottomPadding,
  ThemeColors,
  ThemeFont,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';
import {
  formatProfileSource,
  formatProfileUpdate,
  profileRefreshFailure
} from './ProfileFormat';

@ComponentV2
struct ProfileListCard {
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Require @Param item: ProfileMeta;
  @Param index: number = 0;
  @Param isSelected: boolean = false;
  @Param pendingReconnect: boolean = false;
  @Param profileBusy: boolean = false;
  @Param refreshingProfileId: string = '';
  @Local private hovered: boolean = false;
  @Local private hoveredAction: string = '';

  @Event onSelectProfile: (id: string) => void = (): void => {};
  @Event onRefreshProfile: (id: string) => void = (): void => {};
  @Event onMoreProfile: (id: string) => void = (): void => {};

  private statusLabel(): string {
    if (this.item.status === 'unreadable') {
      return tr('reimport_required');
    }
    if (this.item.status === 'url_unreadable') {
      return tr('fix_url');
    }
    return '';
  }

  private showPending(): boolean {
    return this.pendingReconnect && this.statusLabel().length === 0;
  }

  @Builder
  private metadata() {
    Flex({ wrap: FlexWrap.Wrap }) {
      Text(formatProfileSource(this.item))
        .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.body : ThemeFont.caption)
        .fontColor(ThemeColors.textMuted)
      // Both labels participate in measurement so switching never changes the wrap point.
      Stack({ alignContent: Alignment.Start }) {
        Text(' · ' + formatProfileUpdate(this.item, !isMediumOrLarger(this.widthBp)))
          .id(`profile-time-${this.index}`)
          .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.body : ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
          .visibility(this.showPending() ? Visibility.Hidden : Visibility.Visible)
        Text(' · ' + tr('profile_pending_reconnect'))
          .id(`profile-pending-${this.index}`)
          .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.body : ThemeFont.caption)
          .fontColor(ThemeColors.statusWarn)
          .fontWeight(FontWeight.Medium)
          .visibility(this.showPending() ? Visibility.Visible : Visibility.Hidden)
      }
    }
    .width('100%')
  }

  build() {
    Column() {
      Row() {
        Row({ space: isLargeBreakpoint(this.widthBp) ? 16 : 12 }) {
          // Reserve the same leading space on every row so selection never shifts the title.
          Row()
            .width(4)
            .height(34)
            .borderRadius(ThemeRadius.pill)
            .backgroundColor(this.isSelected ? ThemeColors.accentText : Color.Transparent)
            .accessibilityLevel('no')

          Column({ space: 4 }) {
            Flex({ alignItems: ItemAlign.Center }) {
              Text(this.item.name)
                .fontSize(17)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.textPrimary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .flexShrink(1)

              if (this.isSelected) {
                Row() {
                  SymbolGlyph($r('sys.symbol.checkmark'))
                    .fontSize(11)
                    .fontWeight(FontWeight.Bold)
                    .fontColor([ThemeColors.onAccent])
                }
                  .id(`profile-check-${this.index}`)
                  .width(16)
                  .height(16)
                  .justifyContent(FlexAlign.Center)
                  .borderRadius(ThemeRadius.pill)
                  .backgroundColor(ThemeColors.accentFill)
                  .margin({ left: 6 })
                  .flexShrink(0)
                  .accessibilityLevel('no')
              }

              if (this.statusLabel().length > 0) {
                Text(this.statusLabel())
                  .fontSize(ThemeFont.caption)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.item.status === 'unreadable' ? ThemeColors.statusError : ThemeColors.statusWarn)
                  .margin({ left: 8 })
                  .constraintSize({ maxWidth: '60%' })
                  .flexShrink(0)
              }
            }
            .width('100%')

            this.metadata()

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
              ProfileQuotaSummary({ quota: this.item.quota, widthBp: this.widthBp, variant: this.isSelected ? 'selected' : 'unselected' })
            }
            .id(`profile-quota-${this.index}`)
            .width('40%')
            .constraintSize({ minWidth: isLargeBreakpoint(this.widthBp) ? 280 : 196, maxWidth: 360 })
          }
        }
        .id(`profile-select-${this.index}`)
        .layoutWeight(1)
        .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) ? 94 : (this.item.quota !== null ? 64 : 76) })
        .padding({
          left: isLargeBreakpoint(this.widthBp) ? 4 : 0,
          right: isLargeBreakpoint(this.widthBp) ? 20 : (isMediumOrLarger(this.widthBp) ? 12 : 4),
          top: isMediumOrLarger(this.widthBp) ? 15 : 14,
          bottom: isMediumOrLarger(this.widthBp) ? 15 : 14
        })
        .alignItems(VerticalAlign.Center)
        .accessibilitySelected(this.isSelected)
        .accessibilityText(tr('profile_accessibility', [this.item.name,
          this.isSelected ? tr('selected') : tr('not_selected'),
          this.showPending() ? tr('profile_pending_reconnect') : this.statusLabel()]) +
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
        // Keep the quota column aligned even for files without a refresh action.
        .width(isMediumOrLarger(this.widthBp) ? 2 * ThemeSpacing.touchMinHeight : undefined)
        .justifyContent(FlexAlign.End)
        .alignItems(VerticalAlign.Center)
      }
      .width('100%')
      .padding({ right: isLargeBreakpoint(this.widthBp) ? 10 : 6 })
      .alignItems(VerticalAlign.Center)

      if (!isMediumOrLarger(this.widthBp) && this.item.quota !== null) {
        Column() {
          ProfileQuotaSummary({ quota: this.item.quota, widthBp: this.widthBp, variant: this.isSelected ? 'selected' : 'unselected' })
        }
        .id(`profile-quota-${this.index}`)
        .width('100%')
        .padding({ left: 16, right: 16, top: 0, bottom: 14 })
        .enabled(!this.profileBusy)
        .onClick((): void => {
          this.onSelectProfile(this.item.id);
        })
      }
    }
    .width('100%')
    .id(`profile-card-${this.index}`)
    .backgroundColor(this.hovered || this.hoveredAction.length > 0 ? ThemeColors.hoverCard : ThemeColors.bgCard)
    .borderRadius(ThemeRadius.card)
    .border({ width: 1, color: this.hovered || this.hoveredAction.length > 0 ? ThemeColors.hoverEdge : Color.Transparent })
    .hoverEffect(HoverEffect.None)
    .onHover((over: boolean): void => {
      this.hovered = over;
    })
  }
}

@ComponentV2
export struct ProfilesTab {
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Require @Param catalog: ProfileSnapshot;
  @Param runningProfileId: string = '';
  @Param sessionActive: boolean = false;

  @Require @Param forms: ProfileForms;
  @Param controller: UiProfileController | undefined = undefined;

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
        Text(tr('profiles'))
          .fontSize(ThemeFont.appTitle)
          .fontWeight(FontWeight.Bold)
          .fontColor(ThemeColors.textPrimary)
          .layoutWeight(1)

        if (this.catalog.profiles.length > 0) {
          Row({ space: 2 }) {
            if (this.hasSubscriptions()) {
              Row() {
                ToolbarAction({ icon: $r('sys.symbol.arrow_clockwise') })
              }
              .id('profiles-refresh-all-btn')
              .focusable(true)
              .width(ThemeSpacing.touchMinHeight)
              .height(ThemeSpacing.touchMinHeight)
              .justifyContent(FlexAlign.Center)
              .enabled(!this.catalog.busy)
              // Selection also locks actions briefly. Dim the toolbar only for subscription refreshes.
              .opacity(this.catalog.refreshingProfileId.length > 0 ? 0.45 : 1)
              .accessibilityText(tr('update_all_subscriptions'))
              .bindTips(tr('update_all_subscriptions'))
              .onClick((): void => {
                this.controller?.refreshAll();
              })
            }

            Row() {
              ToolbarAction({ icon: $r('sys.symbol.plus') })
            }
            .id('profiles-add-btn')
            .focusable(true)
            .height(ThemeSpacing.touchMinHeight)
            .width(ThemeSpacing.touchMinHeight)
            .justifyContent(FlexAlign.Center)
            .enabled(!this.catalog.busy)
            .accessibilityText(tr('add_profile'))
            .bindTips(tr('add_profile'))
            .bindMenu(this.buildAddMenu())
          }
        }
      }
      .width('100%')
      .constraintSize({ minHeight: tabHeaderMinHeight(this.widthBp) })
      .padding(tabHeaderPadding(this.widthBp))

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
          List({ space: pageCardGap(this.widthBp) }) {
            ForEach(this.catalog.profiles, (item: ProfileMeta, index: number): void => {
              ListItem() {
                // Read the state array so a reused row receives replacement metadata.
                ProfileListCard({
                  widthBp: this.widthBp,
                  item: this.catalog.profiles[index],
                  index: index,
                  isSelected: item.id === this.catalog.selectedProfileId,
                  pendingReconnect: this.sessionActive && this.runningProfileId.length > 0 &&
                    item.id === this.catalog.selectedProfileId && item.id !== this.runningProfileId,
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
          .contentStartOffset(4)
          .contentEndOffset(tabBottomPadding(this.widthBp) + (this.catalog.error.length > 0 ? 56 : 0))
          .scrollBar(BarState.Off)
          if (this.catalog.error.length > 0) {
            Row() {
              FeedbackLine({ errorId: 'profiles-error-banner', message: this.catalog.error })
            }
            .width('100%')
            .padding({ left: 16, right: 16, top: 4, bottom: 4 })
            .margin({ bottom: tabBottomPadding(this.widthBp) })
            .backgroundColor(ThemeColors.alertRedBg)
            .borderRadius(ThemeRadius.card)
          }
        }
        .width('100%')
        .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp) })
        .layoutWeight(1)
      }
    }
    .width('100%')
    .height('100%')
  }
}
