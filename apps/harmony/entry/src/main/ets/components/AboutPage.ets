import { common } from '@kit.AbilityKit';
import { standardContentMaxWidth, ThemeColors, ThemeFont, ThemeRadius } from '../theme/ThemeTokens';

const SOURCE_URL = 'https://github.com/shpirt/proxypane';

interface AboutItem {
  title: string;
  desc: string;
}

const ABOUT_ITEMS: AboutItem[] = [
  {
    title: '应用性质',
    desc: '独立开源客户端，与上游内核项目无官方关联或背书，不提供任何内置节点或付费代理服务。'
  },
  {
    title: '数据与隐私',
    desc: '订阅链接与配置文件仅加密保存在本机，导出诊断默认脱敏。'
  },
  {
    title: '运行说明',
    desc: '仅在连接开启期间接管网络；若后台被系统回收，重开应用不会自动连接。'
  },
  {
    title: '开源许可',
    desc: 'GNU GPL-3.0-or-later，随发布包提供第三方组件清单（SPDX SBOM）与对应源码。'
  }
];

@Component
export struct AboutPage {
  @Prop widthBp: WidthBreakpoint = WidthBreakpoint.WIDTH_SM;
  @Prop versionName: string = '';
  @Prop coreLabel: string = '';

  build() {
    Scroll() {
      Column() {
      Column() {
        Column({ space: 10 }) {
          Image($r('app.media.app_icon'))
            .width(60)
            .height(60)
            .objectFit(ImageFit.Contain)
            .accessibilityText('ProxyPane 应用图标')

          Text('ProxyPane')
            .fontSize(ThemeFont.heroTitle)
            .fontWeight(FontWeight.Bold)
            .fontColor(ThemeColors.textPrimary)

          Text(this.versionName ? `版本 ${this.versionName}` : '版本未知')
            .fontSize(ThemeFont.body)
            .fontColor(ThemeColors.textMuted)
        }
        .width('100%')
        .padding({ top: 20, bottom: 24 })
        .alignItems(HorizontalAlign.Center)

        Column() {
          ForEach(ABOUT_ITEMS, (item: AboutItem, index: number): void => {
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
            Text('代理内核')
              .fontSize(14.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(ThemeColors.textPrimary)
            Text(this.coreLabel || '内核信息不可用')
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
            Text('项目源码')
              .fontSize(14.5)
              .fontWeight(FontWeight.Medium)
              .fontColor(ThemeColors.textPrimary)
            Text(SOURCE_URL)
              .fontSize(ThemeFont.alert)
              .fontColor(ThemeColors.textMuted)
              .lineHeight(19)
              .focusable(true)
              .accessibilityRole(AccessibilityRoleType.HYPERLINK)
              .accessibilityText('在 GitHub 查看项目源码')
              .onClick(async () => {
                try {
                  const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
                  await context.openLink(SOURCE_URL);
                } catch (_) {
                  this.getUIContext().getPromptAction().showToast({ message: '无法打开项目源码链接' });
                }
              })
          }
          .alignItems(HorizontalAlign.Start)
          .padding({ left: 16, right: 16, top: 14, bottom: 14 })
          .width('100%')
        }
        .id('about-card')
        .width('100%')
        .backgroundColor(ThemeColors.bgCard)
        .borderRadius(ThemeRadius.card)
      }
      .width('100%')
      .constraintSize({ maxWidth: standardContentMaxWidth(this.widthBp) })
      }
      .width('100%')
      .padding({ left: 16, right: 16, top: 8, bottom: 24 })
      .alignItems(HorizontalAlign.Center)
    }
    .align(Alignment.Top)
    .width('100%')
    .height('100%')
    .backgroundColor(ThemeColors.bgCanvas)
  }
}
