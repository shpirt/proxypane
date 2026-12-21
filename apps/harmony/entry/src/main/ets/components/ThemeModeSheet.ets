import { tr, ThemeMode } from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

interface ThemeOption {
  id: ThemeMode;
  label: string;
  viewId: string;
}

function themeOptions(): ThemeOption[] {
  return [
    { id: 'system', label: tr('follow_system'), viewId: 'theme-system-btn' },
    { id: 'light', label: tr('light'), viewId: 'theme-light-btn' },
    { id: 'dark', label: tr('dark'), viewId: 'theme-dark-btn' }
  ];
}

@ComponentV2
export struct ThemeModeSheet {
  @Param themeMode: ThemeMode = 'system';
  @Event onSelect: (mode: ThemeMode) => void = (): void => {};

  build() {
    Column() {
      Column() {
        ForEach(themeOptions(), (opt: ThemeOption, index: number): void => {
          if (index > 0) {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })
          }
          Row({ space: 10 }) {
            Text(opt.label)
              .fontSize(ThemeFont.rowLabel)
              .fontWeight(this.themeMode === opt.id ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(ThemeColors.textPrimary)
              .layoutWeight(1)

            if (this.themeMode === opt.id) {
              SymbolGlyph($r('sys.symbol.checkmark'))
                .fontSize(18)
                .fontColor([ThemeColors.accentText])
            }
          }
          .id(opt.viewId)
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .onClick((): void => {
            this.onSelect(opt.id);
          })
        }, (opt: ThemeOption): string => `${opt.id}:${this.themeMode === opt.id}`)
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
