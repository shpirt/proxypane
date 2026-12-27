import { tr, NotificationPermission } from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';
import { FeedbackLine } from './FeedbackLine';

@ComponentV2
export struct NotifySheet {
  @Param permission: NotificationPermission = 'unknown';
  @Param busy: boolean = false;
  @Param errorCode: string = '';
  @Event onRetry: () => void = (): void => {};
  @Event onRequestEnable: () => void = (): void => {};
  @Event onOpenSettings: () => void = (): void => {};

  private permissionError(): string {
    if (this.permission === 'unavailable') {
      return tr(this.errorCode === 'notification_request_failed' ?
        'could_not_update_notification_permission' : 'could_not_check_notification_permission');
    }
    return this.errorCode === 'notification_settings_failed' ? tr('could_not_open_notification_settings') : '';
  }

  private statusLabel(): string {
    if (this.permission === 'enabled') {
      return tr('enabled');
    }
    if (this.permission === 'denied') {
      return tr('off');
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

      FeedbackLine({
        errorId: 'notification-error', message: this.permissionError(), hint: tr('notification_hint')
      })
      Button(this.permission === 'unavailable' ? tr('retry') :
        tr(this.permission === 'unknown' ? 'enable_notifications' : 'open_notification_settings'))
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
          if (this.permission === 'unavailable') this.onRetry();
          else if (this.permission === 'unknown') this.onRequestEnable();
          else this.onOpenSettings();
        })
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
