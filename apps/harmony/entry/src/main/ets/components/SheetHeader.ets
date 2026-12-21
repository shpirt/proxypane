import { tr } from '@proxypane/contract';
import { ThemeColors, ThemeSpacing } from '../theme/ThemeTokens';
import { ToolbarAction } from './ToolbarAction';

// Form actions stay above the keyboard and outside the scrolling sheet body.
@ComponentV2
export struct SheetHeader {
  @Require @Param title: string;
  @Require @Param cancelId: string;
  @Param submitId: string = '';
  @Param submitLabel: string = '';
  @Param submitEnabled: boolean = true;
  @Param busy: boolean = false;
  @Event onCancel: () => void = (): void => {};
  @Event onSubmit: () => void = (): void => {};

  @Builder
  private closeButton() {
    Row() {
      ToolbarAction({ icon: $r('sys.symbol.xmark') })
    }
    .id(this.cancelId)
    .focusable(true)
    .accessibilityText(tr('cancel'))
    .onClick((): void => { this.onCancel(); })
  }

  @Builder
  private submitButton() {
    Row() {
      if (this.busy) {
        LoadingProgress().width(22).height(22).color(ThemeColors.accentText)
      } else {
        ToolbarAction({ icon: $r('sys.symbol.checkmark'), primary: true })
      }
    }
    .id(this.submitId)
    .width(ThemeSpacing.touchMinHeight)
    .height(ThemeSpacing.touchMinHeight)
    .justifyContent(FlexAlign.Center)
    .focusable(true)
    .enabled(!this.busy && this.submitEnabled)
    .opacity(this.busy || this.submitEnabled ? 1 : 0.4)
    .accessibilityText(this.submitLabel)
    .bindTips(this.submitLabel)
    .onClick((): void => {
      this.onSubmit();
    })
  }

  build() {
    Row({ space: 12 }) {
      if (this.submitId.length > 0) {
        this.closeButton()
      }
      Text(this.title)
        .id('sheet-title')
        // The native sheet title slot cannot grow to fit a second scaled line.
        .minFontSize(12)
        .maxFontSize(18)
        .fontWeight(FontWeight.Bold)
        .fontColor(ThemeColors.textPrimary)
        .textAlign(this.submitId.length > 0 ? TextAlign.Center : TextAlign.Start)
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .layoutWeight(1)
      if (this.submitId.length > 0) {
        this.submitButton()
      } else {
        this.closeButton()
      }
    }
    .width('100%')
    .padding({ left: this.submitId.length > 0 ? 13 : 16, right: 13, top: 10, bottom: 6 })
  }
}
