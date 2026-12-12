import { ThemeColors, ThemeFont, ThemeMotion, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

/** The parent keeps the action, menu anchor and accessibility semantics. */
@Component
export struct ToolbarAction {
  @Prop icon: Resource | undefined = undefined;
  @Prop label: string = '';
  @Prop selected: boolean = false;
  @Prop primary: boolean = false;
  @Prop compact: boolean = false;
  @Prop iconSize: number = 18;
  @Prop angle: number = 0;
  @State private hovered: boolean = false;
  @State private pressed: boolean = false;

  private ink(): Resource {
    if (this.selected) return ThemeColors.accentText;
    return this.primary ? ThemeColors.onAccent : ThemeColors.textPrimary;
  }

  private surface(): Resource {
    if (this.selected) return ThemeColors.tileSelectedBg;
    if (this.primary) return ThemeColors.accentFill;
    return this.hovered ? ThemeColors.hoverAction : ThemeColors.circleBtnBg;
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Row({ space: 6 }) {
        if (this.icon) {
          SymbolGlyph(this.icon)
            .fontSize(this.iconSize)
            .fontColor([this.ink()])
            .rotate({ angle: this.angle })
        }
        if (this.label) {
          Text(this.label)
            .fontSize(this.compact ? 13 : ThemeFont.rowValue)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.ink())
            .maxLines(1)
        }
      }
      .width(this.label ? undefined : 38)
      .height(this.label ? 40 : 38)
      .padding({ left: this.label ? (this.compact ? 7 : 13) : 0, right: this.label ? (this.compact ? 7 : 13) : 0 })
      .justifyContent(FlexAlign.Center)
      .borderRadius(ThemeRadius.pill)
      .borderWidth(1)
      .borderColor(this.selected ? ThemeColors.accentText : Color.Transparent)
      .backgroundColor(this.surface())
      .colorBlend(this.pressed || (this.hovered && (this.selected || this.primary)) ?
        ThemeColors.pressOverlay : Color.Transparent)
      .animation(ThemeMotion.colorFast())
    }
    .height(ThemeSpacing.touchMinHeight)
    .constraintSize({ minWidth: ThemeSpacing.touchMinHeight })
    .hoverEffect(HoverEffect.None)
    .onHover((over: boolean): void => { this.hovered = over; })
    .onTouch((event: TouchEvent): void => {
      if (event.type !== TouchType.Move) {
        this.pressed = event.type === TouchType.Down;
      }
    })
  }
}
