import { ThemeColors, ThemeFont, ThemeSpacing } from '../theme/ThemeTokens';

@ComponentV2
export struct NavigationRow {
  @Param minHeight: number = ThemeSpacing.rowMinHeight;
  @Param rowId: string = '';
  @Param label: string = '';
  @Param value: string = '';
  @Param valueColor: Resource = ThemeColors.textMuted;
  @Param disabled: boolean = false;
  @Param loading: boolean = false;
  @Event onTap: (rowId: string) => void = (): void => {};

  build() {
    Button({ type: ButtonType.Normal, stateEffect: false }) {
      Row({ space: 10 }) {
        Text(this.label)
          .fontSize(ThemeFont.rowLabel)
          .fontWeight(FontWeight.Regular)
          .fontColor(ThemeColors.textPrimary)
          .constraintSize({ maxWidth: this.value.length > 0 ? '55%' : '85%' })

        Row({ space: 6 }) {
          if (this.value.length > 0) {
            Text(this.value)
              .maxFontSize(ThemeFont.rowValue)
              .minFontSize(12)
              .fontColor(this.valueColor)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .textAlign(TextAlign.End)
              .layoutWeight(1)
          } else {
            Blank()
              .layoutWeight(1)
          }

          if (this.loading) {
            LoadingProgress()
              .width(16)
              .height(16)
              .color(ThemeColors.accentText)
          } else {
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(16)
              .fontColor([ThemeColors.textMuted])
          }
        }
        .layoutWeight(1)
        .alignItems(VerticalAlign.Center)
      }
      .width('100%')
      .constraintSize({ minHeight: this.minHeight })
      .padding({ left: 16, right: 16, top: 12, bottom: 12 })
      .alignItems(VerticalAlign.Center)
    }
    .id(this.rowId)
    .width('100%')
    .padding(0)
    .borderRadius(0)
    .backgroundColor(Color.Transparent)
    .opacity(this.disabled ? 0.6 : 1)
    .enabled(!this.disabled)
    .hoverEffect(this.disabled ? HoverEffect.None : HoverEffect.Highlight)
    .onClick((): void => {
      if (!this.disabled) {
        this.onTap(this.rowId);
      }
    })
  }
}
