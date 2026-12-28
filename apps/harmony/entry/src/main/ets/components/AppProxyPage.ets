import { SheetRequests, skipSheetSpringBack } from '../control/SheetRequests';
import { LengthMetrics, window } from '@kit.ArkUI';
import { SettingsDraft } from '../control/Language';
import { ProfileSnapshot } from '../control/ProfileCatalog';
import {
  tr, AppPolicy, AppProxyMode, AppProxyCount, ManualBundlePreview, MAX_APP_BUNDLES, MAX_ONLY_OTHER_APPS,
  splitManualBundles, UiAppProxyEditor
} from '@proxypane/contract';
import {
  appGridThreeColumnWidth, isLargeBreakpoint, isMediumOrLarger, pageCardGap, pageSidePadding, ThemeColors, ThemeFont, ThemeMotion, ThemeRadius, ThemeSpacing
} from '../theme/ThemeTokens';
import { UtilityHeader } from './UtilityHeader';
import { SheetHeader } from './SheetHeader';
import { FeedbackLine } from './FeedbackLine';
import { findCatalogAppName, HARMONY_APP_CATALOG } from './HarmonyAppCatalog';

@ObservedV2
class ManualBundleRow {
  readonly id: number;
  readonly controller: TextAreaController = new TextAreaController();
  @Trace text: string;
  @Trace checked: boolean = false;

  constructor(id: number, text: string) {
    this.id = id;
    this.text = text;
  }
}

@ComponentV2
export struct AppProxyPage {
  @Env(SystemProperties.WINDOW_AVOID_AREA) avoidArea: window.UIEnvWindowAvoidAreaInfoVP;
  @Env(SystemProperties.WINDOW_SIZE) windowSize: window.SizeInVP;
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

  private serial: number = 0;
  private readonly manualScroll: Scroller = new Scroller();
  private pendingFocus: number = -1;
  @Local private manualFocus: number = -1;
  @Local private manualRows: ManualBundleRow[] = [new ManualBundleRow(0, '')];
  @Local private reasonRow: ManualBundleRow | undefined = undefined;
  @Local private inputError: string = '';

  @Computed
  get preview(): ManualBundlePreview {
    return this.readRows();
  }

  private readRows(): ManualBundlePreview {
    // The editor mutates its draft in place. Track the published mode and list for @Computed.
    const items = this.manualRows.map((row: ManualBundleRow) => row.text);
    return this.editor?.previewManual(items, this.mode, this.bundles) ??
      { additions: [], duplicates: [], rowErrors: [], errorIndex: -1, error: tr('could_not_add_app') };
  }

  private hint(): string {
    const added = this.preview.additions.length;
    const skipped = this.preview.duplicates.length;
    if (!this.preview.error && skipped > 0) {
      return added ? tr('bundle_skip_preview', [String(added), String(skipped)]) : tr('bundle_exists');
    }
    if (!this.preview.error && added > 1) {
      const existing = this.bundleCount === 'selfOnly' ? 0 : this.bundleCount;
      return tr('bundle_add_preview', [String(added), String(existing)]);
    }
    return tr('bundle_separator_hint');
  }

  private inputId(row: ManualBundleRow): string {
    return row.id === 0 ? 'manual-bundle-input' : 'manual-bundle-input-' + row.id;
  }

  private focusRow(index: number): void {
    const target = this.manualRows[index];
    if (!target || !this.showManualBundleSheet) return;
    this.pendingFocus = target.id;
    this.manualScroll.scrollToIndex(index, false, ScrollAlign.CENTER);
    if (this.manualFocus === target.id) this.placeCaret(target);
    else focusControl.requestFocus(this.inputId(target));
  }

