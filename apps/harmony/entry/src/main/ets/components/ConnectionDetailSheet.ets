import {
  ConnectionRecord,
  formatClockTime,
  formatCompactBytes,
  formatConnectionChain,
  formatConnectionDuration,
  formatInboundLabel,
  formatTransportLabel,
  hasDistinctDomain,
  isConnectionActive
} from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
struct DetailKvRow {
  @Prop label: string = '';
  @Prop value: string = '';
  @Prop valueColor: Resource = ThemeColors.textSecondary;
  @Prop tnum: boolean = false;
  @Prop wrapWord: boolean = false;

  build() {
    Row({ space: 14 }) {
      Text(this.label)
        .fontSize(ThemeFont.rowValue)
        .fontColor(ThemeColors.textMuted)
      Text(this.value)
        .fontSize(ThemeFont.rowValue)
        .fontColor(this.valueColor)
        .fontFeature(this.tnum ? "'tnum' 1" : 'normal')
        .wordBreak(this.wrapWord ? WordBreak.BREAK_WORD : WordBreak.NORMAL)
        .textAlign(TextAlign.End)
        .layoutWeight(1)
    }
    .width('100%')
    .constraintSize({ minHeight: ThemeSpacing.rowMinHeight - 4 })
    .padding({ left: 16, right: 16, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Top)
  }
}

@Component
struct DetailCopyKvRow {
  @Prop rowId: string = '';
  @Prop label: string = '';
  @Prop value: string = '';
  @Prop valueColor: Resource = ThemeColors.textSecondary;
  @Prop tnum: boolean = false;
  @Prop wrapWord: boolean = false;
  onCopy: (label: string, value: string) => void = (): void => {};

  build() {
    Row({ space: 14 }) {
      Text(this.label)
        .fontSize(ThemeFont.rowValue)
        .fontColor(ThemeColors.textMuted)
      Row({ space: 6 }) {
        Text(this.value)
          .fontSize(ThemeFont.rowValue)
          .fontColor(this.valueColor)
          .fontFeature(this.tnum ? "'tnum' 1" : 'normal')
          .wordBreak(this.wrapWord ? WordBreak.BREAK_WORD : WordBreak.NORMAL)
          .textAlign(TextAlign.End)
          .layoutWeight(1)
        SymbolGlyph($r('sys.symbol.square_and_square'))
          .fontSize(13)
          .fontColor([ThemeColors.textMuted])
          .opacity(0.7)
      }
      .layoutWeight(1)
      .alignItems(VerticalAlign.Center)
    }
    .id(this.rowId)
    .width('100%')
    .constraintSize({ minHeight: ThemeSpacing.rowMinHeight - 4 })
    .padding({ left: 16, right: 16, top: 10, bottom: 10 })
    .alignItems(VerticalAlign.Top)
    .hoverEffect(HoverEffect.Highlight)
    .accessibilityText(`复制${this.label}`)
    .onClick((): void => {
      this.onCopy(this.label, this.value);
    })
  }
}

@Component
export struct ConnectionDetailSheet {
  @Prop connection: ConnectionRecord | undefined = undefined;
  @Prop nowMs: number = 0;
  @Prop busy: boolean = false;

  onCopy: (label: string, value: string) => void = (): void => {};
  onCloseConnection: (id: string) => void = (): void => {};

  private durationMs(c: ConnectionRecord): number {
    const endMs = c.closedAtMs !== null ? c.closedAtMs : this.nowMs;
    return endMs > c.createdAtMs ? endMs - c.createdAtMs : 0;
  }

