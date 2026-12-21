import { tr } from '@proxypane/contract';
import { ThemeColors, ThemeRadius } from '../theme/ThemeTokens';

@ComponentV2
export struct ProfileSelectionMark {
  @Require @Param selected: boolean;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Circle({ width: 10, height: 10 })
        .fill(ThemeColors.accentText)
        .opacity(this.selected ? 1 : 0)
    }
    .width(20)
    .height(20)
    .borderRadius(ThemeRadius.pill)
    .border({
      width: this.selected ? 2 : 1.5,
      color: this.selected ? ThemeColors.accentText : ThemeColors.textMuted
    })
    .accessibilityText(this.selected ? tr('selected') : tr('not_selected'))
  }
}
