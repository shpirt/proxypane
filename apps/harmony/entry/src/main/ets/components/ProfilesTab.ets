import { ProfileMeta } from '@proxypane/profile-store';
import {
  headerBottomPadding,
  headerTopPadding,
  standardContentMaxWidth,
  tabBottomPadding,
  ThemeColors,
  ThemeFont,
  ThemeRadius,
  ThemeSpacing
} from '../theme/ThemeTokens';
import {
  formatExpireDate,
  formatProfileSummaryLine,
  quotaExceeded,
  quotaPercent,
  quotaUsageText
} from './ProfileFormat';

@Component
export struct ProfilesTab {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop profiles: ProfileMeta[] = [];
  @Prop selectedProfileId: string = '';
  @Prop runningProfileId: string = '';
  @Prop sessionActive: boolean = false;
  @Prop profileBusy: boolean = false;
  @Prop refreshingProfileId: string = '';
  @Prop userErrorText: string = '';
  @Prop statusMessage: string = '';

  onOpenAddProfile: () => void = (): void => {};
  onImportLocal: () => void = (): void => {};
  onRefreshAll: () => void = (): void => {};
  onSelectProfile: (id: string) => void = (): void => {};
  onRefreshProfile: (id: string) => void = (): void => {};
  onMoreProfile: (id: string) => void = (): void => {};

  private hasSubscriptions(): boolean {
    for (let i = 0; i < this.profiles.length; i++) {
      if (this.profiles[i].source === 'subscription') {
        return true;
      }
    }
    return false;
  }

  private statusLabel(item: ProfileMeta): string {
    if (item.status === 'unreadable') {
      return '需重新导入';
    }
    if (item.status === 'url_unreadable') {
      return '需修复链接';
    }
    if (this.sessionActive && item.id === this.runningProfileId) {
      return '使用中';
    }
    if (this.sessionActive && item.id === this.selectedProfileId && item.id !== this.runningProfileId) {
      return '待重连';
    }
    return '';
  }

  private statusColor(item: ProfileMeta): Resource {
    if (item.status === 'unreadable') {
      return ThemeColors.statusError;
    }
    if (item.status === 'url_unreadable') {
      return ThemeColors.statusWarn;
    }
    if (this.sessionActive && item.id === this.runningProfileId) {
      return ThemeColors.statusOk;
    }
    return ThemeColors.statusWarn;
  }

  @Builder
  private buildAddMenu() {
    Menu() {
      MenuItem({ content: '添加订阅链接' })
        .id('add-menu-subscription')
        .onClick((): void => {
          this.onOpenAddProfile();
        })

      MenuItem({ content: '从本地文件导入 (.json)' })
        .id('add-menu-local')
        .onClick((): void => {
          this.onImportLocal();
        })
    }
  }

