import { FeedbackLine } from './FeedbackLine';
import { SubscriptionPaste } from '../control/SubscriptionPaste';
import { ProfileMeta } from '@proxypane/profile-store';
import { ThemeColors, ThemeFont, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

@Component
export struct EditProfileSheet {
  @Prop profile: ProfileMeta | undefined = undefined;
  @Prop draftName: string = '';
  @Prop draftUrl: string = '';
  @Prop busy: boolean = false;
  @Prop sheetGen: number = 0;
  private readonly paste: SubscriptionPaste = new SubscriptionPaste();
  onNameChange: (value: string) => void = (): void => {};
  onUrlChange: (value: string) => void = (): void => {};
  onSave: () => void = (): void => {};
  onError: (message: string) => void = (): void => {};

  aboutToDisappear(): void {
    this.paste.invalidate();
  }

  private urlPlaceholder(): string {
    if (this.profile?.status === 'url_unreadable') {
      return '原链接不可读，请输入 https://...';
    }
    return '留空保留原链接';
  }

  build() {
    Column({ space: 14 }) {
      Column() {
        Column({ space: 8 }) {
          Text('配置名称')
            .fontSize(ThemeFont.caption)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.textMuted)
            .width('100%')

          TextInput({ placeholder: '配置名称', text: this.draftName })
            .id('edit-prof-name-input')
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

        if (this.profile?.source === 'subscription') {
          Divider()
            .strokeWidth('1px')
            .color(ThemeColors.divider)
            .margin({ left: 16 })

          Column({ space: 8 }) {
            Text(this.profile.status === 'url_unreadable' ? '新订阅链接（必填）' : '订阅链接')
              .fontSize(ThemeFont.caption)
              .fontWeight(FontWeight.Medium)
              .fontColor(ThemeColors.textMuted)
              .width('100%')

            Row({ space: 8 }) {
              TextInput({ placeholder: this.urlPlaceholder(), text: this.draftUrl })
                .id('edit-prof-url-input')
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
                .id('edit-prof-paste-btn')
                .height(ThemeSpacing.touchMinHeight)
                .backgroundColor(ThemeColors.tileSelectedBg)
                .fontColor(ThemeColors.accentText)
                .iconColor(ThemeColors.accentText)
                .enabled(!this.busy)
                .onClick((_event: ClickEvent, result: PasteButtonOnClickResult): void => {
                  const gen = this.sheetGen;
                  const target = this.profile?.id;
                  this.paste.read(result === PasteButtonOnClickResult.SUCCESS,
                    (): boolean => gen === this.sheetGen && target === this.profile?.id,
                    (text: string): void => this.onUrlChange(text),
                    (message: string): void => this.onError(message));
                })
            }
            .width('100%')
            .alignItems(VerticalAlign.Center)
          }
          .width('100%')
          .padding({ left: 16, right: 16, top: 14, bottom: 14 })
        }
      }
      .width('100%')
      .backgroundColor(ThemeColors.bgCard)
      .borderRadius(ThemeRadius.card)

      if (this.profile?.source === 'file') {
        FeedbackLine({ errorId: 'edit-sheet-error', message: '', hint: '修改名称不会更改本地文件' })
      }

      Button(this.busy ? '正在保存…' : '保存')
        .id('edit-prof-save-btn')
        .width('100%')
        .height(ThemeSpacing.touchMinHeight)
        .borderRadius(ThemeRadius.pill)
        .fontSize(ThemeFont.button)
        .fontWeight(FontWeight.Medium)
        .fontColor(ThemeColors.onAccent)
        .backgroundColor(ThemeColors.accentFill)
        .enabled(!this.busy)
        .onClick((): void => {
          this.onSave();
        })
    }
    .width('100%')
    .padding({ left: 16, right: 16, top: 4, bottom: 20 })
  }
}
