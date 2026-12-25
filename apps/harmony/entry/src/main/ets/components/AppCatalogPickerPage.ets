import { LengthMetrics } from '@kit.ArkUI';
import { tr, countOtherAppBundles, MAX_APP_BUNDLES } from '@proxypane/contract';
import {
  appGridThreeColumnWidth, isLargeBreakpoint, isMediumOrLarger, pageCardGap, pageSidePadding, panelRadius, ThemeColors, ThemeFont,
  ThemeMotion, ThemeRadius, ThemeSpacing
} from '../theme/ThemeTokens';
import { UtilityHeader } from './UtilityHeader';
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

@ComponentV2
struct CatalogCategoryChip {
  @Param chipHeight: number = CATEGORY_HEIGHT;
  @Param wide: boolean = false;
  @Param label: string = '';
  @Param selected: boolean = false;
  @Param chipId: string = '';
  @Event onPick: () => void = (): void => {};

  build() {
    Button(this.label)
      .id(this.chipId)
      .height(this.chipHeight)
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
      .responseRegion({ x: 0, y: Math.min(0, (this.chipHeight - ThemeSpacing.touchMinHeight) / 2),
        width: '100%', height: Math.max(this.chipHeight, ThemeSpacing.touchMinHeight) })
      .onClick((): void => { this.onPick(); })
  }
}

@ComponentV2
struct CatalogAppRow {
  @Param wide: boolean = false;
  @Param name: string = '';
  @Param bundleName: string = '';
  @Param selected: boolean = false;
  @Param rowId: string = '';
  @Event onToggle: () => void = (): void => {};

  build() {
    Row({ space: 12 }) {
      Column({ space: this.wide ? 4 : 2 }) {
        Text(this.name)
          .fontSize(ThemeFont.rowLabel)
          .fontColor(ThemeColors.textPrimary)
        Text(this.bundleName)
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
          .maxLines(this.wide ? undefined : 1)
          .wordBreak(WordBreak.BREAK_ALL)
          .textOverflow({ overflow: this.wide ? TextOverflow.Clip : TextOverflow.Ellipsis })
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
    .constraintSize({ minHeight: this.wide ? 64 : 56 })
    .backgroundColor(this.wide ? ThemeColors.bgCard : ThemeColors.bgCanvas)
    .borderRadius(this.wide ? ThemeRadius.tile : 0)
    .focusable(true)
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

@ComponentV2
export struct AppCatalogPickerPage {
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Param fontScale: number = 1;
  @Local private listWidth: number = 0;
  @Param bottomInset: number = 0;
  @Param selectedBundles: string[] = [];
  @Param selfBundle: string = '';
  @Param onlyMode: boolean = false;
  @Param maxBundles: number = MAX_APP_BUNDLES;

  @Local private searchQuery: string = '';
  @Local private selectedCategory: string = APP_CATALOG_CATEGORIES[0];
  private readonly categories: Scroller = new Scroller();
  private readonly apps: Scroller = new Scroller();

  @Event onBack: () => void = (): void => {};
  @Event onToggleBundle: (bundleName: string) => void = (): void => {};
  @Event onToggleFilteredAll: (filteredBundles: string[]) => void = (): void => {};

  private listInset(): number {
    return isMediumOrLarger(this.widthBp) ? pageSidePadding(this.widthBp) : 0;
  }

  private columns(): number {
    if (!isMediumOrLarger(this.widthBp)) return 1;
    return this.listWidth >= appGridThreeColumnWidth(this.widthBp, this.fontScale) ? 3 : 2;
  }

  @Computed
  get results(): CatalogResults {
    const found = searchCatalog(this.searchQuery, this.selectedCategory);
    if (!this.selfBundle) return found;
    return {
      items: found.items.filter((item: CatalogAppItem): boolean => item.bundleName !== this.selfBundle),
      otherCategoriesOnly: found.otherCategoriesOnly
    };
  }

  @Computed
  get positions(): Map<string, number> {
    const positions = new Map<string, number>();
    this.results.items.forEach((item: CatalogAppItem, index: number): void => {
      positions.set(item.bundleName, index);
    });
    return positions;
  }

  private updateResults(query: string, category: string): void {
    this.searchQuery = query;
    this.selectedCategory = category;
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
    const count = this.onlyMode && this.selfBundle ?
      countOtherAppBundles(this.selectedBundles, this.selfBundle) : this.selectedBundles.length;
    const remaining = Math.max(0, this.maxBundles - count);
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

  @Builder
  private selectionBar() {
    Row({ space: 8 }) {
      Text(this.selectionSummary())
        .id('catalog-selected-count')
        .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.rowValue : ThemeFont.caption)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.textMuted)
        .textAlign(isLargeBreakpoint(this.widthBp) ? TextAlign.End : TextAlign.Start)
        .fontFeature("'tnum' 1")
        .layoutWeight(1)

      if (this.results.items.length > 1) {
        Button(this.selectionAction(), { buttonStyle: ButtonStyleMode.TEXTUAL })
          .id('catalog-toggle-all-btn')
          .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.rowValue : ThemeFont.caption)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.accentText)
          .height(ThemeSpacing.touchMinHeight)
          .padding({ left: 8, right: 8 })
          .onClick((): void => {
            this.onToggleFilteredAll(this.results.items.map((item: CatalogAppItem): string => item.bundleName));
          })
      }
    }
    .width('100%')
    .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  private controls() {
    Row({ space: pageCardGap(this.widthBp) }) {
      ListSearchField({
        idPrefix: 'catalog',
        placeholder: isMediumOrLarger(this.widthBp) ?
          tr('search_catalog', [String(HARMONY_APP_CATALOG.length)]) : tr('search_app_bundle'),
        query: this.searchQuery,
        onChangeQuery: (value: string): void => { this.updateResults(value, this.selectedCategory); },
        onClear: (): void => { this.updateResults('', this.selectedCategory); }
      })
      .layoutWeight(1)
      if (isLargeBreakpoint(this.widthBp)) {
        Column() {
          this.selectionBar()
        }
        .width(this.listWidth > 0 ?
          (this.listWidth + pageCardGap(this.widthBp)) / this.columns() - pageCardGap(this.widthBp) : '48%')
      }
    }
    .width('100%')
    .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp) })

