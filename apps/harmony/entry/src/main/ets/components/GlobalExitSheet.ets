import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct GlobalExitSheet {
  @Prop candidates: string[] = [];
  @Prop selectedTag: string = '';
  @Prop nodeDelayMap: Record<string, string> = {};
  @Prop memberTypeMap: Record<string, string> = {};
  @Prop busy: boolean = false;
  onPick: (tag: string) => void = (): void => {};

  private delayLabel(tag: string): string {
    return this.nodeDelayMap[tag] ?? '';
  }

  private protoLabel(tag: string): string {
    return this.memberTypeMap[tag] ?? '';
  }

  private delayColor(label: string): Resource {
    if (label === '超时' || label === '不可用') {
      return ThemeColors.statusError;
    }
    if (label.endsWith('ms')) {
      const val = parseInt(label, 10);
      if (!Number.isNaN(val) && val > 250) {
        return ThemeColors.statusWarn;
      }
      return ThemeColors.statusOk;
    }
    return ThemeColors.textMuted;
  }

  build() {
    Column() {
      Column() {
        ForEach(this.candidates, (tag: string, index: number): void => {
          if (index > 0) {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 48 })
          }
          Row({ space: 10 }) {
            Row() {
              if (tag === this.selectedTag) {
                SymbolGlyph($r('sys.symbol.checkmark'))
                  .fontSize(18)
                  .fontColor([ThemeColors.accentText])
              }
            }
            .width(22)
            .justifyContent(FlexAlign.Center)

            Column({ space: 2 }) {
              Text(tag)
                .fontSize(ThemeFont.rowLabel)
                .fontWeight(tag === this.selectedTag ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(ThemeColors.textPrimary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              if (this.protoLabel(tag).length > 0) {
                Text(this.protoLabel(tag))
                  .fontSize(ThemeFont.caption)
                  .fontColor(ThemeColors.textMuted)
                  .maxLines(1)
              }
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)

            if (this.delayLabel(tag).length > 0) {
              Text(this.delayLabel(tag))
                .fontSize(ThemeFont.rowValue)
                .fontWeight(FontWeight.Medium)
                .fontColor(this.delayColor(this.delayLabel(tag)))
                .fontFeature("'tnum' 1")
            }
          }
          .id(`global-exit-item-${index}`)
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .enabled(!this.busy)
          .onClick((): void => {
            this.onPick(tag);
          })
        }, (tag: string): string => `${tag}:${this.selectedTag === tag}:${this.delayLabel(tag)}`)
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
