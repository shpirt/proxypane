import { tr } from '@proxypane/contract';
import { common } from '@kit.AbilityKit';
import { UtilityHeader } from './UtilityHeader';
import { pageSidePadding, ThemeColors, ThemeFont, ThemeRadius } from '../theme/ThemeTokens';

const SOURCE_URL = 'https://github.com/shpirt/proxypane';

interface AboutItem {
  title: string;
  desc: string;
}

function aboutItems(): AboutItem[] {
  return [
    {
      title: tr('about_this_app'),
      desc: tr('about_description')
    },
    {
      title: tr('data_and_privacy'),
      desc: tr('privacy_description')
    },
    {
      title: tr('open_source_license'),
      desc: tr('license_description')
    }
  ];
}

@ComponentV2
export struct AboutPage {
  @Param widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Event onBack: () => void = (): void => {};
  @Param versionLabel: string = '';
  @Param coreLabel: string = '';

  build() {
    Column() {
      UtilityHeader({ page: 'about', widthBp: this.widthBp, onBack: this.onBack }) {}
      Scroll() {
        Column() {
          Column({ space: 10 }) {
            Image($r('app.media.app_icon'))
              .width(60)
              .height(60)
              .objectFit(ImageFit.Contain)
              .accessibilityText(tr('proxypane_app_icon'))

            Text('ProxyPane')
              .fontSize(ThemeFont.heroTitle)
              .fontWeight(FontWeight.Bold)
              .fontColor(ThemeColors.textPrimary)

            Text(this.versionLabel ? tr('app_version', [this.versionLabel]) : tr('version_unknown'))
              .id('about-app-version')
              .copyOption(CopyOptions.LocalDevice)
              .fontSize(ThemeFont.body)
              .fontColor(ThemeColors.textMuted)
          }
          .width('100%')
          .padding({ top: 20, bottom: 24 })
          .alignItems(HorizontalAlign.Center)

          Column() {
            ForEach(aboutItems(), (item: AboutItem, index: number): void => {
              if (index > 0) {
                Divider()
                  .strokeWidth('1px')
                  .color(ThemeColors.divider)
                  .margin({ left: 16 })
              }
              Column({ space: 4 }) {
                Text(item.title)
                  .fontSize(14.5)
                  .fontWeight(FontWeight.Medium)
                  .fontColor(ThemeColors.textPrimary)
                Text(item.desc)
                  .fontSize(ThemeFont.alert)
                  .fontColor(ThemeColors.textMuted)
                  .lineHeight(19)
              }
              .width('100%')
              .padding({ left: 16, right: 16, top: 14, bottom: 14 })
              .alignItems(HorizontalAlign.Start)
            }, (item: AboutItem): string => item.title)
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })
            Column({ space: 4 }) {
              Text(tr('proxy_core'))
                .fontSize(14.5)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.textPrimary)
              Text(this.coreLabel || tr('core_information_unavailable'))
                .id('about-core-version')
                .copyOption(CopyOptions.LocalDevice)
                .fontSize(ThemeFont.alert)
                .fontColor(ThemeColors.textMuted)
                .lineHeight(19)
            }
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 16, right: 16, top: 14, bottom: 14 })
            .width('100%')
            Divider()
              .strokeWidth('1px')
              .color(ThemeColors.divider)
              .margin({ left: 16 })
            Column({ space: 4 }) {
              Text(tr('source_code'))
                .fontSize(14.5)
                .fontWeight(FontWeight.Medium)
                .fontColor(ThemeColors.textPrimary)
              Text(SOURCE_URL)
                .fontSize(ThemeFont.alert)
                .fontColor(ThemeColors.accentText)
                .lineHeight(19)
                .focusable(true)
                .accessibilityRole(AccessibilityRoleType.HYPERLINK)
                .accessibilityText(tr('view_source_on_github'))
                .onClick(async () => {
                  try {
                    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
                    await context.openLink(SOURCE_URL);
                  } catch (_) {
                    this.getUIContext().getPromptAction().showToast({ message: tr('source_link_failed') });
                  }
                })
            }
            .alignItems(HorizontalAlign.Start)
            .padding({ left: 16, right: 16, top: 14, bottom: 14 })
            .width('100%')
          }
          .id('about-card')
          .width('100%')
          .constraintSize({ maxWidth: 680 })
          .backgroundColor(ThemeColors.bgCard)
          .borderRadius(ThemeRadius.card)
        }
        .width('100%')
        .padding({ left: pageSidePadding(this.widthBp), right: pageSidePadding(this.widthBp), bottom: 24 })
        .alignItems(HorizontalAlign.Center)
      }
      .align(Alignment.Top)
      .width('100%')
      .layoutWeight(1)
    }
    .width('100%')
    .height('100%')
    .backgroundColor(ThemeColors.bgCanvas)
  }
}