  private placeCaret(row: ManualBundleRow): void {
    if (this.pendingFocus !== row.id) return;
    this.pendingFocus = -1;
    // The list can change its viewport as the keyboard and sheet settle.
    this.manualScroll.scrollToIndex(this.manualRows.indexOf(row), false, ScrollAlign.CENTER);
    const dot = row.text.indexOf('..');
    row.controller.caretPosition(dot < 0 ? row.text.length : dot + 2);
  }

  private showRowErrors(first: number): void {
    this.manualRows.forEach((row: ManualBundleRow): void => { row.checked = row.text.length > 0; });
    this.focusRow(first);
  }

  private editRow(row: ManualBundleRow, value: string): boolean {
    const index = this.manualRows.indexOf(row);
    if (index < 0 || !this.showManualBundleSheet) return false;
    // ArkUI echoes the first token back through onWillChange after a split.
    // That write must not cancel focus on a new row still awaiting layout.
    if (value === row.text) return true;
    this.reasonRow = undefined;
    this.inputError = '';
    this.pendingFocus = -1;
    if (!/[\s,;]/.test(value)) return true;
    // Enter advances even when the caret is still in the middle after correcting a typo.
    const enter = row.text.length > 0 && value.replace('\n', '') === row.text;
    const parts = enter ? [row.text] : splitManualBundles(value);
    const next = enter || (parts.length === 1 && /[\s,;]$/.test(value));
    // Bound the number of native editors. Never apply a prefix of an oversized paste.
    if (this.manualRows.length - 1 + parts.length > MAX_APP_BUNDLES) {
      this.inputError = tr('bundle_batch_full', [String(MAX_APP_BUNDLES)]);
      return false;
    }
    row.text = parts[0] ?? '';
    if (!row.text) row.checked = false;
    if (parts.length > 1) {
      const extra = parts.slice(1).map((part: string): ManualBundleRow => new ManualBundleRow(++this.serial, part));
      this.manualRows.splice(index + 1, 0, ...extra);
    }
    // The computed preview is refreshed on the next render, after this input callback.
    const wrong = this.readRows().errorIndex;
    if (wrong >= 0) {
      this.showRowErrors(wrong);
    } else if (next) {
      if (index === this.manualRows.length - 1 && this.manualRows.length < MAX_APP_BUNDLES) {
        this.manualRows.push(new ManualBundleRow(++this.serial, ''));
      }
      this.focusRow(index + 1);
    }
    return false;
  }

  private removeRow(row: ManualBundleRow): void {
    const index = this.manualRows.indexOf(row);
    if (index < 0 || !this.showManualBundleSheet) return;
    this.reasonRow = undefined;
    this.inputError = '';
    this.pendingFocus = -1;
    if (this.manualRows.length === 1) {
      row.text = '';
      row.checked = false;
    } else {
      this.manualRows.splice(index, 1);
      if (this.manualFocus === row.id) this.focusRow(Math.min(index, this.manualRows.length - 1));
    }
  }

  private submitManual(): void {
    if (!this.showManualBundleSheet || this.busy || !this.needsList() || this.inputError) return;
    this.reasonRow = undefined;
    if (this.preview.error) {
      this.showRowErrors(this.preview.errorIndex);
      return;
    }
    const raw = this.manualRows.map((row: ManualBundleRow) => row.text).join('\n');
    this.inputError = this.editor?.addManual(raw) ?? tr('could_not_add_app');
    if (!this.inputError) this.showManualBundleSheet = false;
  }

  @Builder
  private manualHeader() {
    Row() {
      SheetHeader({
        title: tr('add_bundle_title'),
        cancelId: 'manual-bundle-cancel-btn',
        submitId: 'manual-bundle-submit-btn',
        submitLabel: tr('add_to_list'),
        showSubmitLabel: true,
        busy: this.busy,
        submitEnabled: !this.inputError && (this.preview.errorIndex >= 0 || this.preview.additions.length > 0),
        onCancel: (): void => { this.showManualBundleSheet = false; },
        onSubmit: (): void => { this.submitManual(); }
      })
    }
    .width('100%')
  }

