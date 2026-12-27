import { tr } from '@proxypane/contract';
import { UpdateDelay } from './UpdateDelay';
import { ToolbarAction } from './ToolbarAction';
import { isMediumOrLarger, pageSidePadding, standardContentMaxWidth, ThemeColors, ThemeSpacing } from '../theme/ThemeTokens';

@ComponentV2
export struct UtilityHeader {
  @Require @Param page: string;
  @Require @Param widthBp: WidthBreakpoint;
  @Param delayed: boolean = false;
  @Event onBack: () => void = (): void => {};
  @BuilderParam actions: () => void;

  private fullWidth(): boolean {
    return this.page !== 'process_logs';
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
    return this.fullWidth() ? pageSidePadding(this.widthBp) : ThemeSpacing.pageHorizontal;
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
      Row() {
        Text(tr(this.page === 'connections' ? 'connection_title' : this.page))
          .maxFontSize(isMediumOrLarger(this.widthBp) ? 23 : 19)
          .fontWeight(FontWeight.Bold)
          .fontColor(ThemeColors.textPrimary)
          .maxLines(1)
          .minFontSize(15)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .flexShrink(1)
        if (this.delayed) {
          UpdateDelay({ keyPrefix: this.page === 'logs' ? 'logs' : 'conn' })
        }
      }
      .layoutWeight(1)
      if (this.page === 'connections' || this.page === 'process_logs' || this.page === 'logs') {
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
