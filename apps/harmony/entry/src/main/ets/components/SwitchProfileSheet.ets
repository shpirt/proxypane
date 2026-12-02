import { ProfileMeta } from '@proxypane/profile-store';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

function formatProfileUpdatedTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '刚刚';
  }
  const date = new Date(ms);
  const now = new Date();
  const h = date.getHours() < 10 ? `0${date.getHours()}` : `${date.getHours()}`;
  const m = date.getMinutes() < 10 ? `0${date.getMinutes()}` : `${date.getMinutes()}`;
  if (date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()) {
    return `今天 ${h}:${m}`;
  }
  const mon = date.getMonth() + 1;
  const day = date.getDate();
  return `${mon}/${day} ${h}:${m}`;
}

function formatProfileMetaLine(item: ProfileMeta): string {
  const parts: string[] = [];
  if (item.source === 'file') {
    parts.push('本地文件');
  }
  if (item.nodeCount > 0) {
    parts.push(`${item.nodeCount} 个节点`);
  }
  const timeStr = formatProfileUpdatedTime(item.updatedAt);
  parts.push(`${timeStr}${item.source === 'file' ? '导入' : '更新'}`);
  return parts.join(' · ');
}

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
    Column({ space: 14 }) {
      Column() {
        ForEach(this.profiles, (item: ProfileMeta, index: number): void => {
          if (index > 0) {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })
          }
          Row({ space: 10 }) {
            Column({ space: 3 }) {
              Row({ space: 6 }) {
                Text(item.name)
                  .fontSize(ThemeFont.rowLabel)
                  .fontWeight(item.id === this.selectedProfileId ? FontWeight.Medium : FontWeight.Regular)
                  .fontColor(ThemeColors.textPrimary)
                  .maxLines(1)
                  .textOverflow({ overflow: TextOverflow.Ellipsis })
                  .layoutWeight(1)

                if (this.sessionActive && item.id === this.runningProfileId) {
                  Text('使用中')
                    .fontSize(ThemeFont.caption)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(ThemeColors.statusOk)
                } else if (this.sessionActive && item.id === this.selectedProfileId &&
                  item.id !== this.runningProfileId) {
                  Text('待重连')
                    .fontSize(ThemeFont.caption)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(ThemeColors.statusWarn)
                }
              }
              .width('100%')

              Text(formatProfileMetaLine(item))
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textMuted)
                .maxLines(1)
                .textOverflow({ overflow: TextOverflow.Ellipsis })
                .width('100%')
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)

            Row() {
              if (item.id === this.selectedProfileId) {
                SymbolGlyph($r('sys.symbol.checkmark'))
                  .fontSize(18)
                  .fontColor([ThemeColors.accentText])
              }
            }
            .width(24)
            .justifyContent(FlexAlign.End)
          }
          .id(`switch-profile-item-${index}`)
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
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

      Button('管理配置')
        .id('sheet-manage-profiles-btn')
        .width('100%')
        .height(ThemeSpacing.touchMinHeight)
        .borderRadius(ThemeRadius.pill)
        .fontSize(ThemeFont.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.accentText)
        .backgroundColor(ThemeColors.bgSub)
        .onClick((): void => {
          this.onManageProfiles();
        })
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
