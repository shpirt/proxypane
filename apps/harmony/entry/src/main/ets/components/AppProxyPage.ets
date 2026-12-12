import { AppProxyMode, MAX_APP_BUNDLES, UiAppProxyEditor } from '@proxypane/contract';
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

const APP_PROXY_MODES: ModeOption[] = [
  { id: 'profile', title: '跟随配置', desc: '沿用配置文件中的 include_package / exclude_package' },
  { id: 'all', title: '全部应用', desc: '所有应用均通过 VPN 代理' },
  { id: 'except', title: '绕过以下应用', desc: '列表内应用直连，其余应用走 VPN' },
  { id: 'only', title: '仅代理以下应用', desc: '仅列表内应用走 VPN，其余直连' }
];

@Component
export struct AppProxyPage {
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
        const error = this.editor?.addManual(draft) ?? '无法添加应用';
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
            this.buildSectionLabel('代理模式')
            Column() {
              this.buildModeRow(APP_PROXY_MODES[0], false)
              this.buildModeRow(APP_PROXY_MODES[1], true)
              this.buildModeRow(APP_PROXY_MODES[2], true)
              this.buildModeRow(APP_PROXY_MODES[3], true)
            }
            .width('100%')
            .backgroundColor(ThemeColors.bgCard)
            .borderRadius(ThemeRadius.card)

            if (this.needsList() && this.bundles.length === 0) {
              Text(this.isConnected ? '名单为空时代理全部应用。返回时若规则有变更，VPN 将短暂重连。' : '列表为空时暂按全部应用生效。')
                .id('app-proxy-empty-warn')
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textMuted)
                .padding({ left: 2 })
                .width('100%')
            } else if (this.isConnected) {
              Text('名单自动保存，返回时若规则有变更，VPN 将短暂重连。')
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textMuted)
                .padding({ left: 2 })
                .width('100%')
            }

            if (this.needsList()) {
              Column({ space: 12 }) {
              this.buildSectionLabel('添加应用')
              Column() {
                Row({ space: 10 }) {
                  Column({ space: 2 }) {
                    Text('从常见应用选择')
                      .fontSize(ThemeFont.rowLabel)
                      .fontColor(ThemeColors.textPrimary)
                    Text(`内置 ${HARMONY_APP_CATALOG.length} 个常用鸿蒙应用，未安装项自动忽略`)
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
                    Text('手动添加包名')
                      .fontSize(ThemeFont.rowLabel)
                      .fontColor(ThemeColors.textPrimary)
                    Text('输入或批量粘贴 HarmonyOS 应用包名')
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
                  this.showManualBundleSheet = true;
                })
              }
              .width('100%')
              .backgroundColor(ThemeColors.bgCard)
              .borderRadius(ThemeRadius.card)

              Row() {
                Text(`已选应用（${this.bundles.length} / ${MAX_APP_BUNDLES}）`)
                  .fontSize(ThemeFont.caption)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.textMuted)
                  .fontFeature("'tnum' 1")
                  .layoutWeight(1)

                if (this.bundles.length > 0) {
                  Text('清空')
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
                  Text('暂未添加应用，可从上方选择或手动录入包名')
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
                      .accessibilityText(`移除 ${pkg}`)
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
      title: { title: '手动添加包名' },
      height: SheetSize.FIT_CONTENT,
      preferType: isMediumOrLarger(this.widthBp) ? SheetType.CENTER : SheetType.BOTTOM,
      detents: [SheetSize.FIT_CONTENT],
      dragBar: true,
      showClose: true,
      backgroundColor: ThemeColors.bgCanvas
    })
  }
}
