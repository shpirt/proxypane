import { tr, DEFAULT_NODE_PROBE_URL } from '@proxypane/contract';
import { FeedbackLine } from './FeedbackLine';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

interface ProbePreset {
  label: string;
  url: string;
  viewId: string;
}

function probePresets(): ProbePreset[] {
  return [
    {
      label: tr('default_test_url_gstatic'),
      url: DEFAULT_NODE_PROBE_URL,
      viewId: 'probe-preset-gstatic-btn'
    },
    {
      label: 'Cloudflare',
      url: 'https://cp.cloudflare.com/generate_204',
      viewId: 'probe-preset-cf-btn'
    }
  ];
}

export function customProbeUrl(current: string): string | undefined {
  return current && !probePresets().some((p: ProbePreset): boolean => p.url === current) ? current : undefined;
}

@ComponentV2
export struct ProbeUrlSheet {
  @Param currentUrl: string = '';
  @Param draftUrl: string | undefined = undefined;
  @Param errorText: string = '';
  @Event onEdit: (url: string) => void = (): void => {};
  @Event onSave: (url: string) => void = (): void => {};

  build() {
    Column({ space: 14 }) {
      Column() {
        ForEach(probePresets(), (preset: ProbePreset, index: number): void => {
          if (index > 0) {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })
          }
          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text(preset.label)
                .fontSize(ThemeFont.rowLabel)
                .fontWeight(this.draftUrl === undefined && this.currentUrl === preset.url ?
                  FontWeight.Medium : FontWeight.Regular)
                .fontColor(ThemeColors.textPrimary)
              Text(preset.url)
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textMuted)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)

            if (this.draftUrl === undefined && this.currentUrl === preset.url) {
              SymbolGlyph($r('sys.symbol.checkmark'))
                .fontSize(18)
                .fontColor([ThemeColors.accentText])
            }
          }
          .id(preset.viewId)
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .onClick((): void => {
            this.onSave(preset.url);
          })
        }, (preset: ProbePreset): string => preset.url)

        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)
          .margin({ left: 16 })

        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(tr('custom'))
              .fontSize(ThemeFont.rowLabel)
              .fontWeight(this.draftUrl !== undefined ?
                FontWeight.Medium : FontWeight.Regular)
              .fontColor(ThemeColors.textPrimary)
            Text(tr('custom_https_test_url'))
              .fontSize(ThemeFont.caption)
              .fontColor(ThemeColors.textMuted)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)

          if (this.draftUrl !== undefined) {
            SymbolGlyph($r('sys.symbol.checkmark'))
              .fontSize(18)
              .fontColor([ThemeColors.accentText])
          }
        }
        .id('probe-custom-row-btn')
        .width('100%')
        .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
        .padding({ left: 16, right: 16, top: 10, bottom: 10 })
        .onClick((): void => {
          if (this.draftUrl === undefined) this.onEdit('');
        })
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)

      if (this.draftUrl !== undefined) {
        Column() {
          TextInput({ placeholder: 'https://example.com/generate_204', text: this.draftUrl })
            .id('probe-url-input')
            .width('100%')
            .height(ThemeSpacing.touchMinHeight)
            .backgroundColor(ThemeColors.bgCard)
            .fontColor(ThemeColors.textPrimary)
            .placeholderColor(ThemeColors.textMuted)
            .borderRadius(ThemeRadius.control)
            .padding({ left: 16, right: 16 })
            .onChange((value: string): void => {
              this.onEdit(value);
            })
          FeedbackLine({ errorId: 'probe-sheet-error', message: this.errorText })
            .padding({ left: 16, right: 16 })
        }
        .width('100%')
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
