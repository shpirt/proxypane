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
  setStringLookup((key: string): string => strings.getStringByNameSync(key));
  return language;
}