  private keyboardInset(): number {
    return isMediumOrLarger(this.widthBp) ? 0 : this.avoidArea?.keyboard.bottomRect.height ?? 0;
  }

  private targetHeight(): number {
    const keyboard = this.avoidArea?.keyboard.bottomRect.height ?? 0;
    const centered = isMediumOrLarger(this.widthBp);
    const visible = Math.min(this.manualRows.length, keyboard === 0 ? 9 : centered ? 4 : 5);
    // The header and lower inset use vp, the two-line FeedbackLine uses 40fp.
    const height = 82 + 40 * Math.max(1, this.fontScale) + visible * 50;
    if (!centered) return height + keyboard;
    // A centered sheet grows equally above and below its center. Move its top up
    // by the covered height, then let ArkUI resize the body at the keyboard edge.
    const overlap = Math.max(0, (this.windowSize.height + height) / 2 - (this.windowSize.height - keyboard));
    return height + 2 * overlap;
  }

  private manualSheetHeight(): SheetSize | number {
    const height = this.targetHeight();
    // Explicit center heights are clamped to 320 vp. FIT_CONTENT can go lower on API 23+.
    return isMediumOrLarger(this.widthBp) && height < 320 ? SheetSize.FIT_CONTENT : height;
  }

  private manualBodyHeight(): Length {
    // FIT_CONTENT needs an independent size below the native 64 vp title slot.
    if (this.manualSheetHeight() === SheetSize.FIT_CONTENT) return this.targetHeight() - 64;
    return 'calc(100% - ' + this.keyboardInset() + 'vp)';
  }

  @Builder
  private manualRow(row: RepeatItem<ManualBundleRow>) {
    Row({ space: 4 }) {
      TextArea({
        placeholder: tr(row.index === 0 ? 'bundle_examples' : 'bundle_continue'),
        text: row.item.text,
        controller: row.item.controller
      })
        .id(this.inputId(row.item))
        .defaultFocus(row.item.id === 0)
        .layoutWeight(1)
        .constraintSize({ minHeight: ThemeSpacing.touchMinHeight })
        .fontSize(ThemeFont.rowLabel)
        .lineHeight(22)
        .padding({ top: 11, bottom: 11, left: 0, right: 0 })
        .borderRadius(0)
        .backgroundColor(Color.Transparent)
        .fontColor(ThemeColors.textPrimary)
        .placeholderColor(ThemeColors.textMuted)
        .accessibilityText(tr('bundle_input_at', [String(row.index + 1)]))
        .enableAutoFill(false)
        .enablePreviewText(false)
        .onPaste((): void => { row.item.checked = true; })
        .onWillDelete((change: DeleteValue): boolean => {
          if (change.direction !== TextDeleteDirection.BACKWARD || row.item.text || row.index === 0) return true;
          const previous = row.index - 1;
          this.removeRow(row.item);
          this.focusRow(previous);
          return false;
        })
        .onWillChange((change: EditableTextChangeValue): boolean => this.editRow(row.item, change.content))
        .onChange((value: string): void => {
          row.item.text = value;
          if (!value) row.item.checked = false;
        })
        .onAreaChange((): void => {
          // A newly inserted row can only take focus once it has been laid out.
          if (this.showManualBundleSheet && this.pendingFocus === row.item.id) {
            focusControl.requestFocus(this.inputId(row.item));
          }
        })
        .onFocus((): void => {
          this.manualFocus = row.item.id;
          this.placeCaret(row.item);
        })
        .onBlur((): void => {
          if (this.manualFocus === row.item.id) this.manualFocus = -1;
        })
      if (row.item.checked && this.preview.rowErrors[row.index]) {
        Button({ type: ButtonType.Circle, stateEffect: false }) {
          SymbolGlyph($r('sys.symbol.exclamationmark_circle')).fontSize(19).fontColor([ThemeColors.statusError])
        }
        .id('manual-bundle-warning-' + row.index)
        .width(ThemeSpacing.touchMinHeight)
        .height(ThemeSpacing.touchMinHeight)
        .backgroundColor(Color.Transparent)
        .focusOnTouch(false)
        .accessibilityText(tr('bundle_warning_at', [String(row.index + 1)]))
        .accessibilityDescription(this.preview.rowErrors[row.index])
        .onClick((): void => { this.reasonRow = this.reasonRow === row.item ? undefined : row.item; })
        .bindPopup(this.reasonRow === row.item, {
          message: this.preview.rowErrors[row.index],
          placement: Placement.Top,
          popupColor: ThemeColors.bgCard,
          messageOptions: { textColor: ThemeColors.textPrimary, font: { size: ThemeFont.rowValue } },
          onStateChange: (state: PopupStateChangeParam): void => {
            if (!state.isVisible && this.reasonRow === row.item) this.reasonRow = undefined;
          }
        })
      } else if (this.preview.duplicates.includes(row.index) && this.manualFocus !== row.item.id) {
        Text(tr(this.bundles.includes(row.item.text) ? 'bundle_listed' : 'bundle_repeated'))
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
      }
      if (this.manualRows.length > 1 || row.item.text) {
        Button({ type: ButtonType.Circle, stateEffect: false }) {
          SymbolGlyph($r('sys.symbol.xmark')).fontSize(15).fontColor([ThemeColors.textMuted])
        }
        .id('manual-bundle-remove-' + row.index)
        .width(ThemeSpacing.touchMinHeight)
        .height(ThemeSpacing.touchMinHeight)
        .backgroundColor(Color.Transparent)
        .accessibilityText(tr('bundle_remove_at', [String(row.index + 1)]))
        .onClick((): void => { this.removeRow(row.item); })
      }
    }
    .padding({ left: 16, right: 4 })
    .width('100%')
    .constraintSize({ minHeight: 50 })
  }

