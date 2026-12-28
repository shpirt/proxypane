import { tr } from '@proxypane/contract';
import { formatProfileRefSafe, ProfileMeta } from '@proxypane/profile-store';
import { ProfileCompatibilityIssue } from '@proxypane/vpn';
import { loadProfileCompatibility } from '../control/ProfileCompatibility';
import { ProfileNotice } from '../control/SessionPresentation';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';
import {
  formatAppScopeLabel, formatProfileCompatibility, formatProfileTime, formatProfileUpdate, profileRefreshFailure
} from './ProfileFormat';

interface ProfileInfoRow {
  label: string;
  value: string;
  valueColor: Resource;
  copyMode?: 'url' | 'none';
}

@ComponentV2
struct ProfileFeedback {
  @Require @Param valueId: string;
  @Require @Param message: string;
  @Param color: Resource = ThemeColors.statusError;

  build() {
    Column() {
      Text(this.message)
        .id(this.valueId)
        .wordBreak(WordBreak.BREAK_WORD)
        .copyOption(CopyOptions.LocalDevice)
        .fontSize(ThemeFont.rowValue)
        .fontColor(this.color)
        .width('100%')
        .padding({ left: 16, right: 16, top: 10, bottom: 10 })
      Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
    }
    .width('100%')
  }
}

@ComponentV2
export struct ProfileInfoSheet {
  @Event onCopyUrl: (url: string) => void = (): void => {};
  @Param subscriptionUrl: string = '';
  @Param profile: ProfileMeta | undefined = undefined;
  @Require @Param notice: ProfileNotice;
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

  private noticeText(): string {
    if (this.notice === 'profile_not_applied') return tr('profile_not_applied_detail');
    if (this.notice === 'profile_update_not_applied') return tr('profile_update_not_applied_detail');
    return tr(this.notice);
  }

  private noticeColor(): Resource {
    if (this.notice === 'in_use') return ThemeColors.statusOk;
    return this.notice === 'profile_switching' || this.notice === 'profile_reconnecting' ?
      ThemeColors.accentText : ThemeColors.statusWarn;
  }

  @Builder
  private buildKvRow(row: ProfileInfoRow) {
    Row() {
      Text(row.label)
        .margin({ right: 12 })
        .fontSize(ThemeFont.rowValue)
        .fontColor(ThemeColors.textMuted)
      Text(row.value)
        .wordBreak(WordBreak.BREAK_ALL)
        .copyOption(row.copyMode === 'none' ? CopyOptions.None : CopyOptions.LocalDevice)
        .fontSize(ThemeFont.rowValue)
        .fontColor(row.valueColor)
        .textAlign(TextAlign.End)
        .layoutWeight(1)
      if (row.copyMode === 'url') {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.square_and_square'))
            .fontSize(18)
            .fontColor([ThemeColors.textMuted])
        }
        .id('profile-info-copy-url')
        .width(40)
        .height(40)
        .padding(0)
        .margin({ left: 4 })
        .backgroundColor(Color.Transparent)
        .accessibilityText(tr('copy_item', [row.label]))
        .onClick((): void => this.onCopyUrl(row.value))
      }
    }
    .width('100%')
    .constraintSize({ minHeight: ThemeSpacing.rowMinHeight - 4 })
    .padding(row.copyMode === 'url' ? { left: 16, right: 6, top: 4, bottom: 4 } :
      { left: 16, right: 16, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Center)
  }

  build() {
    Column() {
      if (this.profile !== undefined) {
        Column() {
          this.buildKvRow({ label: tr('name'), value: this.profile.name, valueColor: ThemeColors.textPrimary })
          Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
          // Keep independent causes together and ahead of a potentially long subscription URL.
          if (this.notice) {
            ProfileFeedback({ valueId: 'profile-info-status', message: this.noticeText(), color: this.noticeColor() })
          }
          if (this.profile.status === 'unreadable') {
            ProfileFeedback({ valueId: 'profile-info-repair', message: tr('profile_unreadable') })
          } else if (this.profile.status === 'url_unreadable') {
            ProfileFeedback({
              valueId: 'profile-info-repair', message: tr('error_unreadable_url'), color: ThemeColors.statusWarn
            })
          }
          if (profileRefreshFailure(this.profile)) {
            ProfileFeedback({
              valueId: 'profile-info-update',
              message: tr('last_update_failed', [profileRefreshFailure(this.profile), formatProfileTime(this.profile.updatedAt)])
            })
          }
          if (this.profile.status !== 'url_unreadable') {
            this.buildKvRow({
              label: this.profile.source === 'subscription' ? tr('subscription_url') : tr('source'),
              value: this.profile.source === 'subscription' ?
                (this.subscriptionUrl || tr('subscription_url_temporarily_unreadable')) : tr('local_json_file'),
              valueColor: ThemeColors.textSecondary,
              copyMode: this.profile.source === 'subscription' ? (this.subscriptionUrl ? 'url' : 'none') : undefined
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
          }
          this.buildKvRow({
            label: tr('node_count_label'),
            value: this.profile.nodeCount > 0 ? tr('item_count', [String(this.profile.nodeCount)]) : tr('unknown'),
            valueColor: ThemeColors.textSecondary
          })
          Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
          if (!profileRefreshFailure(this.profile)) {
            this.buildKvRow({
              label: tr('last_update'),
              value: formatProfileUpdate(this.profile, false),
              valueColor: ThemeColors.textSecondary
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
          }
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
