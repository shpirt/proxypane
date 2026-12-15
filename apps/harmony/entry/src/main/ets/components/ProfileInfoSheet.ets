import { ProfileMeta } from '@proxypane/profile-store';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';
import { formatAppScopeLabel, formatProfileTime, profileRefreshFailure } from './ProfileFormat';

interface ProfileInfoRow {
  label: string;
  value: string;
  valueColor: Resource;
  copyable?: boolean;
}

@Component
export struct ProfileInfoSheet {
  @Prop subscriptionUrl: string = '';
  @Prop profile: ProfileMeta | undefined = undefined;

  private recentUpdateText(p: ProfileMeta): string {
    const timeStr = formatProfileTime(p.updatedAt);
    const reason = profileRefreshFailure(p);
    if (reason.length > 0) {
      return `上次更新失败（${reason}），已保留原配置（${timeStr}）`;
    }
    return p.source === 'file' ? `导入于 ${timeStr}` : `更新于 ${timeStr}`;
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
    Scroll() {
      Column() {
        if (this.profile !== undefined) {
          Column() {
            this.buildKvRow({ label: '名称', value: this.profile.name, valueColor: ThemeColors.textPrimary })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            this.buildKvRow({
              label: this.profile.source === 'subscription' ? '订阅链接' : '来源',
              value: this.profile.source === 'subscription' ?
                (this.subscriptionUrl || '订阅链接暂时无法读取') : '本地 JSON 文件',
              valueColor: ThemeColors.textSecondary,
              copyable: this.profile.source !== 'subscription' || this.subscriptionUrl.length > 0
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            this.buildKvRow({
              label: '节点数量',
              value: this.profile.nodeCount > 0 ? `${this.profile.nodeCount} 个` : '未知',
              valueColor: ThemeColors.textSecondary
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            this.buildKvRow({
              label: '最近更新',
              value: this.recentUpdateText(this.profile),
              valueColor: profileRefreshFailure(this.profile).length > 0 ? ThemeColors.statusError : ThemeColors.textSecondary
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            this.buildKvRow({
              label: '应用范围',
              value: formatAppScopeLabel(this.profile),
              valueColor: ThemeColors.textSecondary
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            this.buildKvRow({
              label: '兼容说明',
              value: this.profile.skippedNotesCount > 0 ? '部分其他客户端专用项已自动跳过，不影响正常连接' : '配置项均正常生效',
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
    .width('100%')
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .nestedScroll({
      scrollForward: NestedScrollMode.PARENT_FIRST,
      scrollBackward: NestedScrollMode.SELF_FIRST
    })
  }
}
