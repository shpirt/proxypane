import { tr, NodeLayoutMode, NodeSortMode } from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

interface LayoutOption {
  id: NodeLayoutMode;
  label: string;
  viewId: string;
}

interface SortOption {
  id: NodeSortMode;
  label: string;
  viewId: string;
}

function layoutOptions(): LayoutOption[] {
  return [
    { id: 'grid', label: tr('adaptive_grid'), viewId: 'node-layout-grid-btn' },
    { id: 'list', label: tr('single_column'), viewId: 'node-layout-list-btn' }
  ];
}

function sortOptions(): SortOption[] {
  return [
    { id: 'default', label: tr('default_order'), viewId: 'node-sort-default-btn' },
    { id: 'latency_asc', label: tr('lowest_latency_first'), viewId: 'node-sort-latency-btn' },
    { id: 'hide_timeout', label: tr('hide_timeouts_and_failures'), viewId: 'node-sort-hide-timeout-btn' }
  ];
}

@ComponentV2
export struct NodeSortSheet {
  @Param nodeLayout: NodeLayoutMode = 'grid';
  @Param nodeSortMode: NodeSortMode = 'default';
  @Event onSetLayout: (mode: NodeLayoutMode) => void = (): void => {};
  @Event onSetSort: (mode: NodeSortMode) => void = (): void => {};

  build() {
    Column({ space: 14 }) {
      Column({ space: 6 }) {
        Text(tr('layout'))
          .fontSize(ThemeFont.caption)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.textMuted)
          .padding({ left: 4 })
          .width('100%')

        Column() {
          ForEach(layoutOptions(), (opt: LayoutOption, index: number): void => {
            if (index > 0) {
              Divider()
                .strokeWidth('1px')
                .color(ThemeColors.divider)
                .margin({ left: 16 })
            }
            Row({ space: 10 }) {
              Text(opt.label)
                .fontSize(ThemeFont.rowLabel)
                .fontWeight(this.nodeLayout === opt.id ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(ThemeColors.textPrimary)
                .layoutWeight(1)

              if (this.nodeLayout === opt.id) {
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
              this.onSetLayout(opt.id);
            })
          }, (opt: LayoutOption): string => `${opt.id}:${this.nodeLayout === opt.id}`)
        }
        .width('100%')
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
      }
      .width('100%')

      Column({ space: 6 }) {
        Text(tr('sort_filter'))
          .fontSize(ThemeFont.caption)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.textMuted)
          .padding({ left: 4 })
          .width('100%')

        Column() {
          ForEach(sortOptions(), (opt: SortOption, index: number): void => {
            if (index > 0) {
              Divider()
                .strokeWidth('1px')
                .color(ThemeColors.divider)
                .margin({ left: 16 })
            }
            Row({ space: 10 }) {
              Text(opt.label)
                .fontSize(ThemeFont.rowLabel)
                .fontWeight(this.nodeSortMode === opt.id ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(ThemeColors.textPrimary)
                .layoutWeight(1)

              if (this.nodeSortMode === opt.id) {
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
              this.onSetSort(opt.id);
            })
          }, (opt: SortOption): string => `${opt.id}:${this.nodeSortMode === opt.id}`)
        }
        .width('100%')
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
      }
      .width('100%')
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
