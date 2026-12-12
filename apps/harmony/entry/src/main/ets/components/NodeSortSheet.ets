import { NodeLayoutMode, NodeSortMode } from '@proxypane/contract';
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

const LAYOUT_OPTIONS: LayoutOption[] = [
  { id: 'grid', label: '自适应网格', viewId: 'node-layout-grid-btn' },
  { id: 'list', label: '单列列表', viewId: 'node-layout-list-btn' }
];

const SORT_OPTIONS: SortOption[] = [
  { id: 'default', label: '默认顺序', viewId: 'node-sort-default-btn' },
  { id: 'latency_asc', label: '按延迟从低到高', viewId: 'node-sort-latency-btn' },
  { id: 'hide_timeout', label: '隐藏超时和失败节点', viewId: 'node-sort-hide-timeout-btn' }
];

@Component
export struct NodeSortSheet {
  @Prop nodeLayout: NodeLayoutMode = 'grid';
  @Prop nodeSortMode: NodeSortMode = 'default';
  onSetLayout: (mode: NodeLayoutMode) => void = (): void => {};
  onSetSort: (mode: NodeSortMode) => void = (): void => {};

  build() {
    Column({ space: 14 }) {
      Column({ space: 6 }) {
        Text('显示方式')
          .fontSize(ThemeFont.caption)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.textMuted)
          .padding({ left: 4 })
          .width('100%')

        Column() {
          ForEach(LAYOUT_OPTIONS, (opt: LayoutOption, index: number): void => {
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
        Text('排序与筛选')
          .fontSize(ThemeFont.caption)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.textMuted)
          .padding({ left: 4 })
          .width('100%')

        Column() {
          ForEach(SORT_OPTIONS, (opt: SortOption, index: number): void => {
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
