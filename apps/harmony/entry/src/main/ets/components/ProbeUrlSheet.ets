import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

interface ProbePreset {
  label: string;
  url: string;
  viewId: string;
}

const PROBE_PRESETS: ProbePreset[] = [
  {
    label: '默认测速地址 (gstatic)',
    url: 'https://www.gstatic.com/generate_204',
    viewId: 'probe-preset-gstatic-btn'
  },
  {
    label: 'Cloudflare',
    url: 'https://cp.cloudflare.com/generate_204',
    viewId: 'probe-preset-cf-btn'
  }
];

@Component
export struct ProbeUrlSheet {
  @Prop currentUrl: string = '';
  @Prop draftUrl: string = '';
  @Prop errorText: string = '';
  @State private customExpanded: boolean = false;
  onDraftChange: (value: string) => void = (): void => {};
  onPickPreset: (url: string) => void = (): void => {};
  onSave: () => void = (): void => {};

  private isCustomCurrent(): boolean {
    if (this.currentUrl.length === 0) {
      return false;
    }
    return !PROBE_PRESETS.some((p: ProbePreset): boolean => p.url === this.currentUrl);
  }

  aboutToAppear(): void {
    this.customExpanded = this.isCustomCurrent();
  }

  build() {
    Column({ space: 14 }) {
      if (this.errorText.length > 0) {
        Text(this.errorText)
          .id('probe-sheet-error')
          .fontSize(ThemeFont.alert)
          .fontColor(ThemeColors.statusError)
          .backgroundColor(ThemeColors.alertRedBg)
          .padding(12)
          .borderRadius(ThemeRadius.control)
          .width('100%')
      }

      Column() {
        ForEach(PROBE_PRESETS, (preset: ProbePreset, index: number): void => {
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
            this.customExpanded = false;
            this.onPickPreset(preset.url);
          })
        }, (preset: ProbePreset): string => `${preset.url}:${!this.customExpanded && this.currentUrl === preset.url}`)

        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)
          .margin({ left: 16 })

        Row({ space: 10 }) {
          Column({ space: 2 }) {
            Text('自定义')
              .fontSize(ThemeFont.rowLabel)
              .fontWeight(this.customExpanded || this.isCustomCurrent() ?
                FontWeight.Medium : FontWeight.Regular)
              .fontColor(ThemeColors.textPrimary)
            Text(this.isCustomCurrent() ? this.currentUrl : '输入自定义 HTTPS 测速地址')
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
          const isPresetDraft = PROBE_PRESETS.some((p: ProbePreset): boolean => p.url === this.draftUrl);
          if (isPresetDraft) {
            this.onDraftChange('');
          }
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
              this.onDraftChange(value);
            })

          Button('保存')
            .id('probe-url-save-btn')
            .width('100%')
            .height(ThemeSpacing.touchMinHeight)
            .borderRadius(ThemeRadius.pill)
            .fontSize(ThemeFont.button)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.onAccent)
            .backgroundColor(ThemeColors.accentFill)
            .onClick((): void => {
              this.onSave();
            })
        }
        .width('100%')
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
