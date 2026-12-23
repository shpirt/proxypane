import { common, ConfigurationConstant } from '@kit.AbilityKit';
import { curves } from '@kit.ArkUI';
import { tr, StructuredLatency, ThemeMode } from '@proxypane/contract';

/** HarmonyOS 7.0 (API 26) surface, semantic color, radius, spacing, and typography tokens. */
export class ThemeColors {
  static readonly bgCanvas: Resource = $r('app.color.bg_canvas');
  static readonly bgCard: Resource = $r('app.color.bg_card');
  static readonly bgSub: Resource = $r('app.color.bg_sub');
  static readonly textPrimary: Resource = $r('app.color.text_primary');
  static readonly textSecondary: Resource = $r('app.color.text_secondary');
  static readonly textMuted: Resource = $r('app.color.text_muted');
  static readonly accentText: Resource = $r('app.color.accent_text');
  static readonly accentFill: Resource = $r('app.color.accent_fill');
  static readonly onAccent: Resource = $r('app.color.on_accent');
  static readonly statusOk: Resource = $r('app.color.status_ok');
  static readonly statusWarn: Resource = $r('app.color.status_warn');
  static readonly statusError: Resource = $r('app.color.status_error');
  static readonly divider: Resource = $r('app.color.divider');
  static readonly circleBtnBg: Resource = $r('app.color.circle_btn_bg');
  static readonly hoverCard: Resource = $r('app.color.hover_card');
  static readonly hoverEdge: Resource = $r('app.color.hover_edge');
  static readonly hoverAction: Resource = $r('app.color.hover_action');
  static readonly pressOverlay: Resource = $r('app.color.press_overlay');
  static readonly tabbarBg: Resource = $r('app.color.tabbar_bg');
  static readonly alertAmberBg: Resource = $r('app.color.alert_amber_bg');
  static readonly alertRedBg: Resource = $r('app.color.alert_red_bg');
  static readonly tileSelectedBg: Resource = $r('app.color.tile_selected_bg');
  static readonly profileCardSelected: Resource = $r('app.color.profile_card_selected');
  static readonly profileCardIdle: Resource = $r('app.color.profile_card_idle');
  static readonly profileCardIdleWide: Resource = $r('app.color.profile_card_idle_wide');
  static readonly profileCardEdge: Resource = $r('app.color.profile_card_edge');
  static readonly profileCardShadow: Resource = $r('app.color.profile_card_shadow');
  static readonly profileTrackSelected: Resource = $r('app.color.profile_track_selected');
  static readonly profileTrackIdle: Resource = $r('app.color.profile_track_idle');
  static readonly profileQuotaActive: Resource = $r('app.color.profile_quota_active');
  static readonly profileQuotaMuted: Resource = $r('app.color.profile_quota_muted');
  static readonly tileSelectedRing: Resource = $r('app.color.tile_selected_ring');
}

export class ThemeRadius {
  static readonly card: number = 16;
  static readonly pill: number = 999;
  static readonly control: number = 12;
  static readonly tile: number = 12;
  static readonly mark: number = 16;
}

export class ThemeSpacing {
  static readonly pageHorizontal: number = 16;
  static readonly cardGap: number = 12;
  static readonly cardPadding: number = 16;
  static readonly rowMinHeight: number = 52;
  static readonly touchMinHeight: number = 44;
}

export class ThemeFont {
  static readonly appTitle: number = 26;
  static readonly heroTitle: number = 22;
  static readonly emptyTitle: number = 19;
  static readonly trafficRate: number = 16.5;
  static readonly rowLabel: number = 15.5;
  static readonly button: number = 15;
  static readonly rowValue: number = 14;
  static readonly body: number = 13.5;
  static readonly alert: number = 13;
  static readonly caption: number = 12;
  static readonly tabLabel: number = 11;
}

export class ThemeMotion {
  static springSnappy(): ICurve {
    return curves.springMotion(0.30, 0.88);
  }

  static springStandard(): ICurve {
    return curves.springMotion(0.36, 0.90);
  }

  static colorFast(): AnimateParam {
    return { duration: 160, curve: Curve.FastOutSlowIn };
  }

  static fadeFast(): AnimateParam {
    return { duration: 160, curve: Curve.EaseOut };
  }

  static scaleFade(): TransitionEffect {
    return TransitionEffect.OPACITY
      .combine(TransitionEffect.scale({ x: 0.82, y: 0.82 }))
      .animation({ duration: 160, curve: Curve.EaseOut });
  }

  static slideFade(offsetY: number): TransitionEffect {
    return TransitionEffect.OPACITY
      .combine(TransitionEffect.translate({ y: offsetY }))
      .animation({ duration: 180, curve: Curve.EaseOut });
  }
}

