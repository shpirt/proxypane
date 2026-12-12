import { FeedbackLine } from './FeedbackLine';
import { SubscriptionPaste } from '../control/SubscriptionPaste';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct AddProfileSheet {
  @Prop subName: string = '';
  @Prop subUrl: string = '';
  @Prop profileBusy: boolean = false;
  @Prop errorText: string = '';
  @Prop sheetGen: number = 0;
  private readonly paste: SubscriptionPaste = new SubscriptionPaste();
  onNameChange: (value: string) => void = (): void => {};
  onUrlChange: (value: string) => void = (): void => {};
  onSubmitSubscription: () => void = (): void => {};
  onError: (message: string) => void = (): void => {};

  aboutToDisappear(): void {
    this.paste.invalidate();
  }

  build() {
    Column({ space: 14 }) {
      Column() {
        Column({ space: 8 }) {
          Text('订阅链接')
            .fontSize(ThemeFont.caption)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.textMuted)
            .width('100%')

          Row({ space: 8 }) {
            TextInput({ placeholder: 'https://...', text: this.subUrl })
              .id('sheet-sub-url-input')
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
                  (): boolean => gen === this.sheetGen,
                  (text: string): void => this.onUrlChange(text),
                  (message: string): void => this.onError(message));
              })
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)

          FeedbackLine({ errorId: 'add-sheet-error', message: this.errorText, hint: '支持 sing-box JSON 订阅链接' })
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 14, bottom: 6 })

        Divider()
          .strokeWidth('1px')
          .color(ThemeColors.divider)
          .margin({ left: 16 })

        Column({ space: 8 }) {
          Text('名称（选填）')
            .fontSize(ThemeFont.caption)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.textMuted)
            .width('100%')

          TextInput({ placeholder: '留空则自动识别', text: this.subName })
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

      Button(this.profileBusy ? '正在添加…' : '添加订阅')
        .id('sheet-add-sub-btn')
        .width('100%')
        .height(ThemeSpacing.touchMinHeight)
        .borderRadius(ThemeRadius.pill)
        .fontSize(ThemeFont.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.onAccent)
        .backgroundColor(ThemeColors.accentFill)
        .enabled(!this.profileBusy)
        .onClick((): void => {
          this.onSubmitSubscription();
        })
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
