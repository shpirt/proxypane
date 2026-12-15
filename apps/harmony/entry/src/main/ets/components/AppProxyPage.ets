import { SettingsDraft } from '../control/Language';
import { tr, AppProxyMode, MAX_APP_BUNDLES, UiAppProxyEditor } from '@proxypane/contract';
import {
  isMediumOrLarger, standardContentMaxWidth, ThemeColors, ThemeFont, ThemeMotion, ThemeRadius, ThemeSpacing
} from '../theme/ThemeTokens';
import { ManualBundleSheet } from './ManualBundleSheet';
import { findCatalogAppName, HARMONY_APP_CATALOG } from './HarmonyAppCatalog';

interface ModeOption {
  id: AppProxyMode;
  title: string;
  desc: string;
}

function appProxyModes(): ModeOption[] {
  return [
    { id: 'profile', title: tr('use_profile'), desc: tr('inherit_app_rules') },
    { id: 'all', title: tr('all_apps'), desc: tr('proxy_all_hint') },
    { id: 'except', title: tr('bypass_these_apps'), desc: tr('bypass_hint') },
    { id: 'only', title: tr('proxy_only_these_apps'), desc: tr('proxy_only_hint') }
  ];
}

@Component
export struct AppProxyPage {
  onEditingChange: (draft: SettingsDraft, editing: boolean) => void = (): void => {};
  private readonly draft: SettingsDraft = new SettingsDraft();

  aboutToDisappear(): void {
    this.draft.close();
  }

  @Prop bottomInset: number = 0;
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop mode: AppProxyMode = 'profile';
  @Prop bundles: string[] = [];
  @Prop isConnected: boolean = false;
  @Prop busy: boolean = false;

  @State private showManualBundleSheet: boolean = false;
  editor: UiAppProxyEditor | undefined = undefined;
  onOpenCatalog: () => void = (): void => {};

  @Builder
  private buildManualBundleSheet() {
    ManualBundleSheet({
      onSubmit: (draft: string): string => {
        const error = this.editor?.addManual(draft) ?? tr('could_not_add_app');
        if (error.length === 0) this.showManualBundleSheet = false;
        return error;
      }
    })
  }

  private needsList(): boolean {
    return this.mode === 'except' || this.mode === 'only';
  }

  @Builder
  private buildSectionLabel(title: string) {
    Text(title)
      .fontSize(ThemeFont.caption)
      .fontWeight(FontWeight.Medium)
      .fontColor(ThemeColors.textMuted)
      .padding({ left: 2, top: 4 })
      .width('100%')
  }

  @Builder
  private buildModeRow(opt: ModeOption, showDivider: boolean) {
    if (showDivider) {
      Divider()
        .strokeWidth('1px')
        .color(ThemeColors.divider)
        .margin({ left: 16 })
    }
    Row({ space: 12 }) {
      Column({ space: 2 }) {
        Text(opt.title)
          .fontSize(ThemeFont.rowLabel)
          .fontWeight(this.mode === opt.id ? FontWeight.Medium : FontWeight.Regular)
          .fontColor(ThemeColors.textPrimary)
        Text(opt.desc)
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
      }
      .layoutWeight(1)
      .alignItems(HorizontalAlign.Start)

      Row() {
        if (this.mode === opt.id) {
          SymbolGlyph($r('sys.symbol.checkmark'))
            .fontSize(18)
            .fontColor([ThemeColors.accentText])
            .transition(ThemeMotion.scaleFade())
        }
      }
      .width(22)
      .height(22)
      .justifyContent(FlexAlign.End)
      .alignItems(VerticalAlign.Center)
    }
    .id(`app-proxy-mode-${opt.id}`)
    .width('100%')
    .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
    .padding({ left: 16, right: 16, top: 11, bottom: 11 })
    .alignItems(VerticalAlign.Center)
    .hoverEffect(HoverEffect.Highlight)
    .enabled(!this.busy)
    .onClick((): void => {
      this.getUIContext().animateTo({ curve: ThemeMotion.springStandard() }, (): void => {
        this.editor?.selectMode(opt.id);
      });
    })
  }

  build() {
    Column() {
      Scroll() {
        Column() {
          Column({ space: 12 }) {
            this.buildSectionLabel(tr('proxy_mode'))
            Column() {
              this.buildModeRow(appProxyModes()[0], false)
              this.buildModeRow(appProxyModes()[1], true)
              this.buildModeRow(appProxyModes()[2], true)
              this.buildModeRow(appProxyModes()[3], true)
            }
            .width('100%')
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.card)

            if (this.needsList() && this.bundles.length === 0) {
              Text(this.isConnected ? tr('empty_list_reconnect') : tr('empty_list_all'))
                .id('app-proxy-empty-warn')
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textMuted)
                .padding({ left: 2 })
                .width('100%')
            } else if (this.isConnected) {
              Text(tr('auto_save_reconnect'))
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textMuted)
                .padding({ left: 2 })
                .width('100%')
            }

            if (this.needsList()) {
              Column({ space: 12 }) {
              this.buildSectionLabel(tr('add_apps'))
              Column() {
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(tr('choose_common_apps'))
                      .fontSize(ThemeFont.rowLabel)
                      .fontColor(ThemeColors.textPrimary)
                    Text(tr('catalog_hint', [String(HARMONY_APP_CATALOG.length)]))
                      .fontSize(ThemeFont.caption)
                      .fontColor(ThemeColors.textMuted)
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start)

                  SymbolGlyph($r('sys.symbol.chevron_right'))
                    .fontSize(16)
                    .fontColor([ThemeColors.textMuted])
                }
                .id('app-proxy-open-catalog-row')
                .width('100%')
                .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
                .padding({ left: 16, right: 16, top: 11, bottom: 11 })
                .alignItems(VerticalAlign.Center)
                .hoverEffect(HoverEffect.Highlight)
                .enabled(!this.busy)
                .onClick((): void => {
                  this.onOpenCatalog();
                })

                Divider()
                  .strokeWidth('1px')
                  .color(ThemeColors.divider)
                  .margin({ left: 16 })

                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text(tr('enter_bundle_names'))
                      .fontSize(ThemeFont.rowLabel)
                      .fontColor(ThemeColors.textPrimary)
                    Text(tr('bundle_names_hint'))
                      .fontSize(ThemeFont.caption)
                      .fontColor(ThemeColors.textMuted)
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start)

                  SymbolGlyph($r('sys.symbol.chevron_right'))
                    .fontSize(16)
                    .fontColor([ThemeColors.textMuted])
                }
                .id('app-proxy-open-manual-row')
                .width('100%')
                .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
                .padding({ left: 16, right: 16, top: 11, bottom: 11 })
                .alignItems(VerticalAlign.Center)
                .hoverEffect(HoverEffect.Highlight)
                .enabled(!this.busy)
                .onClick((): void => {
                  if (this.draft.active) return;
                  this.draft.open(this.onEditingChange);
                  this.showManualBundleSheet = true;
                })
              }
              .width('100%')
              .backgroundColor(ThemeColors.bgCard)
              .borderRadius(ThemeRadius.card)