export function toApplicationColorMode(themeMode: ThemeMode): ConfigurationConstant.ColorMode {
  if (themeMode === 'dark') {
    return ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
  }
  if (themeMode === 'light') {
    return ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT;
  }
  return ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
}

/** Applies ThemeMode to the application context; returns false if ApplicationContext rejects it. */
export function applyApplicationColorMode(context: common.Context, mode: ThemeMode): boolean {
  try {
    context.getApplicationContext().setColorMode(toApplicationColorMode(mode));
    return true;
  } catch (_error) {
    return false;
  }
}

export function isLargeBreakpoint(widthBp: WidthBreakpoint): boolean {
  return widthBp >= WidthBreakpoint.WIDTH_LG;
}

export function isMediumOrLarger(widthBp: WidthBreakpoint): boolean {
  return widthBp >= WidthBreakpoint.WIDTH_MD;
}

// Full-width page content. Reading surfaces and sheets keep their own width limits.
export function pageSidePadding(widthBp: WidthBreakpoint): number {
  if (isLargeBreakpoint(widthBp)) return 32;
  return isMediumOrLarger(widthBp) ? 24 : ThemeSpacing.pageHorizontal;
}

export function pageCardGap(widthBp: WidthBreakpoint): number {
  return isLargeBreakpoint(widthBp) ? 20 : ThemeSpacing.cardGap;
}

// Continuous lists share the page background on phones and sit in rounded panels on wider screens.
export function panelBackground(widthBp: WidthBreakpoint): Resource {
  return isMediumOrLarger(widthBp) ? ThemeColors.bgCard : ThemeColors.bgCanvas;
}

// Both app lists reserve the remove target even when displaying a read-only profile.
export function appGridThreeColumnWidth(widthBp: WidthBreakpoint, fontScale: number): number {
  const controls = ThemeSpacing.cardPadding + 6 + ThemeSpacing.touchMinHeight + 10;
  const minCard = controls + Math.ceil(244 * Math.max(1, fontScale));
  return 3 * minCard + 2 * pageCardGap(widthBp);
}

export function panelRadius(widthBp: WidthBreakpoint): number {
  return isMediumOrLarger(widthBp) ? ThemeRadius.card : 0;
}

export function panelPadding(widthBp: WidthBreakpoint): Padding {
  const gap = isMediumOrLarger(widthBp) ? ThemeSpacing.pageHorizontal : 0;
  return { left: gap, right: gap, bottom: gap };
}

export function tabBottomPadding(widthBp: WidthBreakpoint): number {
  return isMediumOrLarger(widthBp) ? 100 : 84;
}

export function nodeGridColumnLimit(widthBp: WidthBreakpoint): number {
  if (widthBp >= WidthBreakpoint.WIDTH_LG) {
    return 4;
  }
  if (widthBp >= WidthBreakpoint.WIDTH_MD) {
    return 3;
  }
  return 2;
}

export function standardContentMaxWidth(widthBp: WidthBreakpoint): Length {
  return isMediumOrLarger(widthBp) ? 1060 : '100%';
}

export function headerTopPadding(widthBp: WidthBreakpoint): number {
  return isMediumOrLarger(widthBp) ? 20 : 6;
}

export function headerBottomPadding(widthBp: WidthBreakpoint): number {
  return isMediumOrLarger(widthBp) ? 12 : 8;
}

export function tabHeaderMinHeight(widthBp: WidthBreakpoint): number {
  return ThemeSpacing.touchMinHeight + headerTopPadding(widthBp) + headerBottomPadding(widthBp);
}

export function tabHeaderPadding(widthBp: WidthBreakpoint): Padding {
  return {
    left: pageSidePadding(widthBp) + 2,
    right: pageSidePadding(widthBp),
    top: headerTopPadding(widthBp),
    bottom: headerBottomPadding(widthBp)
  };
}

export function latencyColor(lat: StructuredLatency | undefined): Resource {
  if (!lat) return ThemeColors.textMuted;
  if (lat.status === 'ok' && lat.delayMs !== null) {
    if (lat.delayMs <= 150) {
      return ThemeColors.statusOk;
    }
    if (lat.delayMs <= 350) {
      return ThemeColors.statusWarn;
    }
    return ThemeColors.statusError;
  }
  if (lat.status === 'timeout' || lat.status === 'error') {
    return ThemeColors.statusError;
  }
  return ThemeColors.textMuted;
}

export function formatLatencyText(lat: StructuredLatency | undefined): string {
  if (!lat) return '';
  if (lat.status === 'ok' && lat.delayMs !== null) {
    return `${lat.delayMs} ms`;
  }
  if (lat.status === 'timeout') {
    return tr('timeout');
  }
  if (lat.status === 'unsupported') {
    return tr('unsupported');
  }
  if (lat.status === 'error') {
    return tr('failed');
  }
  return '';
}
