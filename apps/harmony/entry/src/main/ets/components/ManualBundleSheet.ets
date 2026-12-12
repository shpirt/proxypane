import { FeedbackLine } from './FeedbackLine';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct ManualBundleSheet {
  @State private draftText: string = '';
  @State private errorText: string = '';
  onSubmit: (draft: string) => string = (): string => '无法添加应用';

  build() {
    Column({ space: 12 }) {
      TextArea({
        placeholder: '输入 HarmonyOS 应用包名\n例如：\ncom.tencent.wechat\ncom.example.customapp',
        text: this.draftText
      })
        .id('manual-bundle-input')
        .width('100%')
        .height(120)
        .fontSize(ThemeFont.body)
        .fontColor(ThemeColors.textPrimary)
        .placeholderColor(ThemeColors.textMuted)
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
        .padding(12)
        .onChange((value: string): void => {
          this.draftText = value;
          this.errorText = '';
        })

      FeedbackLine({ errorId: 'manual-bundle-error', message: this.errorText, hint: '多个包名用换行或空格分隔' })

      Button('添加至列表')
        .id('manual-bundle-submit-btn')
        .width('100%')
        .height(ThemeSpacing.touchMinHeight)
        .borderRadius(ThemeRadius.pill)
        .fontSize(ThemeFont.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.onAccent)
        .backgroundColor(ThemeColors.accentFill)
        .onClick((): void => {
          this.errorText = this.onSubmit(this.draftText);
        })
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
