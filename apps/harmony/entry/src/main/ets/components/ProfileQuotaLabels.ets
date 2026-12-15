import { SubscriptionQuota } from '@proxypane/profile-store';
import { isLargeBreakpoint, ThemeColors, ThemeFont, ThemeRadius } from '../theme/ThemeTokens';
import { formatExpiry, quotaExceeded, quotaPercent, quotaUsageText } from './ProfileFormat';

@Component
struct ProfileQuotaLabels {
  @Require @Prop quota: SubscriptionQuota;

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

@Component
export struct ProfileQuotaSummary {
  @Require @Prop quota: SubscriptionQuota;
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;

  build() {
    Column({ space: isLargeBreakpoint(this.widthBp) ? 10 : 6 }) {
      ProfileQuotaLabels({ quota: this.quota })

      if (this.quota.total > 0) {
        Row() {
          Row()
            .width(`${quotaPercent(this.quota)}%`)
            .height(3)
            .borderRadius(ThemeRadius.pill)
            .backgroundColor(quotaExceeded(this.quota) ? ThemeColors.statusError : ThemeColors.accentText)
        }
        .width('100%')
        .height(3)
        .borderRadius(ThemeRadius.pill)
        .backgroundColor(ThemeColors.bgSub)
      }
    }
    .width('100%')
  }
}