    List({ space: isMediumOrLarger(this.widthBp) ? 6 : 8, scroller: this.categories }) {
      ForEach(APP_CATALOG_CATEGORIES, (cat: string, index: number): void => {
        ListItem() {
          CatalogCategoryChip({
            chipHeight: CATEGORY_HEIGHT * Math.max(1, this.fontScale),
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
    .contentStartOffset(pageSidePadding(this.widthBp))
    .contentEndOffset(pageSidePadding(this.widthBp))
    .fadingEdge(true, { fadingEdgeLength: LengthMetrics.vp(10) })
    .scrollBar(BarState.Off)
    .width('100%')
    .height(Math.max(ThemeSpacing.touchMinHeight, CATEGORY_HEIGHT * this.fontScale))
    .margin({ top: 6 })

    if (!isLargeBreakpoint(this.widthBp)) {
      Column() {
        this.selectionBar()
      }
      .width('100%')
      .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp) })
    }
  }

  build() {
    Column() {
      UtilityHeader({ page: 'choose_apps_title', widthBp: this.widthBp, onBack: this.onBack }) {}
      this.controls()
      if (!isMediumOrLarger(this.widthBp)) {
        Divider().color(ThemeColors.divider).strokeWidth('1px')
          .margin({ left: ThemeSpacing.pageHorizontal, right: ThemeSpacing.pageHorizontal })
      }
      Column() {
        List({ scroller: this.apps, space: isMediumOrLarger(this.widthBp) ? ThemeSpacing.cardGap : 0 }) {
          if (this.results.items.length === 0) {
            ListItem() {
              this.emptyResults()
            }
          } else {
            ForEach(this.results.items, (item: CatalogAppItem): void => {
              ListItem() {
                CatalogAppRow({
                  wide: isMediumOrLarger(this.widthBp),
                  name: item.name,
                  bundleName: item.bundleName,
                  selected: this.selectedBundles.includes(item.bundleName),
                  rowId: `catalog-app-${this.positions.get(item.bundleName)}`,
                  onToggle: (): void => { this.onToggleBundle(item.bundleName); }
                })
              }
            }, (item: CatalogAppItem): string => item.bundleName)
          }
        }
        .id('catalog-app-list')
        .onSizeChange((_old: SizeOptions, size: SizeOptions): void => {
          const width = Number(size.width);
          if (width > 0 && width !== this.listWidth) this.listWidth = width;
        })
        .lanes(this.results.items.length > 0 ? this.columns() : 1, pageCardGap(this.widthBp))
        .divider(isMediumOrLarger(this.widthBp) ? undefined : {
          strokeWidth: '1px', color: ThemeColors.divider,
          startMargin: ThemeSpacing.cardPadding, endMargin: ThemeSpacing.cardPadding
        })
        .contentEndOffset(this.bottomInset)
        .width('100%').height('100%')
        .scrollBar(isMediumOrLarger(this.widthBp) ? BarState.Auto : BarState.Off)
        .borderRadius(panelRadius(this.widthBp))
        .clip(true)
      }
      .width('100%')
      .padding({
        left: this.listInset(), right: this.listInset(),
        top: isLargeBreakpoint(this.widthBp) ? 10 : 0,
        bottom: isMediumOrLarger(this.widthBp) ? ThemeSpacing.pageHorizontal : 0
      })
      .layoutWeight(1)
    }
    .width('100%')
    .height(LayoutPolicy.matchParent)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], this.bottomInset > 0 ? [LayoutSafeAreaEdge.BOTTOM] : [])
    .backgroundColor(ThemeColors.bgCanvas)
  }
}