  build() {
    Column() {
      Row() {
        Row() {
          Text('配置')
            .fontSize(ThemeFont.appTitle)
            .fontWeight(FontWeight.Bold)
            .fontColor(ThemeColors.textPrimary)
            .layoutWeight(1)

          Row({ space: 4 }) {
            if (this.hasSubscriptions()) {
              Row() {
                Row() {
                  SymbolGlyph($r('sys.symbol.arrow_clockwise'))
                    .fontSize(18)
                    .fontColor([this.profileBusy ? ThemeColors.textMuted : ThemeColors.textPrimary])
                }
                .width(36)
                .height(36)
                .borderRadius(ThemeRadius.pill)
                .backgroundColor(ThemeColors.circleBtnBg)
                .justifyContent(FlexAlign.Center)
              }
              .id('profiles-refresh-all-btn')
              .width(ThemeSpacing.touchMinHeight)
              .height(ThemeSpacing.touchMinHeight)
              .justifyContent(FlexAlign.Center)
              .enabled(!this.profileBusy)
              .accessibilityText('全部更新订阅')
              .onClick((): void => {
                this.onRefreshAll();
              })
            }

            Row() {
              Row({ space: 4 }) {
                SymbolGlyph($r('sys.symbol.plus'))
                  .fontSize(15)
                  .fontColor([ThemeColors.onAccent])
                Text('添加')
                  .fontSize(ThemeFont.body)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.onAccent)
              }
              .height(36)
              .padding({ left: 14, right: 14 })
              .borderRadius(ThemeRadius.pill)
              .backgroundColor(ThemeColors.accentFill)
              .alignItems(VerticalAlign.Center)
            }
            .id('profiles-add-btn')
            .height(ThemeSpacing.touchMinHeight)
            .padding({ left: 2, right: 2 })
            .justifyContent(FlexAlign.Center)
            .enabled(!this.profileBusy)
            .accessibilityText('添加配置')
            .bindMenu(this.buildAddMenu())
          }
        }
        .width('100%')
        .constraintSize({ minHeight: 52, maxWidth: standardContentMaxWidth(this.widthBp) })
        .padding({
          left: 2,
          right: 0,
          top: headerTopPadding(this.widthBp),
          bottom: headerBottomPadding(this.widthBp)
        })
      }
      .width('100%')
      .padding({ left: 16, right: 16 })
      .justifyContent(FlexAlign.Center)

      if (this.userErrorText.length > 0) {
        Row() {
          Text(this.userErrorText)
            .id('profiles-error-banner')
            .fontSize(ThemeFont.alert)
            .fontColor(ThemeColors.statusError)
            .backgroundColor(ThemeColors.alertRedBg)
            .padding({ left: 16, right: 16, top: 10, bottom: 10 })
            .borderRadius(ThemeRadius.card)
            .width('100%')
            .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
        }
        .width('100%')
        .padding({ left: 16, right: 16, bottom: 8 })
        .justifyContent(FlexAlign.Center)
      }

      if (this.profiles.length === 0) {
        Column() {
          Column({ space: 10 }) {
            Column() {
              SymbolGlyph($r('sys.symbol.doc_text'))
                .fontSize(24)
                .fontColor([ThemeColors.textMuted])
            }
            .width(48)
            .height(48)
            .borderRadius(ThemeRadius.pill)
            .backgroundColor(ThemeColors.bgSub)
            .justifyContent(FlexAlign.Center)
            .alignItems(HorizontalAlign.Center)
            .margin({ bottom: 4 })

            Text('暂无配置')
              .fontSize(17)
              .fontWeight(FontWeight.Bold)
              .fontColor(ThemeColors.textPrimary)

            Text('添加订阅链接或导入本地配置文件后即可连接')
              .fontSize(ThemeFont.body)
              .fontColor(ThemeColors.textSecondary)
              .textAlign(TextAlign.Center)
              .lineHeight(20)
              .margin({ bottom: 8 })

            Column({ space: 10 }) {
              Button('添加订阅链接')
                .id('profiles-empty-add-btn')
                .width('100%')
                .height(ThemeSpacing.touchMinHeight)
                .borderRadius(ThemeRadius.pill)
                .fontSize(ThemeFont.button)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.onAccent)
                .backgroundColor(ThemeColors.accentFill)
                .onClick((): void => {
                  this.onOpenAddProfile();
                })

              Button('从本地文件导入')
                .id('profiles-empty-import-btn')
                .width('100%')
                .height(ThemeSpacing.touchMinHeight)
                .borderRadius(ThemeRadius.pill)
                .fontSize(ThemeFont.button)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.accentText)
                .backgroundColor(ThemeColors.bgSub)
                .onClick((): void => {
                  this.onImportLocal();
                })
            }
            .width('100%')
            .constraintSize({ maxWidth: 240 })
          }
          .width('100%')
          .constraintSize({ maxWidth: 480 })
          .padding({ top: 36, bottom: 36, left: 22, right: 22 })
          .backgroundColor(ThemeColors.bgCard)
          .borderRadius(ThemeRadius.card)
          .alignItems(HorizontalAlign.Center)
        }
        .layoutWeight(1)
        .width('100%')
        .padding({ left: 16, right: 16, bottom: tabBottomPadding(this.widthBp) })
        .justifyContent(FlexAlign.Center)
        .alignItems(HorizontalAlign.Center)
      } else {
        if (this.userErrorText.length === 0 && this.statusMessage.length > 0) {
          Row() {
            Text(this.statusMessage)
              .id('profiles-status-text')
              .fontSize(ThemeFont.caption)
              .fontColor(ThemeColors.textMuted)
              .padding({ left: 2 })
              .width('100%')
              .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
          }
          .width('100%')
          .padding({ left: 16, right: 16, bottom: 6 })
          .justifyContent(FlexAlign.Center)
        }

        List({ space: ThemeSpacing.cardGap }) {
          ForEach(this.profiles, (item: ProfileMeta, index: number): void => {
            ListItem() {
              Column() {
              Row() {
                Row({ space: 12 }) {
                  Column() {
                    if (item.id === this.selectedProfileId) {
                      Circle({ width: 10, height: 10 })
                        .fill(ThemeColors.accentText)
                    }
                  }
                  .width(20)
                  .height(20)
                  .margin({ top: 2 })
                  .borderRadius(ThemeRadius.pill)
                  .border({
                    width: item.id === this.selectedProfileId ? 2 : 1.5,
                    color: item.id === this.selectedProfileId ? ThemeColors.accentText : ThemeColors.textMuted
                  })
                  .justifyContent(FlexAlign.Center)
                  .alignItems(HorizontalAlign.Center)

                  Column({ space: 4 }) {
                    Row({ space: 8 }) {
                      Text(item.name)
                        .fontSize(ThemeFont.rowLabel)
                        .fontWeight(FontWeight.Medium)
                        .fontColor(ThemeColors.textPrimary)
                        .maxLines(1)
                        .textOverflow({ overflow: TextOverflow.Ellipsis })
                        .constraintSize({ maxWidth: this.statusLabel(item).length > 0 ? '70%' : '100%' })

                      if (this.statusLabel(item).length > 0) {
                        Text(this.statusLabel(item))
                          .fontSize(ThemeFont.caption)
                          .fontWeight(FontWeight.Medium)
                          .fontColor(this.statusColor(item))
                      }
                    }
                    .width('100%')
                    .alignItems(VerticalAlign.Center)

                    Text(formatProfileSummaryLine(item))
                      .fontSize(12.5)
                      .fontColor(ThemeColors.textMuted)
                      .maxLines(1)
                      .textOverflow({ overflow: TextOverflow.Ellipsis })
                      .width('100%')

                    if (item.quota !== null) {
                      Column({ space: 5 }) {
                        Row({ space: 8 }) {
                          Text(quotaUsageText(item.quota))
                            .fontSize(ThemeFont.caption)
                            .fontWeight(quotaExceeded(item.quota) ? FontWeight.Medium : FontWeight.Regular)
                            .fontColor(quotaExceeded(item.quota) ?
                              ThemeColors.statusError : ThemeColors.textSecondary)
                            .fontFeature("'tnum' 1")
                            .layoutWeight(1)

                          if (formatExpireDate(item.quota.expire).length > 0) {
                            Text(`${formatExpireDate(item.quota.expire)} 到期`)
                              .fontSize(ThemeFont.caption)
                              .fontColor(ThemeColors.textMuted)
                              .fontFeature("'tnum' 1")
                          }
                        }
                        .width('100%')

                        if (item.quota.total > 0) {
                          Row() {
                            Row()
                              .width(`${quotaPercent(item.quota)}%`)
                              .height(3)
                              .borderRadius(ThemeRadius.pill)
                              .backgroundColor(quotaExceeded(item.quota) ?
                                ThemeColors.statusError : ThemeColors.accentText)
                          }
                          .width('100%')
                          .height(3)
                          .borderRadius(ThemeRadius.pill)
                          .backgroundColor(ThemeColors.bgSub)
                        }
                      }
                      .width('100%')
                      .margin({ top: 3 })
                    }
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start)
                }
                .id(`profile-select-${index}`)
                .layoutWeight(1)
                .constraintSize({ minHeight: 64 })
                .padding({ left: 14, right: 6, top: 10, bottom: 10 })
                .alignItems(VerticalAlign.Top)
                .enabled(!this.profileBusy)
                .onClick((): void => {
                  this.onSelectProfile(item.id);
                })

                Row() {
                  if (item.source === 'subscription') {
                    Row() {
                      if (this.refreshingProfileId === item.id) {
                        LoadingProgress()
                          .width(18)
                          .height(18)
                          .color(ThemeColors.accentText)
                      } else {
                        SymbolGlyph($r('sys.symbol.arrow_clockwise'))
                          .fontSize(18)
                          .fontColor([this.profileBusy ? ThemeColors.textMuted : ThemeColors.textSecondary])
                      }
                    }
                    .id(`profile-refresh-${index}`)
                    .width(ThemeSpacing.touchMinHeight)
                    .height(ThemeSpacing.touchMinHeight)
                    .justifyContent(FlexAlign.Center)
                    .enabled(!this.profileBusy)
                    .accessibilityText(`更新订阅 ${item.name}`)
                    .onClick((): void => {
                      this.onRefreshProfile(item.id);
                    })
                  }

                  Row() {
                    SymbolGlyph($r('sys.symbol.dot_grid_1x2'))
                      .fontSize(18)
                      .fontColor([this.profileBusy ? ThemeColors.textMuted : ThemeColors.textSecondary])
                  }
                  .id(`profile-more-${index}`)
                  .width(ThemeSpacing.touchMinHeight)
                  .height(ThemeSpacing.touchMinHeight)
                  .justifyContent(FlexAlign.Center)
                  .enabled(!this.profileBusy)
                  .accessibilityText(`${item.name} 更多操作`)
                  .onClick((): void => {
                    this.onMoreProfile(item.id);
                  })
                }
                .alignItems(VerticalAlign.Center)
              }
              .width('100%')
              .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
              .padding({ top: 4, bottom: 4, right: 6 })
              .backgroundColor(ThemeColors.bgCard)
              .borderRadius(ThemeRadius.card)
              .alignItems(VerticalAlign.Center)
              .hoverEffect(HoverEffect.Highlight)
              }
              .width('100%')
              .alignItems(HorizontalAlign.Center)
            }
          }, (item: ProfileMeta): string => {
            const qKey = item.quota !== null ?
              `${item.quota.upload}:${item.quota.download}:${item.quota.total}:${item.quota.expire}` : 'noq';
            return `${this.widthBp}:${item.id}:${item.name}:${item.current?.rev ?? 0}:${item.previous?.rev ?? 0}:${item.status}:${item.updatedAt}:${item.nodeCount}:${qKey}:${this.selectedProfileId === item.id}:${this.runningProfileId === item.id}:${this.sessionActive}:${this.refreshingProfileId === item.id}:${this.profileBusy}`;
          })
        }
        .layoutWeight(1)
        .width('100%')
        .padding({ left: 16, right: 16 })
        .contentStartOffset(4)
        .contentEndOffset(tabBottomPadding(this.widthBp))
        .scrollBar(BarState.Off)
      }
    }
    .width('100%')
    .height('100%')
  }
}
