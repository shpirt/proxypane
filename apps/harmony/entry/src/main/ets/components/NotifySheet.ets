import { tr, NotificationPermission } from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@ComponentV2
export struct NotifySheet {
  @Param permission: NotificationPermission = 'unknown';
  @Param busy: boolean = false;
  @Event onRequestEnable: () => void = (): void => {};
  @Event onOpenSettings: () => void = (): void => {};

  private statusLabel(): string {
    if (this.permission === 'enabled') {
      return tr('enabled');
    }
    if (this.permission === 'denied') {
      return tr('off_denied');
    }
    if (this.permission === 'unavailable') {
      return tr('unavailable');
    }
    return tr('not_checked');
  }

  private statusColor(): Resource {
    if (this.permission === 'enabled') {
      return ThemeColors.statusOk;
    }
    if (this.permission === 'unavailable') {
      return ThemeColors.textMuted;
    }
    return ThemeColors.statusWarn;
  }

  build() {
    Column({ space: 12 }) {
      Column() {
        Row({ space: 10 }) {
          Text(tr('notification_permission'))
            .fontSize(ThemeFont.rowLabel)
            .fontColor(ThemeColors.textPrimary)
          Text(this.statusLabel())
            .id('notification-status-text')
            .fontSize(ThemeFont.rowValue)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.statusColor())
            .textAlign(TextAlign.End)
            .layoutWeight(1)
        }
        .width('100%')
        .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
        .padding({ left: 16, right: 16, top: 10, bottom: 10 })
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)

      Text(this.permission === 'unavailable' ?
        tr('notifications_are_unavailable_on_this_system') :
        tr('notification_hint'))
        .fontSize(ThemeFont.caption)
        .fontColor(ThemeColors.textMuted)
        .width('100%')
        .padding({ left: 4, right: 4 })

      if (this.permission !== 'unavailable') {
        Button(this.permission === 'unknown' ? tr('enable_notifications') : tr('open_notification_settings'))
          .id('notification-action-btn')
          .width('100%')
          .height(ThemeSpacing.touchMinHeight)
          .borderRadius(ThemeRadius.pill)
          .fontSize(ThemeFont.button)
          .fontWeight(FontWeight.Medium)
          .fontColor(this.permission === 'enabled' ? ThemeColors.accentText : ThemeColors.onAccent)
          .backgroundColor(this.permission === 'enabled' ? ThemeColors.bgSub : ThemeColors.accentFill)
          .enabled(!this.busy)
          .onClick((): void => {
            if (this.permission === 'unknown') {
              this.onRequestEnable();
            } else {
              this.onOpenSettings();
            }
          })
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
