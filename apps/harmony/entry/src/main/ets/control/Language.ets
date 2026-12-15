import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { i18n } from '@kit.LocalizationKit';
import { AppLanguage, LanguagePreference, resolveLanguage, setStringLookup } from '@proxypane/contract';

// The owning component may disappear before its sheet finishes dismissing.
export class SettingsDraft {
  private listener?: (draft: SettingsDraft, editing: boolean) => void;

  get active(): boolean {
    return this.listener !== undefined;
  }

  open(listener: (draft: SettingsDraft, editing: boolean) => void): void {
    if (this.active) return;
    this.listener = listener;
    listener(this, true);
  }

  close(): void {
    const listener = this.listener;
    this.listener = undefined;
    listener?.(this, false);
  }
}

function systemLanguage(): AppLanguage {
  try {
    const languages = i18n.System.getPreferredLanguageList();
    if (languages.length) return resolveLanguage('system', languages);
  } catch {
    hilog.warn(0, 'ProxyPaneUI', 'Could not read preferred languages');
  }
  try {
    return resolveLanguage('system', [i18n.System.getSystemLanguage()]);
  } catch {
    hilog.warn(0, 'ProxyPaneUI', 'Could not read system language');
    return 'en';
  }
}

// Only override the app's string reader. System locale changes must still reach the ability.
export function applyLanguage(context: common.Context, preference: LanguagePreference): string {
  const language = preference === 'system' ? systemLanguage() : preference;
  let strings = context.resourceManager;
  let effective: string = language;
  try {
    const config = strings.getConfigurationSync();
    config.locale = language;
    strings = strings.getOverrideResourceManager(config);
  } catch {
    hilog.warn(0, 'ProxyPaneUI', 'Language override unavailable, using system resources');
    effective = 'system-' + systemLanguage();
  }
  // Log rows and timers reuse the same templates. Never cache formatted user input.
  const templates = new Map<string, string>();
  setStringLookup((key: string): string => {
    const cached = templates.get(key);
    if (cached !== undefined) return cached;
    const template = strings.getStringByNameSync(key);
    templates.set(key, template);
    return template;
  });
  return effective;
}
