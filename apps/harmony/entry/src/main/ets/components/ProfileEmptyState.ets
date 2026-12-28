import { tr } from '@proxypane/contract';
import { FeedbackLine } from './FeedbackLine';
import { pageSidePadding, tabBottomPadding, ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@ComponentV2
export struct ProfileEmptyState {
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Param icon: Resource = $r('sys.symbol.doc_text');
  @Param errorId: string = 'home-profile-error-banner';
  @Param errorText: string = '';
  @Param readFailed: boolean = false;
  @Param retryEnabled: boolean = true;
  @Event onRetry: () => void = (): void => {};
  @Param addId: string = '';
  @Param importId: string = '';
  @Event onOpenAddProfile: () => void = (): void => {};
  @Event onImportLocal: () => void = (): void => {};

  build() {
    Scroll() {
      Column() {
        Column({ space: 10 }) {
          Row() {
            if (this.errorText.length > 0) {
              FeedbackLine({ errorId: this.errorId, message: this.errorText })
            } else {
              Stack({ alignContent: Alignment.Center }) {
                SymbolGlyph(this.icon)
                  .fontSize(24)
                  .fontColor([ThemeColors.textMuted])
              }
              .width(48)
              .height(48)
              .borderRadius(ThemeRadius.pill)
              .backgroundColor(ThemeColors.bgSub)
            }
          }
          .width('100%')
          .height(48)
          .justifyContent(FlexAlign.Center)
          .margin({ bottom: 6 })

          Text(tr(this.readFailed ? 'profile_list_failed' : 'no_profiles_yet'))
            .fontSize(ThemeFont.emptyTitle)
            .fontWeight(FontWeight.Bold)
            .fontColor(ThemeColors.textPrimary)
            .margin({ bottom: 10 })

          Button(tr(this.readFailed ? 'reload' : 'add_subscription_url'))
            .id(this.readFailed ? 'profiles-reload-btn' : this.addId)
            .enabled(!this.readFailed || this.retryEnabled)
            .width(this.readFailed ? undefined : '100%')
            .padding(this.readFailed ? { left: 20, right: 20 } : undefined)
            .height(ThemeSpacing.touchMinHeight)
            .borderRadius(ThemeRadius.pill)
            .fontSize(ThemeFont.button)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.onAccent)
            .backgroundColor(ThemeColors.accentFill)
            .onClick((): void => {
              if (this.readFailed) this.onRetry();
              else this.onOpenAddProfile();
            })

          if (!this.readFailed) {
            Button(tr('import_local_file'))
              .id(this.importId)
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
        }
        .width('100%')
        .constraintSize({ maxWidth: 480 })
        .padding({ top: 28, bottom: 28, left: 20, right: 20 })
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
        .alignItems(HorizontalAlign.Center)
      }
      .width('100%')
      .constraintSize({ minHeight: '100%' })
      .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp),
        top: 4, bottom: tabBottomPadding(this.widthBp) })
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
    }
    .layoutWeight(1)
    .width('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
  }
}
