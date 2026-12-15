export type AppLanguage = 'en' | 'zh-Hans' | 'zh-Hant';
export type LanguagePreference = 'system' | AppLanguage;

export function languagePreference(value: string): LanguagePreference {
  return value === 'zh-Hans' || value === 'zh-Hant' || value === 'en' ? value : 'system';
}

export function resolveLanguage(preference: LanguagePreference, languages: string[]): AppLanguage {
  if (preference !== 'system') return preference;
  for (const language of languages) {
    const parts = language.toLowerCase().replace(/_/g, '-').split('-');
    if (parts[0] === 'en') return 'en';
    if (parts[0] !== 'zh') continue;
    if (parts[1] === 'hans') return 'zh-Hans';
    if (parts[1] === 'hant' || ['hk', 'mo', 'tw'].includes(parts[1])) return 'zh-Hant';
    return 'zh-Hans';
  }
  return 'en';
}

// Installed by the UI process before creating controllers. Keep ArkUI out of shared modules.
export type StringLookup = (key: string) => string;
let lookup: StringLookup | undefined;

export function setStringLookup(reader: StringLookup): void {
  lookup = reader;
}

export function tr(key: string, args: string[] = []): string {
  if (!lookup) throw new Error('missing_string_lookup');
  const template = lookup(key);
  if (!template.includes('{')) return template;
  // Substitute once. User data can itself contain braces, dollar signs or another placeholder.
  return template.replace(/\{(\d+)\}/g, (match: string, index: string): string => args[Number(index)] ?? match);
}
