import { common } from '@kit.AbilityKit';
import { tr } from '@proxypane/contract';
import { ProfileQuotaSummary } from './ProfileQuotaLabels';
import { ProfileSnapshot } from '../control/ProfileCatalog';
import { SessionPresentation } from '../control/SessionPresentation';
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
  pageSidePadding,
  tabBottomPadding,
  ThemeColors,
  ThemeFont,
  ThemeMotion,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';
import {
  formatProfileSource,
  formatProfileUpdate,
  profileRefreshFailure
} from './ProfileFormat';

type CardPhase = 'idle' | 'pending' | 'switching' | 'reconnecting' | 'failed';

@ComponentV2
struct ProfileListCard {
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Param stackedMetadata: boolean = false;
  @Require @Param item: ProfileMeta;
  @Param index: number = 0;
  @Param isSelected: boolean = false;
  @Param phase: CardPhase = 'idle';
  @Local private showTransition: boolean = false;
  private transitionTimer: number = -1;
  @Param profileBusy: boolean = false;
  @Param writeBlocked: boolean = false;
  @Param refreshingProfileId: string = '';
  @Local private hovered: boolean = false;
  @Local private hoveredAction: string = '';

  @Event onSelectProfile: (id: string) => void = (): void => {};
  @Event onRefreshProfile: (id: string) => void = (): void => {};
  @Event onMoreProfile: (id: string) => void = (): void => {};

  private refreshFailure(): string {
    return this.item.status === 'url_unreadable' ? '' : profileRefreshFailure(this.item);
  }

  private statusLabel(): string {
    if (this.item.status === 'unreadable') {
      return tr('reimport_required');
    }
    if (this.item.status === 'url_unreadable') {
      return tr('fix_url');
    }
    // Keep the unresolved switch visible when the metadata shows a later refresh error.
    return this.showRefreshFailure() ? this.transitionLabel() : '';
  }

  aboutToAppear(): void {
    this.syncTransition();
  }

  aboutToDisappear(): void {
    this.clearTransition();
  }

  private clearTransition(): void {
    if (this.transitionTimer >= 0) clearTimeout(this.transitionTimer);
    this.transitionTimer = -1;
    this.showTransition = false;
  }

  @Monitor('phase')
  private syncTransition(): void {
    if (this.phase === 'idle' || this.phase === 'failed') {
      this.clearTransition();
      return;
    }
    // Keep one delay across selection, reload and any automatic reconnect.
    if (this.showTransition || this.transitionTimer >= 0) return;
    this.transitionTimer = setTimeout((): void => {
      this.transitionTimer = -1;
      this.showTransition = true;
    }, 300);
  }

  private transitionLabel(): string {
    if (this.item.status === 'unreadable') return '';
    if (this.phase === 'failed') return tr('profile_switch_failed');
    if (!this.showTransition) return '';
    if (this.phase === 'switching') return tr('profile_switching');
    if (this.phase === 'reconnecting') return tr('profile_reconnecting');
    return this.phase === 'pending' ? tr('profile_pending_reconnect') : '';
  }

  private accessibleStatus(): string {
    const warning = this.statusLabel();
    const progress = this.transitionLabel();
    return warning && progress && warning !== progress ? warning + ' · ' + progress : warning || progress;
  }

  private showRefreshFailure(): boolean {
    return this.phase !== 'switching' && this.phase !== 'reconnecting' && this.refreshFailure().length > 0;
  }

