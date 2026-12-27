import { tr } from '@proxypane/contract';
import { ThemeColors, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@ComponentV2
export struct ListSearchField {
  @Require @Param idPrefix: string;
  @Require @Param placeholder: string;
  @Require @Param query: string;
  @Param fieldColor: Resource = ThemeColors.bgCard;
  @Event onChangeQuery: (value: string) => void = (): void => {};
  @Event onClear: () => void = (): void => {};

  build() {
    Row({ space: 8 }) {
      SymbolGlyph($r('sys.symbol.magnifyingglass'))
        .fontSize(17)
        .fontColor([ThemeColors.textMuted])
        .accessibilityLevel('no')
      TextInput({ placeholder: this.placeholder, text: this.query })
        .id(this.idPrefix + '-search-input')
        .layoutWeight(1)
        .height(ThemeSpacing.touchMinHeight)
        .backgroundColor(Color.Transparent)
        .fontColor(ThemeColors.textPrimary)
        .placeholderColor(ThemeColors.textMuted)
        .padding(0)
        .onChange((value: string): void => { this.onChangeQuery(value); })
      if (this.query.length > 0) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.xmark'))
            .fontSize(16)
            .fontColor([ThemeColors.textMuted])
        }
        .id(this.idPrefix + '-search-clear-btn')
        .accessibilityText(tr('clear_node_search'))
        .width(ThemeSpacing.touchMinHeight)
        .height(ThemeSpacing.touchMinHeight)
        .backgroundColor(Color.Transparent)
        .onClick((): void => { this.onClear(); })
      }
    }
    .width('100%')
    .height(ThemeSpacing.touchMinHeight)
    .padding({ left: 14, right: 4 })
    .backgroundColor(this.fieldColor)
    .borderRadius(ThemeRadius.pill)
  }
}
