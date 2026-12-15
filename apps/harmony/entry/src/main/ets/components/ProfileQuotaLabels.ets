import { SubscriptionQuota } from '@proxypane/profile-store';
import { ThemeColors, ThemeFont } from '../theme/ThemeTokens';
import { formatExpiry, quotaExceeded, quotaUsageText } from './ProfileFormat';

@Component
export struct ProfileQuotaLabels {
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
