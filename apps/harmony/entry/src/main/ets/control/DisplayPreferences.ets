import { PersistenceV2 } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { ConnectionStateFilter, LanguagePreference, languagePreference } from '@proxypane/contract';

const KEY = 'displayPreferences';

// One explicit save publishes both preferences and the import marker together.
class DisplayPreferences {
  language: LanguagePreference = 'system';
  filter: ConnectionStateFilter = 'active';
  imported: boolean = false;
}

function validFilter(value: string | undefined): ConnectionStateFilter {
  return value === 'all' || value === 'closed' ? value : 'active';
}

function readLegacy(): DisplayPreferences {
  PersistentStorage.persistProp('appLanguage', 'system');
  PersistentStorage.persistProp('connectionStateFilter', 'active');
  const data = new DisplayPreferences();
  data.language = languagePreference(AppStorage.get<string>('appLanguage') ?? 'system');
  data.filter = validFilter(AppStorage.get<string>('connectionStateFilter'));
  return data;
}

let current: DisplayPreferences | undefined;
let failed = false;

function reportFailure(): void {
  failed = true;
  hilog.error(0x0000, 'ProxyPane', 'Display preferences unavailable');
}

function save(data: DisplayPreferences, language: LanguagePreference, filter: ConnectionStateFilter): boolean {
  const previousLanguage = data.language;
  const previousFilter = data.filter;
  const imported = data.imported;
  data.language = language;
  data.filter = filter;
  data.imported = true;
  failed = false;
  try {
    PersistenceV2.save<DisplayPreferences>(KEY);
  } catch {
    reportFailure();
  }
  if (!failed) return true;
  data.language = previousLanguage;
  data.filter = previousFilter;
  data.imported = imported;
  return false;
}

function connect(): DisplayPreferences | undefined {
  if (current) return current;
  try {
    failed = false;
    PersistenceV2.notifyOnError(reportFailure);
    const data = PersistenceV2.globalConnect({
      type: DisplayPreferences, key: KEY, defaultCreator: () => new DisplayPreferences()
    });
    if (failed) return undefined;
    if (!data) {
      reportFailure();
      return undefined;
    }
    if (data.imported !== true) {
      const legacy = readLegacy();
      if (!save(data, legacy.language, legacy.filter)) return undefined;
    }
    data.language = languagePreference(data.language);
    data.filter = validFilter(data.filter);
    current = data;
    return data;
  } catch {
    reportFailure();
    return undefined;
  }
}

export function readLanguage(): LanguagePreference {
  return connect()?.language ?? 'system';
}

export function readFilter(): ConnectionStateFilter {
  return connect()?.filter ?? 'active';
}

export function writeLanguage(value: LanguagePreference): boolean {
  const data = connect();
  return data !== undefined && save(data, value, data.filter);
}

export function writeFilter(value: ConnectionStateFilter): boolean {
  const data = connect();
  return data !== undefined && save(data, data.language, value);
}
