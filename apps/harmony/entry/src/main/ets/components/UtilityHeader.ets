import { tr } from '@proxypane/contract';
import { ToolbarAction } from './ToolbarAction';
import { isMediumOrLarger, pageSidePadding, standardContentMaxWidth, ThemeColors, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct UtilityHeader {
  @Require @Prop page: string;
  @Require @Prop widthBp: WidthBreakpoint;
  onBack: () => void = (): void => {};
  @BuilderParam actions: () => void;

  private fullWidth(): boolean {
    return this.page !== 'logs' && this.page !== 'process_logs';
  }

  private backButtonId(): string {
    switch (this.page) {
      case 'connections': return 'conn-back-btn';
      case 'about': return 'about-back-btn';
      case 'app_routing': return 'app-proxy-back-btn';
      case 'choose_apps_title': return 'catalog-back-btn';
      default: return 'logs-back-btn';
    }
  }

  private horizontalInset(): number {
    if (this.fullWidth()) return pageSidePadding(this.widthBp);
    const inset = this.page === 'process_logs' || (this.page === 'logs' && !isMediumOrLarger(this.widthBp));
    return inset ? ThemeSpacing.pageHorizontal : 0;
  }

  build() {
    Row({ space: isMediumOrLarger(this.widthBp) ? 8 : 3 }) {
      Row() {
        ToolbarAction({ icon: $r('sys.symbol.chevron_left') })
      }
      .width(44).height(44).justifyContent(FlexAlign.Center)
      .id(this.backButtonId())
      .focusable(true)
      .accessibilityText(tr('back'))
      .onClick((): void => { this.onBack(); })
      Text(tr(this.page === 'connections' ? 'connection_title' : this.page))
        .fontSize(isMediumOrLarger(this.widthBp) ? 23 : 19)
        .fontWeight(FontWeight.Bold)
        .fontColor(ThemeColors.textPrimary)
        .maxLines(1)
        .minFontSize(15)
        .layoutWeight(1)
      if (this.page === 'connections' || this.page === 'process_logs' ||
        (this.page === 'logs' && !isMediumOrLarger(this.widthBp))) {
        this.actions()
      }
    }
    .width('100%')
    .constraintSize({ maxWidth: this.fullWidth() ? '100%' : standardContentMaxWidth(this.widthBp) })
    .padding({
      left: this.horizontalInset(),
      right: this.horizontalInset(),
      top: isMediumOrLarger(this.widthBp) ? 16 : 6, bottom: 12
    })
  }
}
