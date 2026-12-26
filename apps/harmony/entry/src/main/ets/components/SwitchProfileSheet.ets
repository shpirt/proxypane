import { tr } from '@proxypane/contract';
import { ProfileMeta } from '@proxypane/profile-store';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';
import { ProfileSnapshot } from '../control/ProfileCatalog';
import { SessionPresentation } from '../control/SessionPresentation';
import { formatProfileSource } from './ProfileFormat';

@ComponentV2
export struct SwitchProfileSheet {
  @Require @Param catalog: ProfileSnapshot;
  @Require @Param session: SessionPresentation;
  @Event onSelectProfile: (id: string) => void = (): void => {};
  @Event onManageProfiles: () => void = (): void => {};

  private subtitle(item: ProfileMeta): string {
    const notice = this.session.profileNotice(item.id, this.catalog);
    return notice ? tr(notice) : formatProfileSource(item);
  }

  build() {
    Column({ space: 23 }) {
      Column() {
        ForEach(this.catalog.profiles, (item: ProfileMeta, index: number): void => {
          if (index > 0) {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 14 })
          }
          Row({ space: 10 }) {
            Column({ space: 5 }) {
              Text(this.catalog.profiles[index].name)
                .fontSize(ThemeFont.rowLabel)
                .fontWeight(item.id === this.catalog.selectedProfileId ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(ThemeColors.textPrimary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')

              Text(this.subtitle(this.catalog.profiles[index]))
                .fontSize(ThemeFont.caption)
                .fontColor(this.session.profileNotice(item.id, this.catalog) ?
                  (item.id === this.catalog.selectedProfileId ? ThemeColors.statusWarn : ThemeColors.statusOk) :
                  ThemeColors.textMuted)
                .width('100%')
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)

            if (item.id === this.catalog.selectedProfileId) {
              SymbolGlyph($r('sys.symbol.checkmark'))
                .fontSize(18)
                .fontColor([ThemeColors.accentText])
                .accessibilityLevel('no')
            }
          }
          .id(`switch-profile-item-${index}`)
          .accessibilitySelected(item.id === this.catalog.selectedProfileId)
          .width('100%')
          .constraintSize({ minHeight: 64 })
          .padding({ left: 14, right: 14, top: 11, bottom: 11 })
          .enabled(!this.catalog.writeBlocked)
          .onClick((): void => {
            this.onSelectProfile(item.id);
          })
        }, (item: ProfileMeta, index: number): string => `${index}:${item.id}`)
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)

      Button(tr('manage_profiles'))
        .id('sheet-manage-profiles-btn')
        .width('100%')
        .height(ThemeSpacing.touchMinHeight)
        .borderRadius(ThemeRadius.pill)
        .fontSize(ThemeFont.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.textPrimary)
        .backgroundColor(ThemeColors.circleBtnBg)
        .onClick((): void => {
          this.onManageProfiles();
        })
    }
    .width('100%')
    .padding({ left: 18, right: 18, top: 4, bottom: 24 })
  }
}
