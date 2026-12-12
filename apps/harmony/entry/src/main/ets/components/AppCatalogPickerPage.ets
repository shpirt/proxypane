import { LengthMetrics } from '@kit.ArkUI';
import { MAX_APP_BUNDLES } from '@proxypane/contract';
import {
  isMediumOrLarger, panelCorners, panelPadding, standardContentMaxWidth, ThemeColors, ThemeFont, ThemeMotion, ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';
import { APP_CATALOG_CATEGORIES, CatalogAppItem, HARMONY_APP_CATALOG } from './HarmonyAppCatalog';

const CATEGORY_HEIGHT = 32;

@Component
struct CatalogCategoryChip {
  @Prop label: string = '';
  @Prop selected: boolean = false;
  @Prop chipId: string = '';
  onPick: () => void = (): void => {};

  build() {
    Button(this.label)
      .id(this.chipId)
      .height(CATEGORY_HEIGHT)
      .padding({ left: 12, right: 12 })
      .borderRadius(ThemeRadius.pill)
      .fontSize(13)
      .fontWeight(this.selected ? FontWeight.Medium : FontWeight.Regular)
      .fontColor(this.selected ? ThemeColors.onAccent : ThemeColors.textSecondary)
      .backgroundColor(this.selected ? ThemeColors.accentFill : ThemeColors.bgCard)
      .animation(ThemeMotion.colorFast())
      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.95 })
      .onClick((): void => {
        this.onPick();
      })
  }
}

@Component
struct CatalogAppRow {
  @Prop name: string = '';
  @Prop bundleName: string = '';
  @Prop selected: boolean = false;
  @Prop rowId: string = '';
  @Prop showDivider: boolean = false;
  onToggle: () => void = (): void => {};

  build() {
    Column() {
      if (this.showDivider) {
        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)
          .margin({ left: 16 })
      }
      Row({ space: 12 }) {
        Column({ space: 2 }) {
          Text(this.name)
            .fontSize(ThemeFont.rowLabel)
            .fontColor(ThemeColors.textPrimary)
          Text(this.bundleName)
            .fontSize(ThemeFont.caption)
            .fontColor(ThemeColors.textMuted)
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)

        Row() {
          if (this.selected) {
            SymbolGlyph($r('sys.symbol.checkmark'))
              .fontSize(13)
              .fontColor([ThemeColors.onAccent])
              .transition(ThemeMotion.scaleFade())
          }
        }
        .width(22)
        .height(22)
        .borderRadius(ThemeRadius.pill)
        .backgroundColor(this.selected ? ThemeColors.accentFill : Color.Transparent)
        .border({
          width: this.selected ? 0 : 1.5,
          color: ThemeColors.textMuted
        })
        .animation(ThemeMotion.colorFast())
        .justifyContent(FlexAlign.Center)
      }
      .id(this.rowId)
      .width('100%')
      .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
      .padding({ left: 16, right: 16, top: 10, bottom: 10 })
      .alignItems(VerticalAlign.Center)
      .hoverEffect(HoverEffect.Highlight)
      .onClick((): void => {
        this.onToggle();
      })
    }
    .width('100%')
  }
}

@Component
export struct AppCatalogPickerPage {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop bottomInset: number = 0;
  @Prop selectedBundles: string[] = [];

  @State private searchQuery: string = '';
  @State private selectedCategory: string = '全部';
  private readonly categories: Scroller = new Scroller();

  onToggleBundle: (bundleName: string) => void = (): void => {};
  onToggleFilteredAll: (filteredBundles: string[], allSelected: boolean) => void = (): void => {};

  private headerInset(): number {
    return isMediumOrLarger(this.widthBp) ? 0 : ThemeSpacing.pageHorizontal;
  }

  private filteredApps(): CatalogAppItem[] {
    const q = this.searchQuery.trim().toLowerCase();
    const out: CatalogAppItem[] = [];
    for (let i = 0; i < HARMONY_APP_CATALOG.length; i++) {
      const item = HARMONY_APP_CATALOG[i];
      if (this.selectedCategory !== '全部' && item.category !== this.selectedCategory) {
        continue;
      }
      if (q.length > 0 &&
        item.name.toLowerCase().indexOf(q) < 0 &&
        item.bundleName.toLowerCase().indexOf(q) < 0) {
        continue;
      }
      out.push(item);
    }
    return out;
  }

  private allFilteredSelected(items: CatalogAppItem[]): boolean {
    if (items.length === 0) {
      return false;
    }
    for (let i = 0; i < items.length; i++) {
      if (this.selectedBundles.indexOf(items[i].bundleName) < 0) {
        return false;
      }
    }
    return true;
  }