  @Builder
  private metadata() {
    Flex({ wrap: FlexWrap.Wrap }) {
      // The time group can wrap even at the default font scale. Keep the gap on the source.
      Text(formatProfileSource(this.item))
        .id(`profile-source-${this.index}`)
        .margin({ right: this.stackedMetadata ? 0 : 8 })
        .width(this.stackedMetadata ? '100%' : undefined)
        .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.body : ThemeFont.caption)
        .fontColor(ThemeColors.textMuted)
      // Keep the wrap point stable across timestamp, manual action and progress labels.
      Stack({ alignContent: Alignment.Start }) {
        Text(formatProfileUpdate(this.item, !isMediumOrLarger(this.widthBp)))
          .id(`profile-time-${this.index}`)
          .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.body : ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
          .visibility(this.transitionLabel().length > 0 ? Visibility.Hidden : Visibility.Visible)
        Text(tr('profile_pending_reconnect'))
          .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.body : ThemeFont.caption)
          .fontWeight(FontWeight.Medium)
          .visibility(Visibility.Hidden)
          .accessibilityLevel('no')
        Text(tr('profile_reconnecting'))
          .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.body : ThemeFont.caption)
          .fontWeight(FontWeight.Medium)
          .visibility(Visibility.Hidden)
          .accessibilityLevel('no')
        Text(tr('profile_switch_failed'))
          .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.body : ThemeFont.caption)
          .fontWeight(FontWeight.Medium)
          .visibility(Visibility.Hidden)
          .accessibilityLevel('no')
        Text(this.transitionLabel())
          .id(`profile-pending-${this.index}`)
          .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.body : ThemeFont.caption)
          .fontColor(this.phase === 'failed' ? ThemeColors.statusError :
            (this.phase === 'pending' ? ThemeColors.statusWarn : ThemeColors.accentText))
          .fontWeight(FontWeight.Medium)
          .visibility(this.transitionLabel().length > 0 ? Visibility.Visible : Visibility.Hidden)
      }
    }
    .width('100%')
    .visibility(this.showRefreshFailure() ? Visibility.Hidden : Visibility.Visible)
  }

  build() {
    Column() {
      Row() {
        Row({ space: isLargeBreakpoint(this.widthBp) ? 16 : 12 }) {
          // Reserve the same leading space on every row so selection never shifts the title.
          Row()
            .id(`profile-indicator-${this.index}`)
            .width(4)
            .height(28)
            .borderRadius(ThemeRadius.pill)
            .backgroundColor(ThemeColors.accentText)
            .visibility(this.isSelected ? Visibility.Visible : Visibility.Hidden)
            .accessibilityLevel('no')

          Column({ space: 4 }) {
            Flex({ alignItems: ItemAlign.Center }) {
              Text(this.item.name)
                .id(`profile-name-${this.index}`)
                .fontSize(17)
                .fontWeight(this.isSelected ? 600 : FontWeight.Medium)
                .fontColor(ThemeColors.textPrimary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .ellipsisMode(EllipsisMode.CENTER)
                .flexShrink(1)

              if (this.statusLabel().length > 0) {
                Text(this.statusLabel())
                  .id(`profile-warning-${this.index}`)
                  .fontSize(ThemeFont.caption)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(this.item.status === 'unreadable' ? ThemeColors.statusError : ThemeColors.statusWarn)
                  .margin({ left: 8 })
                  .constraintSize({ maxWidth: '60%' })
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .flexShrink(0)
              }
            }
            .width('100%')

            // Keep the normal wrap height. The full reason is also in ProfileInfoSheet.
            Stack({ alignContent: Alignment.Start }) {
              this.metadata()
              if (this.showRefreshFailure()) {
                Text(tr('update_failed_reason', [String(this.refreshFailure())]))
                  .id(`profile-refresh-error-${this.index}`)
                  .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.body : ThemeFont.caption)
                  .fontColor(ThemeColors.statusError)
                  .maxLines(this.stackedMetadata ? 2 : 1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .width('100%')
              }
            }
            .width('100%')
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)
          if (isMediumOrLarger(this.widthBp) && this.item.quota !== null) {
            Column() {
              ProfileQuotaSummary({
                quota: this.item.quota, widthBp: this.widthBp, variant: this.isSelected ? 'selected' : 'unselected'
              })
            }
            .id(`profile-quota-${this.index}`)
            .width('40%')
            .constraintSize({ minWidth: isLargeBreakpoint(this.widthBp) ? 280 : 196, maxWidth: 360 })
          }
        }
        .id(`profile-select-${this.index}`)
        .layoutWeight(1)
        .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) ? 88 - this.getUIContext().px2vp(2) : (this.item.quota !== null ? 64 : 76) })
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
          this.accessibleStatus()]) +
          (this.refreshFailure().length > 0 ? tr('update_failed_suffix', [String(this.refreshFailure())]) : ''))
        .hoverEffect(HoverEffect.None)
        .enabled(!this.writeBlocked)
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
            .enabled(!this.writeBlocked)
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
          ProfileQuotaSummary({
            quota: this.item.quota, widthBp: this.widthBp, variant: this.isSelected ? 'selected' : 'unselected'
          })
        }
        .id(`profile-quota-${this.index}`)
        .width('100%')
        .padding({ left: 16, right: 16, top: 0, bottom: 14 })
        .enabled(!this.writeBlocked)
        .onClick((): void => {
          this.onSelectProfile(this.item.id);
        })
      }
    }
    .backgroundColor(this.isSelected ? ThemeColors.profileCardSelected :
      (this.hovered || this.hoveredAction.length > 0 ? ThemeColors.hoverCard : ThemeColors.profileCardIdle))
    .shadow({
      radius: this.isSelected ? this.getUIContext().vp2px(11) : 0,
      color: this.isSelected ? ThemeColors.profileCardShadow : Color.Transparent,
      offsetY: this.isSelected ? this.getUIContext().vp2px(4) : 0
    })
    .animation(ThemeMotion.colorFast())
    .width('100%')
    .id(`profile-card-${this.index}`)
    .borderRadius(ThemeRadius.card)
    .border({
      width: '1px',
      color: this.hovered || this.hoveredAction.length > 0 ? ThemeColors.hoverEdge :
        (this.isSelected ? Color.Transparent : ThemeColors.profileCardEdge)
    })
    .hoverEffect(HoverEffect.None)
    .onHover((over: boolean): void => {
      this.hovered = over;
    })
  }
}

@ComponentV2
export struct ProfilesTab {
  @Local private fontScale: number = 1;
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Require @Param catalog: ProfileSnapshot;
  @Require @Param session: SessionPresentation;
  @Event onRecover: () => void = (): void => {};

