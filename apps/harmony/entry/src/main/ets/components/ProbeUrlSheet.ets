import { tr, DEFAULT_NODE_PROBE_URL, validProbeUrl } from '@proxypane/contract';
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

@Component
export struct ProbeUrlSheet {
  @Prop currentUrl: string = '';
  @State private draftUrl: string = '';
  @State private errorText: string = '';
  @State private customExpanded: boolean = false;
  onSave: (url: string) => void = (): void => {};

  private isCustomCurrent(): boolean {
    if (this.currentUrl.length === 0) {
      return false;
    }
    return !probePresets().some((p: ProbePreset): boolean => p.url === this.currentUrl);
  }

  aboutToAppear(): void {
    this.customExpanded = this.isCustomCurrent();
    this.draftUrl = this.customExpanded ? this.currentUrl : '';
  }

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
                .fontWeight(!this.customExpanded && this.currentUrl === preset.url ?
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

            if (!this.customExpanded && this.currentUrl === preset.url) {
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
        }, (preset: ProbePreset): string => `${preset.url}:${!this.customExpanded && this.currentUrl === preset.url}`)

        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)
          .margin({ left: 16 })

        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text(tr('custom'))
              .fontSize(ThemeFont.rowLabel)
              .fontWeight(this.customExpanded || this.isCustomCurrent() ?
                FontWeight.Medium : FontWeight.Regular)
              .fontColor(ThemeColors.textPrimary)
            Text(this.isCustomCurrent() ? this.currentUrl : tr('custom_https_test_url'))
              .fontSize(ThemeFont.caption)
              .fontColor(ThemeColors.textMuted)
              .maxLines(1)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
          }
          .layoutWeight(1)
          .alignItems(HorizontalAlign.Start)

          if (this.customExpanded || this.isCustomCurrent()) {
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
          this.customExpanded = true;
        })
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)

      if (this.customExpanded) {
        Column({ space: 12 }) {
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
              this.draftUrl = value;
              this.errorText = '';
            })

          FeedbackLine({ errorId: 'probe-sheet-error', message: this.errorText, hint: tr('probe_url_hint') })

          Button(tr('save'))
            .id('probe-url-save-btn')
            .width('100%')
            .height(ThemeSpacing.touchMinHeight)
            .borderRadius(ThemeRadius.pill)
            .fontSize(ThemeFont.button)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.onAccent)
            .backgroundColor(ThemeColors.accentFill)
            .onClick((): void => {
              const url = this.draftUrl.trim();
              if (!validProbeUrl(url)) {
                this.errorText = tr('probe_url_error');
                return;
              }
              this.onSave(url);
            })
        }
        .width('100%')
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