              Row() {
                Text(tr('selected_apps', [String(this.bundles.length), String(MAX_APP_BUNDLES)]))
                  .fontSize(ThemeFont.caption)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.textMuted)
                  .fontFeature("'tnum' 1")
                  .layoutWeight(1)

                if (this.bundles.length > 0) {
                  Text(tr('clear'))
                    .id('app-proxy-clear-btn')
                    .fontSize(ThemeFont.caption)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(ThemeColors.statusError)
                    .padding({ left: 8, right: 2, top: 4, bottom: 4 })
                    .onClick((): void => {
                      if (!this.busy) {
                        this.editor?.clear();
                      }
                    })
                }
              }
              .width('100%')
              .padding({ left: 2, top: 4 })

              Column() {
                if (this.bundles.length === 0) {
                  Text(tr('no_apps_hint'))
                    .fontSize(ThemeFont.body)
                    .fontColor(ThemeColors.textMuted)
                    .width('100%')
                    .padding({ left: 16, right: 16, top: 16, bottom: 16 })
                } else {
                  ForEach(this.bundles, (pkg: string, index: number): void => {
                    if (index > 0) {
                      Divider()
                        .strokeWidth('1px')
                        .color(ThemeColors.divider)
                        .margin({ left: 16 })
                    }
                    Row({ space: 10 }) {
                      Column({ space: 2 }) {
                        Text(findCatalogAppName(pkg).length > 0 ? findCatalogAppName(pkg) : pkg)
                          .fontSize(ThemeFont.rowLabel)
                          .fontColor(ThemeColors.textPrimary)
                          .maxLines(1)
                          .textOverflow({ overflow: TextOverflow.Ellipsis })
                        if (findCatalogAppName(pkg).length > 0) {
                          Text(pkg)
                            .fontSize(ThemeFont.caption)
                            .fontColor(ThemeColors.textMuted)
                            .maxLines(1)
                            .textOverflow({ overflow: TextOverflow.Ellipsis })
                        }
                      }
                      .layoutWeight(1)
                      .alignItems(HorizontalAlign.Start)

                      Row() {
                        SymbolGlyph($r('sys.symbol.xmark'))
                          .fontSize(15)
                          .fontColor([ThemeColors.textMuted])
                      }
                      .id(`app-proxy-remove-${index}`)
                      .width(36)
                      .height(36)
                      .borderRadius(ThemeRadius.pill)
                      .justifyContent(FlexAlign.Center)
                      .accessibilityText(tr('remove_app', [String(pkg)]))
                      .onClick((): void => {
                        if (!this.busy) {
                          this.editor?.remove(pkg);
                        }
                      })
                    }
                    .width('100%')
                    .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
                    .padding({ left: 16, right: 10, top: 10, bottom: 10 })
                    .alignItems(VerticalAlign.Center)
                  }, (pkg: string): string => pkg)
                }
              }
              .width('100%')
              .backgroundColor(ThemeColors.bgCard)
              .borderRadius(ThemeRadius.card)
              }
              .width('100%')
              .clip(true)
              .transition(ThemeMotion.slideFade(10))
            }
          }
          .width('100%')
        }
        .width('100%')
        .padding({ top: 8, bottom: 8 })
      }
      .align(Alignment.Top)
      .contentEndOffset(this.bottomInset)
      .layoutWeight(1)
      .width('100%')
      .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
      .borderRadius(ThemeRadius.card)
      .clip(true)
    }
    .width('100%')
    .height(LayoutPolicy.matchParent)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], this.bottomInset > 0 ? [LayoutSafeAreaEdge.BOTTOM] : [])
    .padding({ left: 16, right: 16, bottom: isMediumOrLarger(this.widthBp) ? 16 : 0 })
    .backgroundColor(ThemeColors.bgCanvas)
    .bindSheet($$this.showManualBundleSheet, this.buildManualBundleSheet(), {
      onDisappear: (): void => { this.draft.close(); },
      title: { title: tr('enter_bundle_names') },
      height: SheetSize.FIT_CONTENT,
      preferType: isMediumOrLarger(this.widthBp) ? SheetType.CENTER : SheetType.BOTTOM,
      detents: [SheetSize.FIT_CONTENT],
      dragBar: true,
      showClose: true,
      backgroundColor: ThemeColors.bgCanvas
    })
  }
}
