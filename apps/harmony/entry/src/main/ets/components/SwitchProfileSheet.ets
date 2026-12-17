import { tr } from '@proxypane/contract';
import { ProfileMeta } from '@proxypane/profile-store';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';
import { formatProfileSource } from './ProfileFormat';
import { ProfileSelectionMark } from './ProfileSelectionMark';

@Component
export struct SwitchProfileSheet {
  @Prop profiles: ProfileMeta[] = [];
  @Prop selectedProfileId: string = '';
  @Prop runningProfileId: string = '';
  @Prop sessionActive: boolean = false;
  @Prop busy: boolean = false;
  onSelectProfile: (id: string) => void = (): void => {};
  onManageProfiles: () => void = (): void => {};

  build() {
    Column({ space: 23 }) {
      Column() {
        ForEach(this.profiles, (item: ProfileMeta, index: number): void => {
          if (index > 0) {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 6 })
          }
          Row({ space: 10 }) {
            ProfileSelectionMark({ selected: item.id === this.selectedProfileId })
            Column({ space: 5 }) {
              Text(item.name)
                .fontSize(ThemeFont.rowLabel)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.textPrimary)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')

              Text(formatProfileSource(item))
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textMuted)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)

            if (this.sessionActive && item.id === this.runningProfileId) {
              Text(tr('in_use'))
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.statusOk)
            } else if (this.sessionActive && item.id === this.selectedProfileId) {
              Text(tr('reconnect_to_apply'))
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.statusWarn)
            }
          }
          .id(`switch-profile-item-${index}`)
          .accessibilitySelected(item.id === this.selectedProfileId)
          .width('100%')
          .constraintSize({ minHeight: 64 })
          .padding({ left: 6, right: 6, top: 11, bottom: 11 })
          .enabled(!this.busy)
          .onClick((): void => {
            this.onSelectProfile(item.id);
          })
        }, (item: ProfileMeta): string =>
          `${item.id}:${item.name}:${item.updatedAt}:${item.nodeCount}:${this.selectedProfileId === item.id}:${this.runningProfileId === item.id}:${this.sessionActive}`)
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
