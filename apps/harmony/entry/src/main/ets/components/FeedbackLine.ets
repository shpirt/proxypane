import { ThemeColors, ThemeFont } from '../theme/ThemeTokens';

// Keep FIT_CONTENT sheets and their actions stationary during validation.
@Component
export struct FeedbackLine {
  @Require @Prop errorId: string;
  @Require @Prop message: string;
  @Prop hint: string = '';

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
          .accessibilityDescription('点击查看完整信息')
          .onClick((): void => {
            this.getUIContext().showAlertDialog({
              message: this.message,
              confirm: { value: '知道了', action: (): void => {} }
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
    .height(40)
  }
}
