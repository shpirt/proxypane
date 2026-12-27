import { isMediumOrLarger, ThemeColors, ThemeFont, ThemeRadius } from '../theme/ThemeTokens';

@ComponentV2
export struct LogEmptyState {
  @Require @Param title: string;
  @Require @Param textId: string;
  @Param icon: Resource | undefined = undefined;
  @Param inline: boolean = false;
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;

  build() {
    Column({ space: 10 }) {
      if (this.icon && !this.inline) {
        Column() {
          SymbolGlyph(this.icon)
            .fontSize(22)
            .fontColor([ThemeColors.textMuted])
            .accessibilityLevel('no')
        }
        .width(48)
        .height(48)
        .borderRadius(ThemeRadius.pill)
        .backgroundColor(isMediumOrLarger(this.widthBp) ? ThemeColors.bgSub : ThemeColors.bgCard)
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
        .margin({ bottom: 4 })
      }
      Text(this.title)
        .id(this.textId)
        .fontSize(this.icon ? 16 : ThemeFont.button)
        .fontWeight(this.icon ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.icon ? ThemeColors.textPrimary : ThemeColors.textSecondary)
        .textAlign(TextAlign.Center)
    }
    .width(this.inline ? undefined : '100%')
    .alignItems(HorizontalAlign.Center)
  }
}