  @Builder
  private buildManualBundleSheet() {
    Column() {
      FeedbackLine({
        errorId: 'manual-bundle-error',
        message: this.inputError || (this.preview.errorIndex < 0 ? this.preview.error : ''),
        hint: this.hint()
      })
      // Constrain the viewport without stretching the list beyond its last row.
      Column() {
        List({ scroller: this.manualScroll }) {
          Repeat<ManualBundleRow>(this.manualRows).each((row: RepeatItem<ManualBundleRow>) => {
            ListItem() { this.manualRow(row) }
          }).key((item: ManualBundleRow): string => String(item.id))
        }
        .id('manual-bundle-rows')
        .width('100%')
        .height(LayoutPolicy.wrapContent)
        .divider({ strokeWidth: '1px', color: ThemeColors.divider, startMargin: 16, endMargin: 16 })
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
        .clip(true)
        .nestedScroll({ scrollForward: NestedScrollMode.SELF_ONLY, scrollBackward: NestedScrollMode.SELF_ONLY })
      }
      .width('100%')
      .layoutWeight(1)
    }
    .width('100%')
    .padding({ left: 16, right: 16, bottom: 16 })
    .height(this.manualBodyHeight())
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
    if (this.catalog.profileUnavailable) return tr('profile_unavailable');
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
      onWillSpringBackWhenDismiss: skipSheetSpringBack,
      onWillDismiss: (action: DismissSheetAction): void => {
        this.showManualBundleSheet = false;
        action.dismiss();
      },
      onDisappear: (): void => {
        if (this.showManualBundleSheet || !this.draft.active) return;
        this.serial = 0;
        this.reasonRow = undefined;
        this.manualRows = [new ManualBundleRow(0, '')];
        this.manualFocus = -1;
        this.pendingFocus = -1;
        this.inputError = '';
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
        SheetKeyboardAvoidMode.NONE,
      backgroundColor: ThemeColors.bgCanvas
    })
  }
}
