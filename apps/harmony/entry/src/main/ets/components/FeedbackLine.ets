import { tr } from '@proxypane/contract';
import { ThemeColors, ThemeFont } from '../theme/ThemeTokens';

// Keep FIT_CONTENT sheets and their actions stationary during validation.
@ComponentV2
export struct FeedbackLine {
  @Require @Param errorId: string;
  @Require @Param message: string;
  @Param hint: string = '';

  build() {
    Row() {
      if (this.message.length > 0) {
        Text(this.message)
          .id(this.errorId)
          .fontSize(ThemeFont.alert)
          .fontColor(ThemeColors.statusError)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .height('100%')
          .accessibilityDescription(tr('tap_for_details'))
          .onClick((): void => {
            this.getUIContext().showAlertDialog({
              message: this.message,
              confirm: { value: tr('got_it'), action: (): void => {} }
            });
          })
      } else {
        Text(this.hint)
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
          .maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
      }
    }
    .width('100%')
    .height('40fp')
    .constraintSize({ minHeight: 40 })
  }
}
