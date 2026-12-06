import { MAX_APP_BUNDLES } from '@proxypane/contract';
import { standardContentMaxWidth, ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';
import { APP_CATALOG_CATEGORIES, CatalogAppItem, HARMONY_APP_CATALOG } from './HarmonyAppCatalog';

@Component
export struct AppCatalogPickerPage {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop selectedBundles: string[] = [];

  @State private searchQuery: string = '';
  @State private selectedCategory: string = '全部';

  onToggleBundle: (bundleName: string) => void = (): void => {};
  onToggleFilteredAll: (filteredBundles: string[], allSelected: boolean) => void = (): void => {};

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
          .width('100%')
          .height(ThemeSpacing.touchMinHeight)
          .padding({ left: 14, right: 8 })
          .backgroundColor(ThemeColors.bgCard)
          .borderRadius(ThemeRadius.pill)

          Scroll() {
            Row({ space: 6 }) {
              ForEach(APP_CATALOG_CATEGORIES, (cat: string): void => {
                Button(cat)
                  .id(`catalog-cat-${cat}`)
                  .height(32)
                  .padding({ left: 14, right: 14 })
                  .borderRadius(ThemeRadius.pill)
                  .fontSize(13)
                  .fontWeight(this.selectedCategory === cat ? FontWeight.Medium : FontWeight.Regular)
                  .fontColor(this.selectedCategory === cat ? ThemeColors.onAccent : ThemeColors.textSecondary)
                  .backgroundColor(this.selectedCategory === cat ? ThemeColors.accentFill : ThemeColors.bgCard)
                  .onClick((): void => {
                    this.selectedCategory = cat;
                  })
              }, (cat: string): string => `${cat}:${this.selectedCategory === cat}`)
            }
          }
          .scrollable(ScrollDirection.Horizontal)
          .scrollBar(BarState.Off)
          .align(Alignment.Start)
          .width('100%')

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
          .padding({ left: 2, top: 4 })
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 10 })
      .alignItems(HorizontalAlign.Center)

      Scroll() {
        Column() {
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
                if (index > 0) {
                  Divider()
                    .strokeWidth('1px')
                    .color(ThemeColors.divider)
                    .margin({ left: 16 })
                }
                Row({ space: 12 }) {
                  Column({ space: 2 }) {
                    Text(item.name)
                      .fontSize(ThemeFont.rowLabel)
                      .fontColor(ThemeColors.textPrimary)
                    Text(item.bundleName)
                      .fontSize(ThemeFont.caption)
                      .fontColor(ThemeColors.textMuted)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start)

                  Row() {
                    if (this.selectedBundles.indexOf(item.bundleName) >= 0) {
                      SymbolGlyph($r('sys.symbol.checkmark'))
                        .fontSize(13)
                        .fontColor([ThemeColors.onAccent])
                    }
                  }
                  .width(22)
                  .height(22)
                  .borderRadius(ThemeRadius.pill)
                  .backgroundColor(this.selectedBundles.indexOf(item.bundleName) >= 0 ?
                    ThemeColors.accentFill : Color.Transparent)
                  .border({
                    width: this.selectedBundles.indexOf(item.bundleName) >= 0 ? 0 : 1.5,
                    color: ThemeColors.textMuted
                  })
                  .justifyContent(FlexAlign.Center)
                }
                .id(`catalog-app-${index}`)
                .width('100%')
                .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
                .padding({ left: 16, right: 16, top: 10, bottom: 10 })
                .alignItems(VerticalAlign.Center)
                .hoverEffect(HoverEffect.Highlight)
                .onClick((): void => {
                  this.onToggleBundle(item.bundleName);
                })
              }, (item: CatalogAppItem): string =>
                `${item.bundleName}:${this.selectedBundles.indexOf(item.bundleName) >= 0}`)
            }
          }
          .width('100%')
          .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
          .backgroundColor(ThemeColors.bgCard)
          .borderRadius(ThemeRadius.card)
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 24 })
        .alignItems(HorizontalAlign.Center)
      }
      .align(Alignment.Top)
      .layoutWeight(1)
      .width('100%')
    }
    .width('100%')
    .height('100%')
    .backgroundColor(ThemeColors.bgCanvas)
  }
}