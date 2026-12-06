import { pasteboard } from '@kit.BasicServicesKit';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct AddProfileSheet {
  @Prop subName: string = '';
  @Prop subUrl: string = '';
  @Prop profileBusy: boolean = false;
  @Prop sessionActive: boolean = false;
  @Prop errorText: string = '';
  @Prop sheetGen: number = 0;
  private alive: boolean = true;
  private pasteSeq: number = 0;
  onNameChange: (value: string) => void = (): void => {};
  onUrlChange: (value: string) => void = (): void => {};
  onSubmitSubscription: () => void = (): void => {};
  onError: (message: string) => void = (): void => {};

  aboutToAppear(): void {
    this.alive = true;
  }

  aboutToDisappear(): void {
    this.alive = false;
    this.pasteSeq += 1;
  }

  build() {
    Column({ space: 14 }) {
      if (this.errorText.length > 0) {
        Text(this.errorText)
          .id('add-sheet-error')
          .fontSize(ThemeFont.alert)
          .fontColor(ThemeColors.statusError)
          .backgroundColor(ThemeColors.alertRedBg)
          .padding(12)
          .borderRadius(ThemeRadius.control)
          .width('100%')
      }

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
                if (result === PasteButtonOnClickResult.SUCCESS) {
                  const seq = ++this.pasteSeq;
                  const gen = this.sheetGen;
                  pasteboard.getSystemPasteboard().getData().then((data: pasteboard.PasteData): void => {
                    if (!this.alive || seq !== this.pasteSeq || gen !== this.sheetGen) {
                      return;
                    }
                    const text = data.getPrimaryText().trim();
                    if (text.length > 0) {
                      this.onUrlChange(text);
                      this.onError('');
                    } else {
                      this.onError('剪贴板中没有文本内容');
                    }
                  }).catch((): void => {
                    if (!this.alive || seq !== this.pasteSeq || gen !== this.sheetGen) {
                      return;
                    }
                    this.onError('未能读取剪贴板，请长按输入框手动粘贴');
                  });
                } else {
                  this.onError('未能读取剪贴板，请长按输入框手动粘贴');
                }
              })
          }
          .width('100%')
          .alignItems(VerticalAlign.Center)
        }
        .width('100%')
        .padding({ left: 16, right: 16, top: 14, bottom: 14 })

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

      Text(this.sessionActive ?
        '连接状态下添加订阅将先断开当前连接' :
        '支持 sing-box JSON 订阅链接')
        .fontSize(ThemeFont.caption)
        .fontColor(ThemeColors.textMuted)
        .textAlign(TextAlign.Center)
        .width('100%')
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
