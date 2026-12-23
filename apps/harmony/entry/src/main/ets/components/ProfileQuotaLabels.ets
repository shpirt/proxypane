import { SubscriptionQuota } from '@proxypane/profile-store';
import { isLargeBreakpoint, ThemeColors, ThemeFont, ThemeRadius } from '../theme/ThemeTokens';
import { formatExpiry, quotaExceeded, quotaPercent, quotaUsedLabel, quotaTotalSuffix, quotaUsedBytes } from './ProfileFormat';

@ComponentV2
struct ProfileQuotaLabels {
  @Require @Param quota: SubscriptionQuota;

  @Param card: boolean = false;

  build() {
    Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
      Text() {
        Span(quotaUsedLabel(this.quota))
          .fontSize(this.card ? 13 : ThemeFont.caption)
          .fontColor(quotaExceeded(this.quota) ? ThemeColors.statusError :
            (this.card ? ThemeColors.textPrimary : ThemeColors.textSecondary))
        Span(quotaTotalSuffix(this.quota))
          .fontSize(ThemeFont.caption)
          .fontColor(quotaExceeded(this.quota) ? ThemeColors.statusError :
            (this.card ? ThemeColors.textMuted : ThemeColors.textSecondary))
      }
        .fontWeight(quotaExceeded(this.quota) ? FontWeight.Medium : FontWeight.Regular)
        .fontFeature("'tnum' 1")
        .margin({ right: 8 })

      if (this.quota.expire > 0) {
        Text(formatExpiry(this.quota.expire))
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
          .fontFeature("'tnum' 1")
      }
    }
    .width('100%')
  }
}

@ComponentV2
export struct ProfileQuotaSummary {
  @Require @Param quota: SubscriptionQuota;
  @Param variant: 'home' | 'selected' | 'unselected' = 'home';
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;

  build() {
    Column({ space: (isLargeBreakpoint(this.widthBp) ? 10 : 6) + (this.variant === 'home' ? 0 : 2) }) {
      ProfileQuotaLabels({ quota: this.quota, card: this.variant !== 'home' })

      if (this.quota.total > 0) {
        Row() {
          Row()
            .width(`${quotaPercent(this.quota).toFixed(4)}%`)
            .constraintSize({ minWidth: quotaUsedBytes(this.quota) > 0 ? 2 : 0 })
            .height(this.variant === 'home' ? 3 : 4)
            .borderRadius(ThemeRadius.pill)
            .backgroundColor(quotaExceeded(this.quota) ? ThemeColors.statusError :
              (this.variant === 'home' ? ThemeColors.accentText :
                (this.variant === 'selected' ? ThemeColors.profileQuotaActive : ThemeColors.profileQuotaMuted)))
        }
        .width('100%')
        .height(this.variant === 'home' ? 3 : 4)
        .borderRadius(ThemeRadius.pill)
        .backgroundColor(this.variant === 'home' ? ThemeColors.bgSub :
            (this.variant === 'selected' ? ThemeColors.profileTrackSelected : ThemeColors.profileTrackIdle))
      }
    }
    .width('100%')
  }
}
