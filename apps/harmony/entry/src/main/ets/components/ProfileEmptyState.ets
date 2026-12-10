import { tabBottomPadding, ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct ProfileEmptyState {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop icon: Resource = $r('sys.symbol.doc_text');
  @Prop title: string = '尚未添加配置';
  @Prop description: string = '';
  @Prop errorText: string = '';
  @Prop addId: string = '';
  @Prop importId: string = '';
  onOpenAddProfile: () => void = (): void => {};
  onImportLocal: () => void = (): void => {};

  build() {
    Scroll() {
      Column() {
        Column({ space: 10 }) {
          if (this.errorText.length > 0) {
            Text(this.errorText)
              .id('home-profile-error-banner')
              .fontSize(ThemeFont.alert)
              .fontColor(ThemeColors.statusError)
              .backgroundColor(ThemeColors.alertRedBg)
              .padding({ left: 14, right: 14, top: 10, bottom: 10 })
              .borderRadius(ThemeRadius.card)
              .width('100%')
          }

          Column() {
            SymbolGlyph(this.icon)
              .fontSize(24)
              .fontColor([ThemeColors.textMuted])
          }
          .width(48)
          .height(48)
          .borderRadius(ThemeRadius.pill)
          .backgroundColor(ThemeColors.bgSub)
          .justifyContent(FlexAlign.Center)
          .alignItems(HorizontalAlign.Center)
          .margin({ bottom: 6 })

          Text(this.title)
            .fontSize(ThemeFont.emptyTitle)
            .fontWeight(FontWeight.Bold)
            .fontColor(ThemeColors.textPrimary)

          Text(this.description)
            .fontSize(ThemeFont.body)
            .fontColor(ThemeColors.textSecondary)
            .textAlign(TextAlign.Center)
            .lineHeight(21)
            .constraintSize({ maxWidth: 280 })
            .margin({ bottom: 10 })

          Button('添加订阅链接')
            .id(this.addId)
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
        .width('100%')
        .constraintSize({ maxWidth: 480 })
        .padding({ top: 28, bottom: 28, left: 20, right: 20 })
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
        .alignItems(HorizontalAlign.Center)
      }
      .width('100%')
      .constraintSize({ minHeight: '100%' })
      .padding({ left: 16, right: 16, top: 4, bottom: tabBottomPadding(this.widthBp) })
      .justifyContent(FlexAlign.Center)
      .alignItems(HorizontalAlign.Center)
    }
    .layoutWeight(1)
    .width('100%')
    .align(Alignment.Top)
    .scrollBar(BarState.Off)
  }
}
