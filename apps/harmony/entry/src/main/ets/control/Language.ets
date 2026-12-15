import { common } from '@kit.AbilityKit';
import { i18n } from '@kit.LocalizationKit';
import { AppLanguage, LanguagePreference, resolveLanguage, setStringLookup } from '@proxypane/contract';

// Only override the app's string reader. System locale changes must still reach the ability.
export function applyLanguage(context: common.Context, preference: LanguagePreference): AppLanguage {
  const languages = i18n.System.getPreferredLanguageList();
  const language = resolveLanguage(preference, languages.length ? languages : [i18n.System.getSystemLanguage()]);
  const config = context.resourceManager.getConfigurationSync();
  config.locale = language;
  const strings = context.resourceManager.getOverrideResourceManager(config);
  // Log rows and timers reuse the same templates. Never cache formatted user input.
  const templates = new Map<string, string>();
  setStringLookup((key: string): string => {
    const cached = templates.get(key);
    if (cached !== undefined) return cached;
    const template = strings.getStringByNameSync(key);
    templates.set(key, template);
    return template;
  });
  return language;
}
