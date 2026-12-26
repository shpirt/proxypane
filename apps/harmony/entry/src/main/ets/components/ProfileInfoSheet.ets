import { tr } from '@proxypane/contract';
import { formatProfileRefSafe, ProfileMeta } from '@proxypane/profile-store';
import { ProfileCompatibilityIssue } from '@proxypane/vpn';
import { loadProfileCompatibility } from '../control/ProfileCompatibility';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';
import { formatAppScopeLabel, formatProfileCompatibility, formatProfileTime, profileRefreshFailure } from './ProfileFormat';

interface ProfileInfoRow {
  label: string;
  value: string;
  valueColor: Resource;
  copyable?: boolean;
}

@ComponentV2
export struct ProfileInfoSheet {
  @Param subscriptionUrl: string = '';
  @Param profile: ProfileMeta | undefined = undefined;
  @Local private compatibility: ProfileCompatibilityIssue[] | null | undefined = undefined;
  private requestedRef: string = '';

  aboutToAppear(): void {
    this.checkRevision();
  }

  aboutToDisappear(): void {
    this.requestedRef = '';
  }

  @Monitor('profile')
  private checkRevision(): void {
    const ref = this.profile ? formatProfileRefSafe(this.profile) : '';
    if (ref && ref === this.requestedRef) return;
    this.requestedRef = ref;
    this.compatibility = ref ? undefined : null;
    if (!ref) return;
    loadProfileCompatibility(this.getUIContext().getHostContext(), ref).then((issues: ProfileCompatibilityIssue[] | null) => {
      if (this.requestedRef === ref) this.compatibility = issues;
    });
  }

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
            value: formatProfileCompatibility(this.compatibility),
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
}
