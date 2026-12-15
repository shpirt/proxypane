import { tr } from '@proxypane/contract';
import { FeedbackLine } from './FeedbackLine';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct ManualBundleSheet {
  @State private draftText: string = '';
  @State private errorText: string = '';
  onSubmit: (draft: string) => string = (): string => tr('could_not_add_app');

  build() {
    Column({ space: 12 }) {
      TextArea({
        placeholder: tr('bundle_examples'),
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

      FeedbackLine({ errorId: 'manual-bundle-error', message: this.errorText, hint: tr('bundle_separator_hint') })

      Button(tr('add_to_list'))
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
