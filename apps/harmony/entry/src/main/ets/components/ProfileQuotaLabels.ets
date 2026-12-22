import { SubscriptionQuota } from '@proxypane/profile-store';
import { isLargeBreakpoint, ThemeColors, ThemeFont, ThemeRadius } from '../theme/ThemeTokens';
import { formatExpiry, quotaExceeded, quotaPercent, quotaUsageText, quotaUsedBytes } from './ProfileFormat';

@ComponentV2
struct ProfileQuotaLabels {
  @Require @Param quota: SubscriptionQuota;

  build() {
    Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
      Text(quotaUsageText(this.quota))
        .fontSize(ThemeFont.caption)
        .fontWeight(quotaExceeded(this.quota) ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(quotaExceeded(this.quota) ? ThemeColors.statusError : ThemeColors.textSecondary)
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
    Column({ space: isLargeBreakpoint(this.widthBp) ? 10 : 6 }) {
      ProfileQuotaLabels({ quota: this.quota })

      if (this.quota.total > 0) {
        Row() {
          Row()
            .width(`${quotaPercent(this.quota).toFixed(4)}%`)
            .constraintSize({ minWidth: quotaUsedBytes(this.quota) > 0 ? 2 : 0 })
            .height(this.variant === 'home' ? 3 : 4)
            .borderRadius(ThemeRadius.pill)
            .backgroundColor(quotaExceeded(this.quota) ? ThemeColors.statusError :
              (this.variant === 'unselected' ? ThemeColors.profileQuotaMuted : ThemeColors.accentText))
        }
        .width('100%')
        .height(this.variant === 'home' ? 3 : 4)
        .borderRadius(ThemeRadius.pill)
        .backgroundColor(this.variant === 'selected' ? ThemeColors.hoverEdge : ThemeColors.bgSub)
      }
    }
    .width('100%')
  }
}
