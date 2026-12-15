import { tr } from '@proxypane/contract';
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
      return tr('url_unreadable_enter_https');
    }
    return tr('leave_blank_to_keep_url');
  }

  build() {
    Column({ space: 14 }) {
      Column() {
        Column({ space: 8 }) {
          Text(tr('profile_name'))
            .fontSize(ThemeFont.caption)
            .fontWeight(FontWeight.Medium)
            .fontColor(ThemeColors.textMuted)
            .width('100%')

          TextInput({ placeholder: tr('profile_name'), text: this.draftName })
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
            Text(this.profile.status === 'url_unreadable' ? tr('new_subscription_url_required') : tr('subscription_url'))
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
        FeedbackLine({ errorId: 'edit-sheet-error', message: '', hint: tr('renaming_leaves_the_local_file_unchanged') })
      }

      Button(this.busy ? tr('saving') : tr('save'))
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
