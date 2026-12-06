import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct ManualBundleSheet {
  @Prop draftText: string = '';
  @Prop errorText: string = '';
  @Prop sheetGen: number = 0;

  onDraftChange: (value: string) => void = (): void => {};
  onSubmit: () => void = (): void => {};

  build() {
    Column({ space: 12 }) {
      TextArea({
        placeholder: '输入 HarmonyOS 应用包名，支持换行或空格批量粘贴\n例如：\ncom.tencent.wechat\ncom.example.customapp',
        text: this.draftText
      })
        .id(`manual-bundle-input-${this.sheetGen}`)
        .width('100%')
        .height(120)
        .fontSize(ThemeFont.body)
        .fontColor(ThemeColors.textPrimary)
        .placeholderColor(ThemeColors.textMuted)
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
        .padding(12)
        .onChange((value: string): void => {
          this.onDraftChange(value);
        })

      if (this.errorText.length > 0) {
        Text(this.errorText)
          .id('manual-bundle-error')
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.statusError)
          .width('100%')
      }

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
          this.onSubmit();
        })
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}