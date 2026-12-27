import { SheetRequests } from '../control/SheetRequests';
import { LengthMetrics } from '@kit.ArkUI';
import { SettingsDraft } from '../control/Language';
import { ProfileSnapshot } from '../control/ProfileCatalog';
import {
  tr, AppPolicy, AppProxyMode, AppProxyCount, MAX_APP_BUNDLES, MAX_ONLY_OTHER_APPS, UiAppProxyEditor
} from '@proxypane/contract';
import {
  appGridThreeColumnWidth, isLargeBreakpoint, isMediumOrLarger, pageCardGap, pageSidePadding, ThemeColors, ThemeFont, ThemeMotion, ThemeRadius, ThemeSpacing
} from '../theme/ThemeTokens';
import { UtilityHeader } from './UtilityHeader';
import { SheetHeader } from './SheetHeader';
import { FeedbackLine } from './FeedbackLine';
import { findCatalogAppName, HARMONY_APP_CATALOG } from './HarmonyAppCatalog';

@ComponentV2
export struct AppProxyPage {
  @Event onEditingChange: (draft: SettingsDraft, editing: boolean) => void = (): void => {};
  @Event isCurrent: () => boolean = (): boolean => true;
  private readonly requests: SheetRequests<boolean> = new SheetRequests<boolean>();
  private readonly draft: SettingsDraft = new SettingsDraft();

  aboutToDisappear(): void {
    this.requests.take();
    this.draft.close();
  }

  @Param bottomInset: number = 0;
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Param fontScale: number = 1;
  @Param mode: AppProxyMode = 'profile';
  @Param bundles: string[] = [];
  @Require @Param bundleCount: AppProxyCount;
  @Require @Param catalog: ProfileSnapshot;
  @Param profileApps: AppPolicy | undefined = undefined;
  @Param isConnected: boolean = false;
  @Param busy: boolean = false;

  @Local private showManualBundleSheet: boolean = false;
  @Param editor: UiAppProxyEditor | undefined = undefined;
  @Event onBack: () => void = (): void => {};
  @Event onOpenCatalog: () => void = (): void => {};

  @Local private manualText: string = '';
  @Local private manualError: string = '';
  @Local private manualFocused: boolean = false;

  private hasManualInput(): boolean {
    return /[^\s,;]/.test(this.manualText);
  }

  private submitManual(): void {
    if (!this.showManualBundleSheet || this.busy || !this.needsList() || !this.hasManualInput()) return;
    this.manualError = this.editor?.addManual(this.manualText) ?? tr('could_not_add_app');
    if (!this.manualError) this.showManualBundleSheet = false;
  }

  @Builder
  private manualHeader() {
    Row() {
      SheetHeader({
        title: tr('enter_bundle_names'),
        cancelId: 'manual-bundle-cancel-btn',
        submitId: 'manual-bundle-submit-btn',
        submitLabel: tr('add_to_list'),
        busy: this.busy,
        submitEnabled: this.hasManualInput(),
        onCancel: (): void => { this.showManualBundleSheet = false; },
        onSubmit: (): void => { this.submitManual(); }
      })
    }
    .width('100%')
  }

  private manualSheetHeight(): SheetSize | number {
    // RESIZE_ONLY needs a bounded sheet so the editor can shrink with the available content area.
    return isMediumOrLarger(this.widthBp) ? 320 : SheetSize.FIT_CONTENT;
  }