  @Require @Param forms: ProfileForms;
  @Param controller: UiProfileController | undefined = undefined;

  private phaseFor(id: string): CardPhase {
    if (!id || id !== this.catalog.selectedProfileId) return 'idle';
    if (this.session.profileSwitch?.id === id) return this.session.profileSwitch.phase;
    return this.session.profileMismatch(this.catalog) ? 'pending' : 'idle';
  }

  @Builder
  private buildAddMenu() {
    Menu() {
      MenuItem({ content: tr('add_subscription_url') })
        .id('add-menu-subscription')
        .enabled(!this.catalog.writeBlocked)
        .onClick((): void => {
          this.forms.open('add');
        })

      MenuItem({ content: tr('import_local_file_json') })
        .id('add-menu-local')
        .enabled(!this.catalog.writeBlocked)
        .onClick((): void => {
          this.controller?.runImportLocal();
        })
    }
  }

  build() {
    Column() {
      Row() {
        Text(tr('profiles'))
          .id('profiles-title')
          .onAreaChange((): void => {
            // App-local scaling can resize text without a system configuration event.
            const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
            this.fontScale = context.config.fontSizeScale ?? 1;
          })
          .fontSize(ThemeFont.appTitle)
          .fontWeight(FontWeight.Bold)
          .fontColor(ThemeColors.textPrimary)
          .layoutWeight(1)

        Row({ space: 2 }) {
          Row() {
            ToolbarAction({ icon: $r('sys.symbol.arrow_clockwise') })
          }
          .id('profiles-refresh-all-btn')
          .focusable(true)
          .width(ThemeSpacing.touchMinHeight)
          .height(ThemeSpacing.touchMinHeight)
          .justifyContent(FlexAlign.Center)
          .enabled(!this.catalog.writeBlocked)
          // Selection also locks actions briefly. Dim the toolbar only for subscription refreshes.
          .opacity(this.catalog.refreshingProfileId.length > 0 ? 0.45 : 1)
          .accessibilityText(tr('update_all_subscriptions'))
          .bindTips(tr('update_all_subscriptions'))
          .onClick((): void => {
            this.controller?.refreshAll();
          })

          if (this.catalog.profiles.length > 0) {
            Row() {
              ToolbarAction({ icon: $r('sys.symbol.plus') })
            }
            .id('profiles-add-btn')
            .focusable(true)
            .height(ThemeSpacing.touchMinHeight)
            .width(ThemeSpacing.touchMinHeight)
            .justifyContent(FlexAlign.Center)
            .enabled(!this.catalog.writeBlocked)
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
          List({ space: isMediumOrLarger(this.widthBp) ? 16 : ThemeSpacing.cardGap }) {
            ForEach(this.catalog.profiles, (item: ProfileMeta, index: number): void => {
              ListItem() {
                // Read the state array so a reused row receives replacement metadata.
                ProfileListCard({
                  widthBp: this.widthBp,
                  stackedMetadata: !isMediumOrLarger(this.widthBp) && this.fontScale >= 1.2,
                  item: this.catalog.profiles[index],
                  index: index,
                  isSelected: item.id === this.catalog.selectedProfileId,
                  phase: this.phaseFor(item.id),
                  profileBusy: this.catalog.busy,
                  writeBlocked: this.catalog.writeBlocked,
                  refreshingProfileId: this.catalog.refreshingProfileId,
                  onSelectProfile: (id: string): void => {
                    if (this.session.canSelectProfile(id, this.catalog)) {
                      this.controller?.runSelect(id);
                    }
                  },
                  onRefreshProfile: (id: string): void => {
                    this.controller?.refreshSingle(id);
                  },
                  onMoreProfile: (id: string): void => {
                    this.forms.open('more', id);
                  }
                })
              }
              // Reserve space inside the scroll viewport for the card shadow.
              .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp) })
            }, (item: ProfileMeta, index: number): string => `${index}:${item.id}`)
          }
          .height('100%')
          .width('100%')
          .contentStartOffset(4)
          .contentEndOffset(tabBottomPadding(this.widthBp) + (this.catalog.error.length > 0 ? 56 : 0) +
            (this.phaseFor(this.catalog.selectedProfileId) === 'failed' ? 56 : 0))
          .scrollBar(BarState.Off)
          if (this.phaseFor(this.catalog.selectedProfileId) === 'failed') {
            Button(tr('profile_recover_home'))
              .id('profile-recover-home')
              .fontSize(ThemeFont.body)
              .fontColor(ThemeColors.onAccent)
              .backgroundColor(ThemeColors.accentFill)
              .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })
              .margin({ bottom: tabBottomPadding(this.widthBp) + (this.catalog.error.length > 0 ? 56 : 0) })
              .onClick((): void => { this.onRecover(); })
          }
          if (this.catalog.error.length > 0) {
            Row() {
              FeedbackLine({ errorId: 'profiles-error-banner', message: this.catalog.error })
            }
            .width(`calc(100% - ${2 * pageSidePadding(this.widthBp)}vp)`)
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
