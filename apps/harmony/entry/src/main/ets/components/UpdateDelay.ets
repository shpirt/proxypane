import { tr } from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeSpacing } from '../theme/ThemeTokens';

// Only mounted while automatic reads are delayed. The next success also resets disclosure.
@ComponentV2
export struct UpdateDelay {
  @Require @Param keyPrefix: string;
  @Local private expanded: boolean = false;

  build() {
    Row() {
      if (this.expanded) {
        Text(tr('update_delayed'))
          .id(this.keyPrefix + '-update-delay-text')
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textSecondary)
          .maxLines(1)
      } else {
        Circle({ width: 8, height: 8 }).fill(ThemeColors.statusWarn)
      }
    }
    .id(this.keyPrefix + '-update-delay')
    .height(ThemeSpacing.touchMinHeight)
    .constraintSize({ minWidth: ThemeSpacing.touchMinHeight })
    .padding({ left: 8 })
    .focusable(true)
    .accessibilityGroup(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilityText(tr('update_delayed_auto_retry'))
    .onClick((): void => { this.expanded = !this.expanded; })
  }
}
