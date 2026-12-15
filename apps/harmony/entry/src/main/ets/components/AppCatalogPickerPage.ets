import { LengthMetrics } from '@kit.ArkUI';
import { tr, MAX_APP_BUNDLES } from '@proxypane/contract';
import {
  isMediumOrLarger, panelBackground, panelPadding, panelRadius, standardContentMaxWidth, ThemeColors, ThemeFont,
  ThemeMotion, ThemeRadius, ThemeSpacing
} from '../theme/ThemeTokens';
import { ListSearchField } from './ListSearchField';
import { APP_CATALOG_CATEGORIES, CatalogAppItem, CatalogResults, HARMONY_APP_CATALOG, searchCatalog } from './HarmonyAppCatalog';

const CATEGORY_HEIGHT = 32;

function categoryLabel(category: string): string {
  switch (category) {
    case 'social': return tr('social');
    case 'finance': return tr('finance');
    case 'media': return tr('media');
    case 'travel': return tr('shopping_travel');
    case 'office': return tr('office_cloud');
    case 'tools': return tr('utilities');
    default: return tr('all');
  }
}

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
  @State private selectedCategory: string = APP_CATALOG_CATEGORIES[0];
  @State private results: CatalogResults = searchCatalog('', APP_CATALOG_CATEGORIES[0]);
  private readonly categories: Scroller = new Scroller();
  private readonly apps: Scroller = new Scroller();

  onToggleBundle: (bundleName: string) => void = (): void => {};
  onToggleFilteredAll: (filteredBundles: string[]) => void = (): void => {};

  private headerInset(): number {
    return isMediumOrLarger(this.widthBp) ? 0 : ThemeSpacing.pageHorizontal;
  }

  private updateResults(query: string, category: string): void {
    this.searchQuery = query;
    this.selectedCategory = category;
    this.results = searchCatalog(query, category);
    this.apps.scrollToIndex(0);
  }

  private selectCategory(index: number): void {
    const category = APP_CATALOG_CATEGORIES[index];
    if (this.selectedCategory !== category) {
      this.updateResults(this.searchQuery, category);
    }
    this.categories.scrollToIndex(index, true, index === 0 ? ScrollAlign.START : ScrollAlign.AUTO);
  }

  private selectionSummary(): string {
    const count = this.selectedBundles.length;
    const remaining = MAX_APP_BUNDLES - count;
    if (remaining === 0) return tr('selected_limit', [String(count)]);
    if (remaining < this.results.items.length) return tr('selected_remaining', [String(count), String(remaining)]);
    return tr('selected_count', [String(count)]);
  }

  private selectionAction(): string {
    const items = this.results.items;
    const allSelected = items.every((item: CatalogAppItem): boolean => this.selectedBundles.includes(item.bundleName));
    return allSelected ? tr('deselect_visible', [String(items.length)]) : tr('select_visible', [String(items.length)]);
  }

  @Builder
  private emptyResults() {
    Column({ space: 6 }) {
      Text(this.results.otherCategoriesOnly ? tr('category_no_matches', [categoryLabel(this.selectedCategory)]) : tr('no_matching_apps'))
        .fontSize(ThemeFont.rowValue)
        .fontColor(ThemeColors.textSecondary)
        .textAlign(TextAlign.Center)
      if (this.results.otherCategoriesOnly) {
        Button(tr('search_all_categories'))
          .id('catalog-search-all-btn')
          .height(ThemeSpacing.touchMinHeight)
          .fontSize(ThemeFont.rowValue)
          .fontColor(ThemeColors.accentText)
          .backgroundColor(Color.Transparent)
          .onClick((): void => { this.selectCategory(0); })
      } else {
        Text(tr('manual_entry_hint'))
          .fontSize(ThemeFont.body)
          .fontColor(ThemeColors.textMuted)
          .textAlign(TextAlign.Center)
      }
    }
    .padding({ left: 16, right: 16, top: 24, bottom: 24 })
    .width('100%')
  }

  build() {
    Column() {
      Column() {
        Column() {
          ListSearchField({
            idPrefix: 'catalog',
            placeholder: isMediumOrLarger(this.widthBp) ?
              tr('search_catalog', [String(HARMONY_APP_CATALOG.length)]) : tr('search_app_bundle'),
            query: this.searchQuery,
            onChangeQuery: (value: string): void => { this.updateResults(value, this.selectedCategory); },
            onClear: (): void => { this.updateResults('', this.selectedCategory); }
          })
          .width(LayoutPolicy.matchParent)
          .margin({ left: this.headerInset(), right: this.headerInset() })

          List({ space: isMediumOrLarger(this.widthBp) ? 6 : 8, scroller: this.categories }) {
            ForEach(APP_CATALOG_CATEGORIES, (cat: string, index: number): void => {
              ListItem() {
                CatalogCategoryChip({
                  wide: isMediumOrLarger(this.widthBp),
                  label: categoryLabel(cat),
                  selected: this.selectedCategory === cat,
                  chipId: `catalog-cat-${cat}`,
                  onPick: (): void => { this.selectCategory(index); }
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
          .margin({ top: isMediumOrLarger(this.widthBp) ? 8 : 4 })

          Row() {
            Text(this.selectionSummary())
              .fontSize(ThemeFont.caption)
              .fontWeight(FontWeight.Medium)
              .fontColor(ThemeColors.textMuted)
              .fontFeature("'tnum' 1")
              .layoutWeight(1)

            if (this.results.items.length > 1) {
              Text(this.selectionAction())
                .id('catalog-toggle-all-btn')
                .fontSize(ThemeFont.caption)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.accentText)
                .padding({ left: 10, right: isMediumOrLarger(this.widthBp) ? 2 : 0, top: 4, bottom: 4 })
                .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })
                .onClick((): void => {
                  this.onToggleFilteredAll(this.results.items.map((item: CatalogAppItem): string => item.bundleName));
                })
            }
          }
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })
          .padding({ left: this.headerInset(), right: this.headerInset() })
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
      }
      .width('100%')
      .padding({ left: isMediumOrLarger(this.widthBp) ? 16 : 0,
        right: isMediumOrLarger(this.widthBp) ? 16 : 0, top: 8 })
      .alignItems(HorizontalAlign.Center)

      if (!isMediumOrLarger(this.widthBp)) {
        Divider().color(ThemeColors.divider).strokeWidth('1px')
          .margin({ left: ThemeSpacing.pageHorizontal, right: ThemeSpacing.pageHorizontal })
      }
      Column() {
        List({ scroller: this.apps }) {
          ListItemGroup() {
            if (this.results.items.length === 0) {
              ListItem() {
                this.emptyResults()
              }
            } else {
              ForEach(this.results.items, (item: CatalogAppItem, index: number): void => {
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
