import { StructuredLatency, tr } from '@proxypane/contract';
import { formatLatencyText, latencyColor, ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct GlobalExitSheet {
  @Prop candidates: string[] = [];
  @Prop selectedTag: string = '';
  @Prop nodeLatencyMap: Record<string, StructuredLatency> = {};
  @Prop memberTypeMap: Record<string, string> = {};
  @Prop busy: boolean = false;
  onPick: (tag: string) => void = (): void => {};

  private delay(tag: string): StructuredLatency | undefined {
    const value = this.nodeLatencyMap[tag];
    return typeof value?.status === 'string' ? value : undefined;
  }

  private delayLabel(tag: string): string {
    return formatLatencyText(this.delay(tag));
  }

  private outboundTypeLabel(tag: string): string {
    const type = this.memberTypeMap[tag];
    if (typeof type !== 'string') return '';
    if (type === 'selector') return tr('manual_proxy_group');
    if (type === 'urltest') return tr('automatic_proxy_group');
    return type;
  }

  build() {
    Column() {
      Column() {
        ForEach(this.candidates, (tag: string, index: number): void => {
          if (index > 0) {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })
          }
          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text(tag)
                .fontSize(ThemeFont.rowLabel)
                .fontWeight(tag === this.selectedTag ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(ThemeColors.textPrimary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
              if (this.outboundTypeLabel(tag).length > 0) {
                Text(this.outboundTypeLabel(tag))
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
                .fontColor(latencyColor(this.delay(tag)))
                .fontFeature("'tnum' 1")
            }

            Row() {
              if (tag === this.selectedTag) {
                SymbolGlyph($r('sys.symbol.checkmark'))
                  .fontSize(18)
                  .fontColor([ThemeColors.accentText])
              }
            }
            .width(22)
            .justifyContent(FlexAlign.Center)
          }
          .id(`global-exit-item-${index}`)
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .enabled(!this.busy)
          .onClick((): void => {
            this.onPick(tag);
          })
        }, (tag: string, index: number): string => `${index}:${tag}:${this.selectedTag === tag}:${this.delayLabel(tag)}`)
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