  @Builder
  private buildManualBundleSheet() {
    Column({ space: 8 }) {
      FeedbackLine({ errorId: 'manual-bundle-error', message: this.manualError, hint: tr('bundle_separator_hint') })
      TextArea({
        placeholder: tr('bundle_examples'),
        text: this.manualText
      })
        .id('manual-bundle-input')
        .width('100%')
        .height(isMediumOrLarger(this.widthBp) ? undefined : 104)
        .layoutWeight(isMediumOrLarger(this.widthBp) ? 1 : 0)
        .fontSize(ThemeFont.rowValue)
        .lineHeight(23)
        .accessibilityText(tr('enter_bundle_names'))
        .fontColor(ThemeColors.textPrimary)
        .placeholderColor(ThemeColors.textMuted)
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.control)
        .border({
          width: 1.5, color: this.manualError ? ThemeColors.statusError :
            (this.manualFocused ? ThemeColors.accentText : Color.Transparent)
        })
        .padding({ left: 14, right: 14, top: 12, bottom: 12 })
        .onFocus((): void => { this.manualFocused = true; })
        .onBlur((): void => { this.manualFocused = false; })
        .onChange((value: string): void => {
          this.manualText = value;
          this.manualError = '';
        })
    }
    .width('100%')
    .padding({ left: 16, right: 16, bottom: 20 })
    .height(isMediumOrLarger(this.widthBp) ? '100%' : undefined)
  }

  private confirmClear(): void {
    const mode = this.mode;
    this.getUIContext().showAlertDialog({
      title: tr('clear_app_list_title'),
      message: this.isConnected ? tr('empty_list_reconnect') : tr('empty_list_all'),
      primaryButton: { value: tr('cancel'), action: (): void => {} },
      secondaryButton: {
        value: tr('clear'),
        fontColor: ThemeColors.statusError,
        action: (): void => {
          if (!this.busy && this.mode === mode && this.needsList()) this.editor?.clear();
        }
      }
    });
  }

  private needsList(): boolean {
    return this.mode === 'except' || this.mode === 'only';
  }

  private labelGap(): number {
    return isMediumOrLarger(this.widthBp) ? 4 : 2;
  }

  @Builder
  private buildModeRow(mode: AppProxyMode, title: string, description: string, showDivider: boolean) {
    if (showDivider && !isMediumOrLarger(this.widthBp)) {
      Divider()
        .strokeWidth('1px')
        .color(ThemeColors.divider)
        .margin({ left: 16 })
    }
    Row({ space: 12 }) {
      Column({ space: this.labelGap() }) {
        Text(title)
          .fontSize(ThemeFont.rowLabel)
          .fontWeight(this.mode === mode ? FontWeight.Medium : FontWeight.Regular)
          .fontColor(this.mode === mode ? ThemeColors.accentText : ThemeColors.textPrimary)
        Text(description)
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      Row() {
        if (this.mode === mode) {
          SymbolGlyph($r('sys.symbol.checkmark'))
            .fontSize(isMediumOrLarger(this.widthBp) ? 20 : 18)
            .fontColor([ThemeColors.accentText])
            .transition(ThemeMotion.scaleFade())
        }
      }
      .width(22)
      .height(22)
      .justifyContent(FlexAlign.End)
      .alignItems(VerticalAlign.Center)
    }
    .id(`app-proxy-mode-${mode}`)
    .accessibilityGroup(true)
    .accessibilitySelected(this.mode === mode)
    .focusable(true)
    .width(this.itemWidth())
    .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) ? 72 : ThemeSpacing.rowMinHeight })
    .padding({ left: 16, right: 16, top: 11, bottom: 11 })
    .borderRadius(isMediumOrLarger(this.widthBp) ? ThemeRadius.tile : 0)
    .border({
      width: isMediumOrLarger(this.widthBp) ? 1 : 0,
      color: this.mode === mode ? ThemeColors.tileSelectedRing : Color.Transparent
    })
    .backgroundColor(isMediumOrLarger(this.widthBp) && this.mode === mode ?
      ThemeColors.tileSelectedBg : ThemeColors.bgCard)
    .alignItems(VerticalAlign.Center)
    .hoverEffect(HoverEffect.Highlight)
    .enabled(!this.busy)
    .onClick((): void => {
      this.getUIContext().animateTo({ curve: ThemeMotion.springStandard() }, (): void => {
        this.editor?.selectMode(mode);
      });
    })
  }

  @Builder
  private modeOptions() {
    this.buildModeRow('profile', tr('use_profile'), tr('inherit_app_rules'), false)
    this.buildModeRow('all', tr('all_apps'), tr('proxy_all_hint'), true)
    this.buildModeRow('except', tr('bypass_these_apps'), tr('bypass_hint'), true)
    this.buildModeRow('only', tr('proxy_only_these_apps'), tr('proxy_only_hint'), true)
  }

  private itemWidth(): Length {
    return isMediumOrLarger(this.widthBp) ? `calc(50% - ${pageCardGap(this.widthBp) / 2}vp)` : '100%';
  }

  private gridLayout(): FlexOptions {
    return {
      wrap: FlexWrap.Wrap,
      alignItems: ItemAlign.Stretch,
      space: {
        main: LengthMetrics.vp(pageCardGap(this.widthBp)),
        cross: LengthMetrics.vp(ThemeSpacing.cardGap)
      }
    };
  }

  @Builder
  private modes() {
    if (isMediumOrLarger(this.widthBp)) {
      Flex(this.gridLayout()) {
        this.modeOptions()
      }
      .id('app-proxy-mode-panel')
      .width('100%')
    } else {
      Column() {
        this.modeOptions()
      }
      .id('app-proxy-mode-panel')
      .width('100%')
      .borderRadius(ThemeRadius.card)
      .clip(true)
    }
  }

  private visibleBundles(): string[] {
    if (this.mode === 'profile') return this.profileApps?.bundles ?? [];
    return this.needsList() ? this.bundles : [];
  }

  private listHeading(): string {
    if (this.mode === 'only') {
      if (this.bundleCount === 'selfOnly') return tr('only_this_app');
      return tr('selected_apps', [String(this.bundleCount), String(MAX_ONLY_OTHER_APPS)]);
    }
    if (this.mode === 'except') {
      return tr('selected_apps', [String(this.bundles.length), String(MAX_APP_BUNDLES)]);
    }
    if (this.mode === 'all') return tr('app_scope');
    if (!this.profileApps || this.profileApps.mode === 'all') return tr('app_scope_profile');
    return tr(this.profileApps.mode === 'only' ? 'app_scope_only' : 'app_scope_except',
      [String(this.profileApps.bundles.length)]);
  }

  private emptyHint(): string {
    if (this.mode === 'all') return tr('app_scope_override');
    if (this.mode !== 'profile') return tr('empty_list_all');
    if (this.profileApps) return tr('app_scope_no_list');
    if (this.isConnected || this.catalog.hasSelectedProfile) return tr('profile_scope_check');
    if (this.catalog.error || this.catalog.selectedProfileId) return tr('profile_unavailable');
    return tr(this.catalog.profiles.length === 0 ? 'no_profiles_yet' : 'no_profile_selected');
  }

  private openAdd(manual: boolean): void {
    if (this.busy || !this.needsList()) return;
    if (!manual) {
      this.onOpenCatalog();
    } else if (this.requests.openNow(manual, this.draft.active, this.showManualBundleSheet)) {
      this.draft.open(this.onEditingChange);
      this.showManualBundleSheet = true;
    }
  }

  @Builder
  private addRow(manual: boolean) {
    Button({ type: ButtonType.Normal, stateEffect: false }) {
      Row({ space: 10 }) {
        SymbolGlyph(manual ? $r('sys.symbol.square_and_pencil') : $r('sys.symbol.square_grid_2x2'))
          .fontSize(isLargeBreakpoint(this.widthBp) ? 20 : 18)
          .fontColor([ThemeColors.accentText])
          .accessibilityLevel('no')
        Column({ space: this.labelGap() }) {
          Text(manual ? tr('enter_bundle_names') : tr('choose_common_apps'))
            .fontSize(ThemeFont.rowLabel)
            .fontColor(ThemeColors.textPrimary)
          Text(manual ? tr('bundle_names_hint') : tr('catalog_hint', [String(HARMONY_APP_CATALOG.length)]))
            .fontSize(ThemeFont.caption)
            .fontColor(ThemeColors.textMuted)
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start)
        SymbolGlyph($r('sys.symbol.chevron_right'))
          .fontSize(16)
          .fontColor([ThemeColors.textMuted])
      }
      .width('100%')
      .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) ? 64 : ThemeSpacing.rowMinHeight })
      .padding({ left: 16, right: 16, top: 11, bottom: 11 })
    }
    .id(manual ? 'app-proxy-open-manual-row' : 'app-proxy-open-catalog-row')
    .width(this.itemWidth())
    .padding(0)
    .borderRadius(isMediumOrLarger(this.widthBp) ? ThemeRadius.tile : 0)
    .backgroundColor(ThemeColors.bgCard)
    .hoverEffect(HoverEffect.Highlight)
    .enabled(!this.busy)
    .onClick((): void => { this.openAdd(manual); })
  }

  @Builder
  private addActions() {
    if (isMediumOrLarger(this.widthBp)) {
      Flex(this.gridLayout()) {
        this.addRow(false)
        this.addRow(true)
      }
      .width('100%')
      .margin({ top: 16 })
    } else {
      Column() {
        this.addRow(false)
        Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
        this.addRow(true)
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
      .clip(true)
    }
  }

  @Builder
  private selectedApp(pkg: string, index: number, name: string) {
    Row({ space: 10 }) {
      Column({ space: this.labelGap() }) {
        Text(name || tr('unknown_app'))
          .fontSize(ThemeFont.rowLabel)
          .fontColor(ThemeColors.textPrimary)
        Text(pkg)
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
          .wordBreak(WordBreak.BREAK_ALL)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      if (this.needsList()) {
        Button({ type: ButtonType.Circle, stateEffect: false }) {
          SymbolGlyph($r('sys.symbol.xmark'))
            .fontSize(isMediumOrLarger(this.widthBp) ? 17 : 15)
            .fontColor([ThemeColors.textMuted])
        }
        .id(`app-proxy-remove-${index}`)
        .width(ThemeSpacing.touchMinHeight)
        .height(ThemeSpacing.touchMinHeight)
        .backgroundColor(Color.Transparent)
        .hoverEffect(HoverEffect.Highlight)
        .enabled(!this.busy)
        .accessibilityText(tr('remove_app', [pkg]))
        .onClick((): void => { this.editor?.remove(pkg); })
      }
    }
    .width('100%')
    .constraintSize({ minHeight: isMediumOrLarger(this.widthBp) ? 64 : 56 })
    .padding({ left: 16, right: 6, top: 6, bottom: 6 })
    .alignItems(VerticalAlign.Center)
  }

  private appGridLayout(): GridRowOptions {
    const gap = pageCardGap(this.widthBp);
    return {
      columns: { xs: 2, sm: 3 },
      breakpoints: {
        reference: BreakpointsReference.ComponentSize,
        value: [`${appGridThreeColumnWidth(this.widthBp, this.fontScale)}vp`]
      },
      gutter: { x: gap, y: ThemeSpacing.cardGap }
    };
  }

  @Builder
  private selectedApps() {
    Column({ space: isMediumOrLarger(this.widthBp) ? 12 : 0 }) {
      Row({ space: 10 }) {
        Text(this.listHeading())
          .id('app-proxy-list-title')
          .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.rowValue : ThemeFont.caption)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.textMuted)
          .padding({ left: 2 })
          .layoutWeight(1)
        if (this.needsList() && this.bundles.length > 0) {
          Button(tr('clear'), { buttonStyle: ButtonStyleMode.TEXTUAL })
            .id('app-proxy-clear-btn')
            .fontSize(ThemeFont.rowValue)
            .fontColor(ThemeColors.statusError)
            .height(ThemeSpacing.touchMinHeight)
            .constraintSize({ minWidth: ThemeSpacing.touchMinHeight })
            .padding({ left: 10, right: 10 })
            .enabled(!this.busy)
            .onClick((): void => { this.confirmClear(); })
        }
      }
      .width('100%')
      .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })

      if (this.visibleBundles().length === 0) {
        Column({ space: 6 }) {
          if (this.needsList()) {
            Text(tr('no_apps_hint'))
              .fontSize(ThemeFont.rowLabel)
              .fontWeight(FontWeight.Medium)
              .fontColor(ThemeColors.textPrimary)
          }
          Text(this.emptyHint())
            .id(this.needsList() ? 'app-proxy-empty-warn' : 'app-proxy-scope-hint')
            .fontSize(ThemeFont.body)
            .fontColor(ThemeColors.textSecondary)
            .textAlign(TextAlign.Center)
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 24, bottom: 24 })
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
      } else if (isMediumOrLarger(this.widthBp)) {
        GridRow(this.appGridLayout()) {
          ForEach(this.visibleBundles(), (pkg: string, index: number): void => {
            GridCol() {
              this.selectedApp(pkg, index, findCatalogAppName(pkg))
            }
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.tile)
          }, (pkg: string, index: number): string => `${index}:${pkg}`)
        }
        .alignItems(ItemAlign.Stretch)
        .width('100%')
      } else {
        Column() {
          ForEach(this.visibleBundles(), (pkg: string, index: number): void => {
            if (index > 0) {
              Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            }
            this.selectedApp(pkg, index, findCatalogAppName(pkg))
          }, (pkg: string, index: number): string => `${index}:${pkg}`)
        }
        .width('100%')
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
      }
    }
    .width('100%')
    .margin({ top: isMediumOrLarger(this.widthBp) ? 6 : 0 })
  }

  @Builder
  private routingContent() {
    Text(tr('proxy_mode'))
      .fontSize(isMediumOrLarger(this.widthBp) ? ThemeFont.rowValue : ThemeFont.caption)
      .fontWeight(FontWeight.Medium)
      .fontColor(ThemeColors.textMuted)
      .padding({ left: 2, top: 4 })
      .width('100%')
    this.modes()
    if (this.isConnected) {
      Text(tr(this.needsList() ? 'auto_save_reconnect' : 'app_scope_reconnect'))
        .fontSize(ThemeFont.caption)
        .fontColor(ThemeColors.textMuted)
        .padding({ left: 2 })
        .width('100%')
    }
    if (this.needsList()) {
      if (this.mode === 'only') {
        Text(tr('only_includes_self_hint'))
          .id('app-proxy-self-hint')
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
          .padding({ left: 2 })
          .width('100%')
      }
      this.addActions()
    }
    this.selectedApps()
  }

  build() {
    Column() {
      UtilityHeader({ page: 'app_routing', widthBp: this.widthBp, onBack: this.onBack }) {}
      Scroll() {
        Column({ space: 10 }) {
          this.routingContent()
        }
        .width('100%')
        .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp), bottom: 12 })
      }
      .id('app-proxy-scroll')
      .align(Alignment.Top)
      .contentEndOffset(this.bottomInset)
      .layoutWeight(1)
      .width('100%')
      .clip(true)
    }
    .width('100%')
    .height(LayoutPolicy.matchParent)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], this.bottomInset > 0 ? [LayoutSafeAreaEdge.BOTTOM] : [])
    .backgroundColor(ThemeColors.bgCanvas)
    .bindSheet(this.showManualBundleSheet, this.buildManualBundleSheet(), {
      onWillDismiss: (action: DismissSheetAction): void => {
        this.showManualBundleSheet = false;
        action.dismiss();
      },
      onDisappear: (): void => {
        if (this.showManualBundleSheet || !this.draft.active) return;
        this.manualText = '';
        this.manualFocused = false;
        this.manualError = '';
        if (this.requests.take() && this.isCurrent() && !this.busy && this.needsList()) {
          this.showManualBundleSheet = true;
          return;
        }
        this.draft.close();
        if (this.isCurrent()) focusControl.requestFocus('app-proxy-open-manual-row');
      },
      title: (): void => { this.manualHeader(); },
      height: this.manualSheetHeight(),
      preferType: isMediumOrLarger(this.widthBp) ? SheetType.CENTER : SheetType.BOTTOM,
      detents: [this.manualSheetHeight()],
      dragBar: true,
      showClose: false,
      keyboardAvoidMode: isMediumOrLarger(this.widthBp) ? SheetKeyboardAvoidMode.RESIZE_ONLY :
        SheetKeyboardAvoidMode.TRANSLATE_AND_RESIZE,
      backgroundColor: ThemeColors.bgCanvas
    })
  }
}