  build() {
    Scroll() {
      Column({ space: 12 }) {
        if (this.connection !== undefined) {
          Column() {
            DetailKvRow({
              label: '状态',
              value: isConnectionActive(this.connection) ? '活跃' : '已关闭',
              valueColor: isConnectionActive(this.connection) ? ThemeColors.statusOk : ThemeColors.textMuted
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            DetailKvRow({
              label: '建立时间',
              value: `${formatClockTime(this.connection.createdAtMs, true)} · ${formatConnectionDuration(this.durationMs(this.connection))}`,
              valueColor: ThemeColors.textSecondary,
              tnum: true
            })
            if (this.connection.closedAtMs !== null) {
              Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
              DetailKvRow({
                label: '关闭时间',
                value: formatClockTime(this.connection.closedAtMs, true),
                valueColor: ThemeColors.textSecondary,
                tnum: true
              })
            }
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            DetailKvRow({
              label: '累计流量',
              value: `↑ ${formatCompactBytes(this.connection.uploadBytes)} · ↓ ${formatCompactBytes(this.connection.downloadBytes)}`,
              valueColor: ThemeColors.textSecondary,
              tnum: true
            })
            if (isConnectionActive(this.connection)) {
              Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
              DetailKvRow({
                label: '实时速率',
                value: `↑ ${formatCompactBytes(this.connection.uploadRate)}/s · ↓ ${formatCompactBytes(this.connection.downloadRate)}/s`,
                valueColor: ThemeColors.textSecondary,
                tnum: true
              })
            }
          }
          .width('100%')
          .backgroundColor(ThemeColors.bgCard)
          .borderRadius(ThemeRadius.card)

          Column() {
            if (hasDistinctDomain(this.connection)) {
              DetailCopyKvRow({
                rowId: 'conn-detail-copy-domain',
                label: '域名',
                value: this.connection.domain.trim(),
                valueColor: ThemeColors.textPrimary,
                onCopy: (label: string, value: string): void => {
                  this.onCopy(label, value);
                }
              })
              Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            }
            DetailCopyKvRow({
              rowId: 'conn-detail-copy-dest',
              label: '目标地址',
              value: this.connection.destination.trim().length > 0 ? this.connection.destination : '—',
              valueColor: ThemeColors.textSecondary,
              tnum: true,
              onCopy: (label: string, value: string): void => {
                this.onCopy(label, value);
              }
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            DetailKvRow({
              label: '来源地址',
              value: this.connection.source.trim().length > 0 ? this.connection.source : '—',
              valueColor: ThemeColors.textSecondary,
              tnum: true
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            DetailKvRow({
              label: '传输协议',
              value: formatTransportLabel(this.connection)
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            DetailKvRow({
              label: '入站',
              value: formatInboundLabel(this.connection)
            })
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            if (this.connection.rule.trim().length > 0) {
              DetailCopyKvRow({
                rowId: 'conn-detail-copy-rule',
                label: '命中规则',
                value: this.connection.rule.trim(),
                valueColor: ThemeColors.textSecondary,
                wrapWord: true,
                onCopy: (label: string, value: string): void => {
                  this.onCopy(label, value);
                }
              })
            } else {
              DetailKvRow({
                label: '命中规则',
                value: '—'
              })
            }
            Divider().strokeWidth('1px').color(ThemeColors.divider).margin({ left: 16 })
            DetailKvRow({
              label: '出站链',
              value: formatConnectionChain(this.connection.chain, this.connection.outbound),
              valueColor: ThemeColors.textSecondary,
              wrapWord: true
            })
          }
          .width('100%')
          .backgroundColor(ThemeColors.bgCard)
          .borderRadius(ThemeRadius.card)

          if (isConnectionActive(this.connection)) {
            Button('断开此连接', {
              type: ButtonType.Capsule,
              role: ButtonRole.ERROR,
              buttonStyle: ButtonStyleMode.NORMAL
            })
              .id('conn-detail-close-btn')
              .width('100%')
              .height(ThemeSpacing.touchMinHeight)
              .fontSize(ThemeFont.button)
              .fontWeight(FontWeight.Medium)
              .enabled(!this.busy)
              .onClick((): void => {
                if (this.connection !== undefined) {
                  this.onCloseConnection(this.connection.id);
                }
              })
          }
        }
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 4, bottom: 20 })
    }
    .width('100%')
    .constraintSize({ maxHeight: '78%' })
    .scrollBar(BarState.Off)
    .align(Alignment.Top)
  }
}
