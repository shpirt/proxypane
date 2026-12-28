import { tr } from '@proxypane/contract';
import { FeedbackLine } from './FeedbackLine';
import { SubscriptionPaste } from '../control/SubscriptionPaste';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@ComponentV2
export struct AddProfileSheet {
  @Param subName: string = '';
  @Param subUrl: string = '';
  @Param error: string = '';
  @Param profileBusy: boolean = false;
  @Param sheetGen: number = 0;
  @Event isCurrentDraft: (generation: number) => boolean = (): boolean => false;
  private readonly paste: SubscriptionPaste = new SubscriptionPaste();
  @Event onNameChange: (value: string) => void = (): void => {};
  @Event onUrlFocus: () => void = (): void => {};
  @Event onUrlChange: (value: string) => void = (): void => {};
  @Event onError: (message: string) => void = (): void => {};

  aboutToDisappear(): void {
    this.paste.invalidate();
  }

  build() {
    Column() {
      Column() {
        Column() {
          FeedbackLine({
            errorId: 'add-sheet-error', message: this.error, hint: tr('subscription_url_sing_box_json')
          })
          Row({ space: 8 }) {
            TextInput({ placeholder: 'https://...', text: this.subUrl })
              .id('sheet-sub-url-input')
              .onFocus((): void => { this.onUrlFocus(); })
              .layoutWeight(1)
              .height(ThemeSpacing.touchMinHeight)
              .backgroundColor(ThemeColors.bgSub)
              .fontColor(ThemeColors.textPrimary)
              .placeholderColor(ThemeColors.textMuted)
              .borderRadius(ThemeRadius.control)
              .padding({ left: 14, right: 14 })
              .onChange((value: string): void => {
                this.paste.invalidate();
                this.onUrlChange(value);
              })

            PasteButton({
              icon: PasteIconStyle.LINES,
              text: PasteDescription.PASTE,
              buttonType: ButtonType.Capsule
            })
              .id('sheet-paste-btn')
              .height(ThemeSpacing.touchMinHeight)
              .backgroundColor(ThemeColors.tileSelectedBg)
              .fontColor(ThemeColors.accentText)
              .iconColor(ThemeColors.accentText)
              .enabled(!this.profileBusy)
              .onClick((_event: ClickEvent, result: PasteButtonOnClickResult): void => {
                const gen = this.sheetGen;
                this.paste.read(result === PasteButtonOnClickResult.SUCCESS,
                  (): boolean => this.isCurrentDraft(gen),
                  (text: string): void => this.onUrlChange(text),
                  (message: string): void => this.onError(message));
              })
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 4, bottom: 14 })

        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)
          .margin({ left: 16 })

        Column({ space: 8 }) {
          Text(tr('name_optional'))
            .fontSize(ThemeFont.caption)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.textMuted)
            .width('100%')

          TextInput({ placeholder: tr('leave_blank_to_detect_automatically'), text: this.subName })
            .id('sheet-sub-name-input')
            .width('100%')
            .height(ThemeSpacing.touchMinHeight)
            .maxLength(64)
            .backgroundColor(ThemeColors.bgSub)
            .fontColor(ThemeColors.textPrimary)
            .placeholderColor(ThemeColors.textMuted)
            .borderRadius(ThemeRadius.control)
            .padding({ left: 14, right: 14 })
            .onChange((value: string): void => {
              this.onNameChange(value);
            })
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 14, bottom: 14 })
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
