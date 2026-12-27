import { tr } from '@proxypane/contract';
import { ThemeColors, ThemeFont, ThemeMotion, ThemeRadius, ThemeSpacing } from '../theme/ThemeTokens';

/** The parent keeps the action, menu anchor and accessibility semantics. */
@ComponentV2
export struct ToolbarAction {
  @Param icon: Resource | undefined = undefined;
  @Param label: string = '';
  @Param selected: boolean = false;
  @Param primary: boolean = false;
  @Param iconSize: number = 18;
  @Param angle: number = 0;
  @Local private hovered: boolean = false;
  @Local private pressed: boolean = false;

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
            .fontSize(ThemeFont.rowValue)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.ink())
            .maxLines(1)
        }
      }
      .width(this.label ? undefined : 38)
      .height(this.label ? 40 : 38)
      .padding({ left: this.label ? 13 : 0, right: this.label ? 13 : 0 })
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

@ComponentV2
export struct RefreshAction {
  @Require @Param buttonId: string;
  @Require @Param available: boolean;
  @Require @Param paused: boolean;
  @Event onToggle: () => void = (): void => {};

  build() {
    Row() {
      ToolbarAction({
        icon: this.paused || !this.available ? $r('sys.symbol.play') : $r('sys.symbol.pause'),
        iconSize: 16,
        selected: this.available && this.paused
      })
    }
    .id(this.buttonId)
    .width(44).height(44).justifyContent(FlexAlign.Center)
    .enabled(this.available)
    .opacity(this.available ? 1 : 0.45)
    .focusable(true)
    .accessibilityRole(AccessibilityRoleType.BUTTON)
    .accessibilitySelected(this.available && this.paused)
    .accessibilityText(tr(this.paused || !this.available ? 'resume_updates' : 'pause_updates'))
    .bindTips(tr(this.paused || !this.available ? 'resume_updates' : 'pause_updates'))
    .onClick((): void => { this.onToggle(); })
  }
}
