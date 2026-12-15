import { tr } from '@proxypane/contract';
import { ProfileMeta } from '@proxypane/profile-store';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';
import { formatAppScopeLabel, formatProfileTime, profileRefreshFailure } from './ProfileFormat';

interface ProfileInfoRow {
  label: string;
  value: string;
  valueColor: Resource;
  copyable?: boolean;
}

@Component
export struct ProfileInfoSheet {
  @Prop subscriptionUrl: string = '';
  @Prop profile: ProfileMeta | undefined = undefined;

  private recentUpdateText(p: ProfileMeta): string {
    const timeStr = formatProfileTime(p.updatedAt);
    const reason = profileRefreshFailure(p);
    if (reason.length > 0) {
      return tr('last_update_failed', [String(reason), String(timeStr)]);
    }
    return p.source === 'file' ? tr('import_time', [String(timeStr)]) : tr('update_time', [String(timeStr)]);
  }

  @Builder
  private buildKvRow(row: ProfileInfoRow) {
    Row({ space: 12 }) {
      Text(row.label)
        .fontSize(ThemeFont.rowValue)
        .fontColor(ThemeColors.textMuted)
      Text(row.value)
        .wordBreak(WordBreak.BREAK_ALL)
        .copyOption(row.copyable === false ? CopyOptions.None : CopyOptions.InApp)
        .fontSize(ThemeFont.rowValue)
        .fontColor(row.valueColor)
        .textAlign(TextAlign.End)
        .layoutWeight(1)
    }
    .width('100%')
    .constraintSize({ minHeight: ThemeSpacing.rowMinHeight - 4 })
    .padding({ left: 16, right: 16, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center)
  }

  build() {
    Scroll() {
      Column() {
        if (this.profile !== undefined) {
          Column() {
            this.buildKvRow({ label: tr('name'), value: this.profile.name, valueColor: ThemeColors.textPrimary })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            this.buildKvRow({
              label: this.profile.source === 'subscription' ? tr('subscription_url') : tr('source'),
              value: this.profile.source === 'subscription' ?
                (this.subscriptionUrl || tr('subscription_url_temporarily_unreadable')) : tr('local_json_file'),
              valueColor: ThemeColors.textSecondary,
              copyable: this.profile.source !== 'subscription' || this.subscriptionUrl.length > 0
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            this.buildKvRow({
              label: tr('node_count_label'),
              value: this.profile.nodeCount > 0 ? tr('item_count', [String(this.profile.nodeCount)]) : tr('unknown'),
              valueColor: ThemeColors.textSecondary
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            this.buildKvRow({
              label: tr('last_update'),
              value: this.recentUpdateText(this.profile),
              valueColor: profileRefreshFailure(this.profile).length > 0 ? ThemeColors.statusError : ThemeColors.textSecondary
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            this.buildKvRow({
              label: tr('app_scope'),
              value: formatAppScopeLabel(this.profile),
              valueColor: ThemeColors.textSecondary
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            this.buildKvRow({
              label: tr('compatibility'),
              value: this.profile.skippedNotesCount > 0 ? tr('compatibility_skipped') : tr('all_settings_applied'),
              valueColor: ThemeColors.textSecondary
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
    .width('100%')
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .nestedScroll({
      scrollForward: NestedScrollMode.PARENT_FIRST,
      scrollBackward: NestedScrollMode.SELF_FIRST
    })
  }
}
