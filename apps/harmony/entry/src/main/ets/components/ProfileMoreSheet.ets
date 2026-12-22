import { tr } from '@proxypane/contract';
import { ProfileMeta } from '@proxypane/profile-store';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@ComponentV2
export struct ProfileMoreSheet {
  @Param profile: ProfileMeta | undefined = undefined;
  @Param writeBlocked: boolean = false;
  @Event onEdit: () => void = (): void => {};
  @Event onReimportLocal: () => void = (): void => {};
  @Event onShowInfo: () => void = (): void => {};
  @Event onAskDelete: () => void = (): void => {};

  build() {
    Column() {
      if (this.profile !== undefined) {
        Column() {
          Row({ space: 10 }) {
            Text(this.profile.source === 'subscription' ? tr('edit_name_and_url') : tr('rename'))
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
          .enabled(!this.writeBlocked)
          .onClick((): void => {
            this.onEdit();
          })

          if (this.profile.source === 'file') {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })

            Row({ space: 10 }) {
              Text(tr('reimport_local_file'))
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
            .enabled(!this.writeBlocked)
            .onClick((): void => {
              this.onReimportLocal();
            })
          }

          Divider()
            .strokeWidth('1px')
            .color(ThemeColors.divider)
            .margin({ left: 16 })

          Row({ space: 10 }) {
            Text(tr('profile_details'))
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
          .onClick((): void => {
            this.onShowInfo();
          })

          Divider()
            .strokeWidth('1px')
            .color(ThemeColors.divider)
            .margin({ left: 16 })

          Row() {
            Text(tr('delete_profile'))
              .fontSize(ThemeFont.rowLabel)
              .fontColor(ThemeColors.statusError)
              .layoutWeight(1)
          }
          .id('more-delete-profile-btn')
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .enabled(!this.writeBlocked)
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
