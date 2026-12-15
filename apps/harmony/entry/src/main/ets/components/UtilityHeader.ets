import { tr } from '@proxypane/contract';
import { ToolbarAction } from './ToolbarAction';
import { isMediumOrLarger, standardContentMaxWidth, ThemeColors, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct UtilityHeader {
  @Require @Prop page: string;
  @Require @Prop widthBp: WidthBreakpoint;
  onBack: () => void = (): void => {};
  @BuilderParam actions: () => void;

  private horizontalInset(): number {
    const inset = this.page === 'process_logs' || (this.page === 'logs' && !isMediumOrLarger(this.widthBp));
    return inset ? ThemeSpacing.pageHorizontal : 0;
  }

  build() {
    Row({ space: isMediumOrLarger(this.widthBp) ? 8 : 3 }) {
      Row() {
        ToolbarAction({ icon: $r('sys.symbol.chevron_left') })
      }
      .width(44).height(44).justifyContent(FlexAlign.Center)
      .id(this.page === 'connections' ? 'conn-back-btn' : 'logs-back-btn')
      .focusable(true)
      .accessibilityText(tr('back'))
      .onClick((): void => { this.onBack(); })
      Text(this.page === 'connections' ? tr('connection_title') : (this.page === 'logs' ? tr('logs') : tr('process_logs')))
        .fontSize(isMediumOrLarger(this.widthBp) ? 23 : 19)
        .fontWeight(FontWeight.Bold)
        .fontColor(ThemeColors.textPrimary)
        .maxLines(1)
        .minFontSize(15)
        .layoutWeight(1)
      if (!isMediumOrLarger(this.widthBp) || this.page === 'process_logs') {
        this.actions()
      }
    }
    .width('100%')
    .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
    .padding({
      left: this.horizontalInset(),
      right: this.horizontalInset(),
      top: isMediumOrLarger(this.widthBp) ? 16 : 6, bottom: 12
    })
  }
}
