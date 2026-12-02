import { DnsStrategy } from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

interface DnsOption {
  id: DnsStrategy;
  label: string;
  hint: string;
  viewId: string;
}

const DNS_OPTIONS: DnsOption[] = [
  { id: 'profile', label: '默认（跟随配置）', hint: '按当前配置文件中的规则解析域名', viewId: 'dns-profile-btn' },
  { id: 'prefer_ipv4', label: '优先 IPv4', hint: '同时支持双栈时优先连接 IPv4 地址', viewId: 'dns-prefer4-btn' },
  { id: 'ipv4_only', label: '仅 IPv4', hint: '只解析并使用 IPv4 地址', viewId: 'dns-ipv4-btn' },
  { id: 'prefer_ipv6', label: '优先 IPv6', hint: '同时支持双栈时优先连接 IPv6 地址', viewId: 'dns-prefer6-btn' },
  { id: 'ipv6_only', label: '仅 IPv6', hint: '只解析并使用 IPv6 地址', viewId: 'dns-ipv6-btn' }
];

@Component
export struct DnsStrategySheet {
  @Prop dnsStrategy: DnsStrategy = 'profile';
  @Prop isConnected: boolean = false;
  @Prop busy: boolean = false;
  onSelect: (strategy: DnsStrategy) => void = (): void => {};

  build() {
    Column({ space: 12 }) {
      Column() {
        ForEach(DNS_OPTIONS, (opt: DnsOption, index: number): void => {
          if (index > 0) {
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })
          }
          Row({ space: 10 }) {
            Column({ space: 2 }) {
              Text(opt.label)
                .fontSize(ThemeFont.rowLabel)
                .fontWeight(this.dnsStrategy === opt.id ? FontWeight.Medium : FontWeight.Regular)
                .fontColor(ThemeColors.textPrimary)
              Text(opt.hint)
                .fontSize(ThemeFont.caption)
                .fontColor(ThemeColors.textMuted)
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start)

            if (this.dnsStrategy === opt.id) {
              SymbolGlyph($r('sys.symbol.checkmark'))
                .fontSize(18)
                .fontColor([ThemeColors.accentText])
            }
          }
          .id(opt.viewId)
          .width('100%')
          .constraintSize({ minHeight: ThemeSpacing.rowMinHeight })
          .padding({ left: 16, right: 16, top: 10, bottom: 10 })
          .enabled(!this.busy)
          .onClick((): void => {
            this.onSelect(opt.id);
          })
        }, (opt: DnsOption): string => `${opt.id}:${this.dnsStrategy === opt.id}`)
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)

      if (this.isConnected) {
        Text('修改 DNS 解析策略后将短暂重连以生效')
          .fontSize(ThemeFont.caption)
          .fontColor(ThemeColors.textMuted)
          .width('100%')
          .padding({ left: 4, right: 4 })
      }
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
