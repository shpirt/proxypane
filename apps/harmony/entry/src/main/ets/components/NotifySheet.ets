import { NotificationPermission } from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct NotifySheet {
  @Prop permission: NotificationPermission = 'unknown';
  @Prop busy: boolean = false;
  onRequestEnable: () => void = (): void => {};
  onOpenSettings: () => void = (): void => {};

  private statusLabel(): string {
    if (this.permission === 'enabled') {
      return '已开启';
    }
    if (this.permission === 'denied') {
      return '未开启（已拒绝）';
    }
    if (this.permission === 'unavailable') {
      return '不可用';
    }
    return '待检查';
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
          Text('系统通知权限')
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
        '当前系统环境不支持应用通知服务。' :
        '开启后，连接期间将在系统通知栏展示运行状态；若之前拒绝过授权，将前往系统通知设置。')
        .fontSize(ThemeFont.caption)
        .fontColor(ThemeColors.textMuted)
        .width('100%')
        .padding({ left: 4, right: 4 })

      if (this.permission === 'enabled') {
        Button('前往系统通知设置')
          .id('notification-action-btn')
          .width('100%')
          .height(ThemeSpacing.touchMinHeight)
          .borderRadius(ThemeRadius.pill)
          .fontSize(ThemeFont.button)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.accentText)
          .backgroundColor(ThemeColors.bgSub)
          .enabled(!this.busy)
          .onClick((): void => {
            this.onOpenSettings();
          })
      } else if (this.permission === 'denied') {
        Button('前往系统通知设置')
          .id('notification-action-btn')
          .width('100%')
          .height(ThemeSpacing.touchMinHeight)
          .borderRadius(ThemeRadius.pill)
          .fontSize(ThemeFont.button)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.onAccent)
          .backgroundColor(ThemeColors.accentFill)
          .enabled(!this.busy)
          .onClick((): void => {
            this.onOpenSettings();
          })
      } else if (this.permission === 'unknown') {
        Button('开启通知权限')
          .id('notification-action-btn')
          .width('100%')
          .height(ThemeSpacing.touchMinHeight)
          .borderRadius(ThemeRadius.pill)
          .fontSize(ThemeFont.button)
          .fontWeight(FontWeight.Medium)
          .fontColor(ThemeColors.onAccent)
          .backgroundColor(ThemeColors.accentFill)
          .enabled(!this.busy)
          .onClick((): void => {
            this.onRequestEnable();
          })
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
