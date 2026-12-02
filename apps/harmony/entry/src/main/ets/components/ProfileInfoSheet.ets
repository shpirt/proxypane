import { describeUserError } from '@proxypane/contract';
import { ProfileMeta } from '@proxypane/profile-store';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';
import { formatAppScopeLabel, formatProfileTime } from './ProfileFormat';

@Component
export struct ProfileInfoSheet {
  @Prop profile: ProfileMeta | undefined = undefined;

  private hasRecentRefreshFailure(p: ProfileMeta): boolean {
    return p.lastRefreshFailedAt > 0 && p.lastRefreshFailedAt >= p.updatedAt && p.lastRefreshErrorCode.length > 0;
  }

  private recentUpdateText(p: ProfileMeta): string {
    const timeStr = formatProfileTime(p.updatedAt);
    if (this.hasRecentRefreshFailure(p)) {
      const reason = describeUserError(p.lastRefreshErrorCode);
      return `上次更新失败（${reason}），已保留原配置（${timeStr}）`;
    }
    return `${timeStr}${p.source === 'file' ? '导入' : '更新'}`;
  }

  @Builder
  private buildKvRow(label: string, value: string, valueColor: Resource = ThemeColors.textSecondary) {
    Row({ space: 12 }) {
      Text(label)
        .fontSize(ThemeFont.rowValue)
        .fontColor(ThemeColors.textMuted)
      Text(value)
        .fontSize(ThemeFont.rowValue)
        .fontColor(valueColor)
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
          this.buildKvRow('名称', this.profile.name, ThemeColors.textPrimary)
          Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
          this.buildKvRow('来源', this.profile.source === 'subscription' ?
            (this.profile.host.length > 0 ? `订阅链接 (${this.profile.host})` : '订阅链接') : '本地 JSON 文件')
          Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
          this.buildKvRow('节点数量', this.profile.nodeCount > 0 ? `${this.profile.nodeCount} 个` : '未知')
          Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
          this.buildKvRow('最近更新', this.recentUpdateText(this.profile),
            this.hasRecentRefreshFailure(this.profile) ? ThemeColors.statusWarn : ThemeColors.textSecondary)
          Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
          this.buildKvRow('应用范围', formatAppScopeLabel(this.profile))
          Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
          this.buildKvRow('兼容说明', this.profile.skippedNotesCount > 0 ?
            '部分其他客户端专用项已自动跳过，不影响正常连接' : '配置项均正常生效')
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
