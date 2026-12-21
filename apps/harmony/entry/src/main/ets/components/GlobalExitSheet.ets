import { StructuredLatency, tr } from '@proxypane/contract';
import { formatLatencyText, latencyColor, ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@ComponentV2
export struct GlobalExitSheet {
  @Param candidates: string[] = [];
  @Param selectedTag: string = '';
  @Param nodeLatencyMap: Record<string, StructuredLatency> = {};
  @Param memberTypeMap: Record<string, string> = {};
  @Param busy: boolean = false;
  @Event onPick: (tag: string) => void = (): void => {};

  // RoutingPlan supplies unique tags. Positions may change independently of the selection.
  @Computed
  get positions(): Map<string, number> {
    const positions = new Map<string, number>();
    this.candidates.forEach((tag: string, index: number): void => { positions.set(tag, index); });
    return positions;
  }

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
        ForEach(this.candidates, (tag: string): void => {
          if (tag !== this.candidates[0]) {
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
          .id(`global-exit-item-${this.positions.get(tag)}`)
          .accessibilitySelected(tag === this.selectedTag)
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .enabled(!this.busy)
          .onClick((): void => {
            this.onPick(tag);
          })
        }, (tag: string): string => tag)
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
