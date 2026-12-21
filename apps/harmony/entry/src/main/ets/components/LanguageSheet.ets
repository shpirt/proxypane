import { LanguagePreference, tr } from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

export function languageLabel(value: LanguagePreference): string {
  if (value === 'zh-Hans') return '简体中文';
  if (value === 'zh-Hant') return '繁體中文';
  if (value === 'en') return 'English';
  return tr('follow_system');
}

const LANGUAGES: LanguagePreference[] = ['system', 'zh-Hans', 'zh-Hant', 'en'];

@ComponentV2
export struct LanguageSheet {
  @Param preference: LanguagePreference = 'system';
  @Event onSelect: (mode: LanguagePreference) => void = (): void => {};

  build() {
    Column() {
      Column() {
        ForEach(LANGUAGES, (opt: LanguagePreference, index: number): void => {
          if (index > 0) {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })
          }
          Row({ space: 10 }) {
            Text(languageLabel(opt))
              .fontSize(ThemeFont.rowLabel)
              .fontWeight(this.preference === opt ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(ThemeColors.textPrimary)
              .layoutWeight(1)

            if (this.preference === opt) {
              SymbolGlyph($r('sys.symbol.checkmark'))
                .fontSize(18)
                .fontColor([ThemeColors.accentText])
            }
          }
          .id('language-' + opt)
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .onClick((): void => {
            this.onSelect(opt);
          })
        }, (opt: LanguagePreference): string => `${opt}:${this.preference === opt}`)
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
