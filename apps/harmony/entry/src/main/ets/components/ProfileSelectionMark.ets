import { tr } from '@proxypane/contract';
import { ThemeColors, ThemeRadius } from '../theme/ThemeTokens';

@Component
export struct ProfileSelectionMark {
  @Require @Prop selected: boolean;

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
