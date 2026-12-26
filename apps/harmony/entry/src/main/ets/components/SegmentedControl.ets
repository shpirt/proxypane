import { ThemeColors, ThemeFont, ThemeMotion, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

export interface SegmentOption {
  id: string;
  label: string;
  disabled?: boolean;
}

/** Equal-width options. The page owns selection, including asynchronous or rejected changes. */
@ComponentV2
export struct SegmentedControl {
  @Require @Param options: SegmentOption[];
  @Require @Param selected: number;
  @Param onCard: boolean = false;
  @Param showTrack: boolean = true;
  @Event onSelect: (index: number) => void = (): void => {};

  build() {
    Stack({ alignContent: Alignment.Start }) {
      if (this.selected >= 0 && this.selected < this.options.length) {
        Row()
          .width((100 / this.options.length) + '%')
          .height(this.onCard ? ThemeSpacing.touchMinHeight : 38)
          .borderRadius(ThemeRadius.pill)
          .backgroundColor(ThemeColors.bgCard)
          .shadow({ radius: 3, color: '#12000000', offsetX: 0, offsetY: 1 })
          .translate({ x: (this.selected * 100) + '%' })
          .animation({ curve: ThemeMotion.springSnappy() })
      }
      Row() {
        ForEach(this.options, (option: SegmentOption, index: number) => {
          Button({ stateEffect: false }) {
            Text(this.options[index].label)
              .maxFontSize(this.onCard ? ThemeFont.rowValue : ThemeFont.body)
              .fontWeight(this.selected === index ? FontWeight.Medium : FontWeight.Regular)
              .fontColor(this.selected === index ? ThemeColors.accentText : ThemeColors.textSecondary)
              .fontFeature("'tnum' 1")
              .minFontSize(11)
              .textOverflow({ overflow: TextOverflow.Ellipsis })
              .maxLines(1)
              .animation(ThemeMotion.colorFast())
          }
          .id(option.id)
          .enabled(!this.options[index].disabled)
          .accessibilityText(this.options[index].label)
          .accessibilitySelected(this.selected === index)
          .backgroundColor(Color.Transparent)
          .height(ThemeSpacing.touchMinHeight)
          .padding({ left: 2, right: 2 })
          .layoutWeight(1)
          .onClick((): void => {
            if (this.selected !== index) {
              this.onSelect(index);
            }
          })
        }, (option: SegmentOption): string => option.id)
      }
      .width('100%')
    }
    .width('100%')
    .padding({ left: 3, right: 3, top: this.onCard ? 3 : 0, bottom: this.onCard ? 3 : 0 })
    .backgroundColor(this.showTrack ? (this.onCard ? ThemeColors.bgSub : ThemeColors.circleBtnBg) : Color.Transparent)
    .borderRadius(ThemeRadius.pill)
  }
}
