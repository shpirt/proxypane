import { LengthMetrics } from '@kit.ArkUI';
import { MAX_APP_BUNDLES } from '@proxypane/contract';
import {
  isMediumOrLarger, panelBackground, panelPadding, panelRadius, standardContentMaxWidth, ThemeColors, ThemeFont,
  ThemeMotion, ThemeRadius, ThemeSpacing
} from '../theme/ThemeTokens';
import { ListSearchField } from './ListSearchField';
import { APP_CATALOG_CATEGORIES, CatalogAppItem, HARMONY_APP_CATALOG } from './HarmonyAppCatalog';

const CATEGORY_HEIGHT = 32;

@Component
struct CatalogCategoryChip {
  @Prop wide: boolean = false;
  @Prop label: string = '';
  @Prop selected: boolean = false;
  @Prop chipId: string = '';
  onPick: () => void = (): void => {};

  build() {
    Button(this.label)
      .id(this.chipId)
      .height(CATEGORY_HEIGHT)
      .constraintSize({ minWidth: this.wide ? 0 : 72 })
      .padding({ left: this.wide ? 12 : 16, right: this.wide ? 12 : 16 })
      .borderRadius(ThemeRadius.pill)
      .fontSize(this.wide ? 13 : ThemeFont.body)
      .fontWeight(this.selected ? FontWeight.Medium : FontWeight.Regular)
      .fontColor(this.selected ? ThemeColors.onAccent : ThemeColors.textSecondary)
      .backgroundColor(this.selected ? ThemeColors.accentFill : ThemeColors.bgCard)
      .animation(ThemeMotion.colorFast())
      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.95 })
      .accessibilitySelected(this.selected)
      .responseRegion({ x: 0, y: this.wide ? 0 : (CATEGORY_HEIGHT - ThemeSpacing.touchMinHeight) / 2,
        width: '100%', height: this.wide ? CATEGORY_HEIGHT : ThemeSpacing.touchMinHeight })
      .onClick((): void => { this.onPick(); })
  }
}

@Component
struct CatalogAppRow {
  @Prop name: string = '';
  @Prop bundleName: string = '';
  @Prop selected: boolean = false;
  @Prop rowId: string = '';
  onToggle: () => void = (): void => {};

  build() {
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

      // The row owns selection so tapping the checkmark and tapping the label behave alike.
      Checkbox()
        .select(this.selected)
        .selectedColor(ThemeColors.accentFill)
        .width(20).height(20).margin(0)
        .hitTestBehavior(HitTestMode.None)
        .focusable(false)
        .accessibilityLevel('no')
    }
    .id(this.rowId)
    .width('100%')
    .constraintSize({ minHeight: 56 })
    .padding({ left: ThemeSpacing.cardPadding, right: ThemeSpacing.cardPadding, top: 10, bottom: 10 })
    .accessibilityGroup(true)
    .accessibilityChecked(this.selected)
    .alignItems(VerticalAlign.Center)
    .hoverEffect(HoverEffect.Highlight)
    .onClick((): void => {
      this.onToggle();
    })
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
  private readonly apps: Scroller = new Scroller();

  onToggleBundle: (bundleName: string) => void = (): void => {};
  onToggleFilteredAll: (filteredBundles: string[], allSelected: boolean) => void = (): void => {};

  private headerInset(): number {
    return isMediumOrLarger(this.widthBp) ? 0 : ThemeSpacing.pageHorizontal;
  }

