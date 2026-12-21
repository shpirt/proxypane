import { tr, DnsStrategy } from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

interface DnsOption {
  id: DnsStrategy;
  label: string;
  hint: string;
  viewId: string;
}

function dnsOptions(): DnsOption[] {
  return [
    { id: 'profile', label: tr('default_use_profile'), hint: tr('dns_profile_hint'), viewId: 'dns-profile-btn' },
    { id: 'prefer_ipv4', label: tr('prefer_ipv4'), hint: tr('ipv4_first_hint'), viewId: 'dns-prefer4-btn' },
    { id: 'ipv4_only', label: tr('ipv4_only'), hint: tr('ipv4_only_hint'), viewId: 'dns-ipv4-btn' },
    { id: 'prefer_ipv6', label: tr('prefer_ipv6'), hint: tr('ipv6_first_hint'), viewId: 'dns-prefer6-btn' },
    { id: 'ipv6_only', label: tr('ipv6_only'), hint: tr('ipv6_only_hint'), viewId: 'dns-ipv6-btn' }
  ];
}

@ComponentV2
export struct DnsStrategySheet {
  @Param dnsStrategy: DnsStrategy = 'profile';
  @Param isConnected: boolean = false;
  @Param busy: boolean = false;
  @Event onSelect: (strategy: DnsStrategy) => void = (): void => {};

  build() {
    Column({ space: 12 }) {
      Column() {
        ForEach(dnsOptions(), (opt: DnsOption, index: number): void => {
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
        Text(tr('dns_reconnect_hint'))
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
