import { ProfileMeta } from '@proxypane/profile-store';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct ProfileMoreSheet {
  @Prop profile: ProfileMeta | undefined = undefined;
  @Prop busy: boolean = false;
  onEdit: () => void = (): void => {};
  onReimportLocal: () => void = (): void => {};
  onShowInfo: () => void = (): void => {};
  onRollback: () => void = (): void => {};
  onAskDelete: () => void = (): void => {};

  build() {
    Column() {
      if (this.profile !== undefined) {
        Column() {
          Row({ space: 10 }) {
            Text(this.profile.source === 'subscription' ? '编辑名称与链接' : '重命名')
              .fontSize(ThemeFont.rowLabel)
              .fontColor(ThemeColors.textPrimary)
              .layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(14)
              .fontColor([ThemeColors.textMuted])
          }
          .id('more-edit-profile-btn')
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 14, top: 10, bottom: 10 })
          .enabled(!this.busy)
          .onClick((): void => {
            this.onEdit();
          })

          if (this.profile.source === 'file') {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })

            Row({ space: 10 }) {
              Text('重新导入本地文件')
                .fontSize(ThemeFont.rowLabel)
                .fontColor(ThemeColors.textPrimary)
                .layoutWeight(1)
              SymbolGlyph($r('sys.symbol.chevron_right'))
                .fontSize(14)
                .fontColor([ThemeColors.textMuted])
            }
            .id('more-reimport-local-btn')
            .width('100%')
            .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
            .padding({ left: 16, right: 14, top: 10, bottom: 10 })
            .enabled(!this.busy)
            .onClick((): void => {
              this.onReimportLocal();
            })
          }

          Divider()
            .strokeWidth('1px')
            .color(ThemeColors.divider)
            .margin({ left: 16 })

          Row({ space: 10 }) {
            Text('配置信息')
              .fontSize(ThemeFont.rowLabel)
              .fontColor(ThemeColors.textPrimary)
              .layoutWeight(1)
            SymbolGlyph($r('sys.symbol.chevron_right'))
              .fontSize(14)
              .fontColor([ThemeColors.textMuted])
          }
          .id('more-profile-info-btn')
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 14, top: 10, bottom: 10 })
          .enabled(!this.busy)
          .onClick((): void => {
            this.onShowInfo();
          })

          Divider()
            .strokeWidth('1px')
            .color(ThemeColors.divider)
            .margin({ left: 16 })

          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text('恢复上次可用配置')
                .fontSize(ThemeFont.rowLabel)
                .fontColor(this.profile.previous !== null ? ThemeColors.textPrimary : ThemeColors.textMuted)
              if (this.profile.previous === null) {
                Text('暂无可恢复的历史版本')
                  .fontSize(ThemeFont.caption)
                  .fontColor(ThemeColors.textMuted)
              }
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)
          }
          .id('more-rollback-profile-btn')
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .enabled(!this.busy && this.profile.previous !== null)
          .onClick((): void => {
            this.onRollback();
          })

          Divider()
            .strokeWidth('1px')
            .color(ThemeColors.divider)
            .margin({ left: 16 })

          Row() {
            Text('删除配置')
              .fontSize(ThemeFont.rowLabel)
              .fontColor(ThemeColors.statusError)
              .layoutWeight(1)
          }
          .id('more-delete-profile-btn')
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .enabled(!this.busy)
          .onClick((): void => {
            this.onAskDelete();
          })
        }
        .width('100%')
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