  private updateSearch(value: string): void {
    this.searchQuery = value;
    this.apps.scrollToIndex(0);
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
        Column({ space: isMediumOrLarger(this.widthBp) ? 8 : 0 }) {
          ListSearchField({
            idPrefix: 'catalog',
            placeholder: isMediumOrLarger(this.widthBp) ?
              `搜索应用名称或包名（内置 ${HARMONY_APP_CATALOG.length} 项）` : '搜索应用名称或包名',
            query: this.searchQuery,
            onChangeQuery: (value: string): void => { this.updateSearch(value); },
            onClear: (): void => { this.updateSearch(''); }
          })
          .width(LayoutPolicy.matchParent)
          .margin({ left: this.headerInset(), right: this.headerInset() })

          List({ space: isMediumOrLarger(this.widthBp) ? 6 : 8, scroller: this.categories }) {
            ForEach(APP_CATALOG_CATEGORIES, (cat: string, index: number): void => {
              ListItem() {
                CatalogCategoryChip({
                  wide: isMediumOrLarger(this.widthBp),
                  label: cat,
                  selected: this.selectedCategory === cat,
                  chipId: `catalog-cat-${cat}`,
                  onPick: (): void => {
                    if (this.selectedCategory !== cat) {
                      this.selectedCategory = cat;
                      this.apps.scrollToIndex(0);
                    }
                    this.categories.scrollToIndex(index, true, ScrollAlign.AUTO);
                  }
                })
              }
            }, (cat: string): string => cat)
          }
          .id('catalog-categories')
          .listDirection(Axis.Horizontal)
          .alignListItem(ListItemAlign.Center)
          .contentStartOffset(this.headerInset())
          .contentEndOffset(this.headerInset())
          .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(10) })
          .scrollBar(BarState.Off)
          .width('100%')
          .height(isMediumOrLarger(this.widthBp) ? CATEGORY_HEIGHT : ThemeSpacing.touchMinHeight)
          .margin({ top: isMediumOrLarger(this.widthBp) ? 0 : 4 })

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
                .padding({ left: 10, right: isMediumOrLarger(this.widthBp) ? 2 : 0, top: 4, bottom: 4 })
                .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) ? 0 : ThemeSpacing.touchMinHeight })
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
          .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) ? 0 : ThemeSpacing.touchMinHeight })
          .padding(isMediumOrLarger(this.widthBp) ? { left: 2, top: 4 } :
            { left: ThemeSpacing.pageHorizontal, right: ThemeSpacing.pageHorizontal })
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
      }
      .width('100%')
      .padding({ left: isMediumOrLarger(this.widthBp) ? 16 : 0,
        right: isMediumOrLarger(this.widthBp) ? 16 : 0, top: 8, bottom: isMediumOrLarger(this.widthBp) ? 10 : 0 })
      .alignItems(HorizontalAlign.Center)

      if (!isMediumOrLarger(this.widthBp)) {
        Divider().color(ThemeColors.divider).strokeWidth('1px')
          .margin({ left: ThemeSpacing.pageHorizontal, right: ThemeSpacing.pageHorizontal })
      }
      Column() {
        List({ scroller: this.apps }) {
          ListItemGroup() {
            if (this.filteredApps().length === 0) {
              ListItem() {
                Text('未找到匹配应用，可返回上一页「手动添加包名」')
                  .fontSize(ThemeFont.body)
                  .fontColor(ThemeColors.textMuted)
                  .textAlign(TextAlign.Center)
                  .padding({ left: 16, right: 16, top: 24, bottom: 24 })
                  .width('100%')
              }
            } else {
              ForEach(this.filteredApps(), (item: CatalogAppItem, index: number): void => {
                ListItem() {
                  CatalogAppRow({
                    name: item.name,
                    bundleName: item.bundleName,
                    selected: this.selectedBundles.indexOf(item.bundleName) >= 0,
                    rowId: `catalog-app-${index}`,
                    onToggle: (): void => {
                      this.onToggleBundle(item.bundleName);
                    }
                  })
                }
              }, (item: CatalogAppItem): string => item.bundleName)
            }
          }
          .divider({
            strokeWidth: '1px', color: ThemeColors.divider,
            startMargin: ThemeSpacing.cardPadding, endMargin: ThemeSpacing.cardPadding
          })
          .backgroundColor(panelBackground(this.widthBp))
          .borderRadius(panelRadius(this.widthBp))
          .clip(true)
        }
        .id('catalog-app-list')
        .contentEndOffset(this.bottomInset)
        .width('100%').height('100%')
        .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
        .scrollBar(isMediumOrLarger(this.widthBp) ? BarState.Auto : BarState.Off)
        .borderRadius(panelRadius(this.widthBp))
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