  build() {
    Column() {
      Column() {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.magnifyingglass'))
              .fontSize(17)
              .fontColor([ThemeColors.textMuted])

            TextInput({ placeholder: `搜索应用名称或包名（内置 ${HARMONY_APP_CATALOG.length} 项）`, text: this.searchQuery })
              .id('catalog-search-input')
              .layoutWeight(1)
              .height(ThemeSpacing.touchMinHeight)
              .backgroundColor(Color.Transparent)
              .fontColor(ThemeColors.textPrimary)
              .placeholderColor(ThemeColors.textMuted)
              .padding(0)
              .onChange((value: string): void => {
                this.searchQuery = value;
              })

            if (this.searchQuery.length > 0) {
              Row() {
                SymbolGlyph($r('sys.symbol.xmark'))
                  .fontSize(16)
                  .fontColor([ThemeColors.textMuted])
              }
              .id('catalog-search-clear-btn')
              .width(36)
              .height(36)
              .justifyContent(FlexAlign.Center)
              .onClick((): void => {
                this.searchQuery = '';
              })
            }
          }
          .width(LayoutPolicy.matchParent)
          .margin({ left: this.headerInset(), right: this.headerInset() })
          .height(ThemeSpacing.touchMinHeight)
          .padding({ left: 14, right: 8 })
          .backgroundColor(ThemeColors.bgCard)
          .borderRadius(ThemeRadius.pill)

          List({ space: 6, scroller: this.categories }) {
            ForEach(APP_CATALOG_CATEGORIES, (cat: string, index: number): void => {
              ListItem() {
                CatalogCategoryChip({
                  label: cat,
                  selected: this.selectedCategory === cat,
                  chipId: `catalog-cat-${cat}`,
                  onPick: (): void => {
                    this.selectedCategory = cat;
                    this.categories.scrollToIndex(index, true, ScrollAlign.AUTO);
                  }
                })
              }
            }, (cat: string): string => cat)
          }
          .listDirection(Axis.Horizontal)
          .contentStartOffset(this.headerInset())
          .contentEndOffset(this.headerInset())
          .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(16) })
          .scrollBar(BarState.Off)
          .width('100%')
          .height(CATEGORY_HEIGHT)

          Row() {
            Text(`已选 ${this.selectedBundles.length} / ${MAX_APP_BUNDLES}`)
              .fontSize(ThemeFont.caption)
              .fontWeight(FontWeight.Medium)
              .fontColor(ThemeColors.textMuted)
              .fontFeature("'tnum' 1")
              .layoutWeight(1)

            if (this.filteredApps().length > 0) {
              Text(this.allFilteredSelected(this.filteredApps()) ? '取消当前组' : '全选当前')
                .id('catalog-toggle-all-btn')
                .fontSize(ThemeFont.caption)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.accentText)
                .padding({ left: 10, right: 2, top: 4, bottom: 4 })
                .onClick((): void => {
                  const items = this.filteredApps();
                  const bundles: string[] = [];
                  for (let i = 0; i < items.length; i++) {
                    bundles.push(items[i].bundleName);
                  }
                  this.onToggleFilteredAll(bundles, this.allFilteredSelected(items));
                })
            }
          }
          .width('100%')
          .padding({ left: this.headerInset() + 2, right: this.headerInset(), top: 4 })
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
      }
      .width('100%')
      .padding({ left: isMediumOrLarger(this.widthBp) ? 16 : 0,
        right: isMediumOrLarger(this.widthBp) ? 16 : 0, top: 8, bottom: 10 })
      .alignItems(HorizontalAlign.Center)

      Column() {
        Scroll() {
          Column() {
            if (this.filteredApps().length === 0) {
              Text('未找到匹配应用，可返回上一页「手动添加包名」')
                .fontSize(ThemeFont.body)
                .fontColor(ThemeColors.textMuted)
                .textAlign(TextAlign.Center)
                .padding({ left: 16, right: 16, top: 24, bottom: 24 })
                .width('100%')
            } else {
              ForEach(this.filteredApps(), (item: CatalogAppItem, index: number): void => {
                CatalogAppRow({
                  name: item.name,
                  bundleName: item.bundleName,
                  selected: this.selectedBundles.indexOf(item.bundleName) >= 0,
                  rowId: `catalog-app-${index}`,
                  showDivider: index > 0,
                  onToggle: (): void => {
                    this.onToggleBundle(item.bundleName);
                  }
                })
              }, (item: CatalogAppItem): string => item.bundleName)
            }
          }
          .width('100%')
          .backgroundColor(ThemeColors.bgCard)
          .borderRadius(ThemeRadius.card)
        }
        .align(Alignment.Top)
        .contentEndOffset(this.bottomInset)
        .width('100%').height('100%')
        .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
        .backgroundColor(isMediumOrLarger(this.widthBp) ? Color.Transparent : ThemeColors.bgCard)
        .borderRadius(panelCorners(this.widthBp))
        .clip(true)
      }
      .width('100%')
      .padding(panelPadding(this.widthBp))
      .alignItems(HorizontalAlign.Center)
      .layoutWeight(1)
    }
    .width('100%')
    .height(LayoutPolicy.matchParent)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], this.bottomInset > 0 ? [LayoutSafeAreaEdge.BOTTOM] : [])
    .backgroundColor(ThemeColors.bgCanvas)
  }
}
