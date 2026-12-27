import { validProbeUrl } from './ControlProtocol';
import {
  DEFAULT_SESSION_POLICY, normalizeSessionPolicy, sanitizeAppProxyBundles, SessionPolicy
} from './RoutingPolicy';

export const SESSION_PREFS_VERSION = 1;
export const MAX_PREF_PROFILES = 32;
export const MAX_PREF_GROUPS_PER_PROFILE = 32;
export const MAX_PREF_TAG_LENGTH = 256;
export const MAX_PREF_BYTES = 131072;
export const DEFAULT_NODE_PROBE_URL = 'https://www.gstatic.com/generate_204';

export type ThemeMode = 'system' | 'light' | 'dark';
export type NodeLayoutMode = 'grid' | 'list';
export type NodeSortMode = 'default' | 'latency_asc' | 'hide_timeout';

export interface SessionPreferences {
  version: number;
  policy: SessionPolicy;
  nodeSelections: Record<string, Record<string, string>>;
  themeMode: ThemeMode;
  nodeProbeUrl: string;
  nodeLayout: NodeLayoutMode;
  nodeSortMode: NodeSortMode;
  appProxyBypassBundles: string[];
  appProxyOnlyBundles: string[];
}

const THEME_MODES: string[] = ['system', 'light', 'dark'];
const NODE_LAYOUT_MODES: string[] = ['grid', 'list'];
const NODE_SORT_MODES: string[] = ['default', 'latency_asc', 'hide_timeout'];

export function validThemeMode(value: unknown): boolean {
  return typeof value === 'string' && THEME_MODES.indexOf(value) >= 0;
}

export function validNodeLayoutMode(value: unknown): boolean {
  return typeof value === 'string' && NODE_LAYOUT_MODES.indexOf(value) >= 0;
}

export function validNodeSortMode(value: unknown): boolean {
  return typeof value === 'string' && NODE_SORT_MODES.indexOf(value) >= 0;
}

function normalizeThemeMode(value: unknown): ThemeMode {
  return validThemeMode(value) ? (value as ThemeMode) : 'system';
}

function normalizeNodeProbeUrl(value: unknown): string {
  return typeof value === 'string' && validProbeUrl(value) ? value : DEFAULT_NODE_PROBE_URL;
}

function normalizeNodeLayout(value: unknown): NodeLayoutMode {
  return validNodeLayoutMode(value) ? (value as NodeLayoutMode) : 'grid';
}

function normalizeNodeSortMode(value: unknown): NodeSortMode {
  return validNodeSortMode(value) ? (value as NodeSortMode) : 'default';
}

export interface PreferencesStorage {
  read(): Promise<string | undefined>;
  write(data: string): Promise<void>;
}

const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;

export function validPrefProfileId(id: string): boolean {
  return PROFILE_ID_PATTERN.test(id);
}

export function validPrefTag(tag: string): boolean {
  return tag.length > 0 && tag.length <= MAX_PREF_TAG_LENGTH && !CONTROL_CHAR_PATTERN.test(tag);
}

function copyPolicy(policy: SessionPolicy): SessionPolicy {
  const normalized = normalizeSessionPolicy(policy);
  const globalOutbound = validPrefTag(normalized.globalOutbound) ? normalized.globalOutbound : '';
  return {
    routingMode: normalized.routingMode,
    dnsStrategy: normalized.dnsStrategy,
    globalOutbound: globalOutbound,
    appProxyMode: normalized.appProxyMode ?? 'profile',
    appProxyBundles: (normalized.appProxyBundles ?? []).slice()
  };
}

function copySelectionsMap(raw: Record<string, Record<string, string>>): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = Object.create(null);
  const profileIds = Object.keys(raw);
  let profileCount = 0;
  for (let i = 0; i < profileIds.length && profileCount < MAX_PREF_PROFILES; i++) {
    const profileId = profileIds[i];
    if (!validPrefProfileId(profileId)) {
      continue;
    }
    const groupMap = raw[profileId];
    if (groupMap === null || typeof groupMap !== 'object' || Array.isArray(groupMap)) {
      continue;
    }
    const cleanGroups: Record<string, string> = Object.create(null);
    const groupIds = Object.keys(groupMap);
    let groupCount = 0;
    for (let j = 0; j < groupIds.length && groupCount < MAX_PREF_GROUPS_PER_PROFILE; j++) {
      const groupId = groupIds[j];
      const nodeId = groupMap[groupId];
      if (!validPrefTag(groupId) || typeof nodeId !== 'string' || !validPrefTag(nodeId)) {
        continue;
      }
      cleanGroups[groupId] = nodeId;
      groupCount++;
    }
    if (groupCount > 0) {
      out[profileId] = cleanGroups;
      profileCount++;
    }
  }
  return out;
}

function emptyMap<V>(): Record<string, V> {
  return Object.create(null) as Record<string, V>;
}

export function defaultSessionPreferences(): SessionPreferences {
  return {
    version: SESSION_PREFS_VERSION,
    policy: {
      routingMode: DEFAULT_SESSION_POLICY.routingMode,
      dnsStrategy: DEFAULT_SESSION_POLICY.dnsStrategy,
      globalOutbound: DEFAULT_SESSION_POLICY.globalOutbound,
      appProxyMode: 'profile',
      appProxyBundles: []
    },
    nodeSelections: emptyMap<Record<string, string>>(),
    themeMode: 'system',
    nodeProbeUrl: DEFAULT_NODE_PROBE_URL,
    nodeLayout: 'grid',
    nodeSortMode: 'default',
    appProxyBypassBundles: [],
    appProxyOnlyBundles: []
  };
}

export function sanitizeNodeSelections(raw: unknown): Record<string, Record<string, string>> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return emptyMap<Record<string, string>>();
  }
  return copySelectionsMap(raw as Record<string, Record<string, string>>);
}

export function parseSessionPreferences(raw: string): SessionPreferences {
  return decodeSessionPreferences(raw) ?? defaultSessionPreferences();
}

// A reader may project defaults, but the writer must distinguish an unreadable file from a new install.
function decodeSessionPreferences(raw: string): SessionPreferences | undefined {
  if (raw.length === 0 || raw.length > MAX_PREF_BYTES) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (_error) {
    return undefined;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return undefined;
  }
  const obj = parsed as Record<string, unknown>;
  if (obj['version'] !== SESSION_PREFS_VERSION) {
    return undefined;
  }
  const rawPolicy = obj['policy'];
  const policy = rawPolicy !== null && typeof rawPolicy === 'object' && !Array.isArray(rawPolicy) ?
    copyPolicy(normalizeSessionPolicy(rawPolicy as Partial<SessionPolicy>)) :
    copyPolicy(DEFAULT_SESSION_POLICY);
  const nodeSelections = sanitizeNodeSelections(obj['nodeSelections']);
  return {
    version: SESSION_PREFS_VERSION,
    policy: policy,
    nodeSelections: nodeSelections,
    themeMode: normalizeThemeMode(obj['themeMode']),
    nodeProbeUrl: normalizeNodeProbeUrl(obj['nodeProbeUrl']),
    nodeLayout: normalizeNodeLayout(obj['nodeLayout']),
    nodeSortMode: normalizeNodeSortMode(obj['nodeSortMode']),
    appProxyBypassBundles: sanitizeAppProxyBundles(obj['appProxyBypassBundles']),
    appProxyOnlyBundles: sanitizeAppProxyBundles(obj['appProxyOnlyBundles'])
  };
}

export function serializeSessionPreferences(prefs: SessionPreferences): string {
  const clean: SessionPreferences = {
    version: SESSION_PREFS_VERSION,
    policy: copyPolicy(prefs.policy),
    nodeSelections: sanitizeNodeSelections(prefs.nodeSelections),
    themeMode: normalizeThemeMode(prefs.themeMode),
    nodeProbeUrl: normalizeNodeProbeUrl(prefs.nodeProbeUrl),
    nodeLayout: normalizeNodeLayout(prefs.nodeLayout),
    nodeSortMode: normalizeNodeSortMode(prefs.nodeSortMode),
    appProxyBypassBundles: sanitizeAppProxyBundles(prefs.appProxyBypassBundles),
    appProxyOnlyBundles: sanitizeAppProxyBundles(prefs.appProxyOnlyBundles)
  };
  return JSON.stringify(clean);
}

export function setPolicyPreference(prefs: SessionPreferences, policy: SessionPolicy): SessionPreferences {
  return {
    version: SESSION_PREFS_VERSION,
    policy: copyPolicy(policy),
    nodeSelections: copySelectionsMap(prefs.nodeSelections),
    themeMode: normalizeThemeMode(prefs.themeMode),
    nodeProbeUrl: normalizeNodeProbeUrl(prefs.nodeProbeUrl),
    nodeLayout: normalizeNodeLayout(prefs.nodeLayout),
    nodeSortMode: normalizeNodeSortMode(prefs.nodeSortMode),
    appProxyBypassBundles: sanitizeAppProxyBundles(prefs.appProxyBypassBundles),
    appProxyOnlyBundles: sanitizeAppProxyBundles(prefs.appProxyOnlyBundles)
  };
}

export function setAppProxyPreference(
  prefs: SessionPreferences,
  policy: SessionPolicy,
  bypassBundles: string[],
  onlyBundles: string[]
): SessionPreferences {
  return {
    version: SESSION_PREFS_VERSION,
    policy: copyPolicy(policy),
    nodeSelections: copySelectionsMap(prefs.nodeSelections),
    themeMode: normalizeThemeMode(prefs.themeMode),
    nodeProbeUrl: normalizeNodeProbeUrl(prefs.nodeProbeUrl),
    nodeLayout: normalizeNodeLayout(prefs.nodeLayout),
    nodeSortMode: normalizeNodeSortMode(prefs.nodeSortMode),
    appProxyBypassBundles: sanitizeAppProxyBundles(bypassBundles),
    appProxyOnlyBundles: sanitizeAppProxyBundles(onlyBundles)
  };
}

export function setThemeModePreference(prefs: SessionPreferences, themeMode: ThemeMode): SessionPreferences {
  return {
    version: SESSION_PREFS_VERSION,
    policy: copyPolicy(prefs.policy),
    nodeSelections: copySelectionsMap(prefs.nodeSelections),
    themeMode: normalizeThemeMode(themeMode),
    nodeProbeUrl: normalizeNodeProbeUrl(prefs.nodeProbeUrl),
    nodeLayout: normalizeNodeLayout(prefs.nodeLayout),
    nodeSortMode: normalizeNodeSortMode(prefs.nodeSortMode),
    appProxyBypassBundles: sanitizeAppProxyBundles(prefs.appProxyBypassBundles),
    appProxyOnlyBundles: sanitizeAppProxyBundles(prefs.appProxyOnlyBundles)
  };
}

export function setNodeProbeUrlPreference(prefs: SessionPreferences, url: string): SessionPreferences {
  return {
    version: SESSION_PREFS_VERSION,
    policy: copyPolicy(prefs.policy),
    nodeSelections: copySelectionsMap(prefs.nodeSelections),
    themeMode: normalizeThemeMode(prefs.themeMode),
    nodeProbeUrl: normalizeNodeProbeUrl(url),
    nodeLayout: normalizeNodeLayout(prefs.nodeLayout),
    nodeSortMode: normalizeNodeSortMode(prefs.nodeSortMode),
    appProxyBypassBundles: sanitizeAppProxyBundles(prefs.appProxyBypassBundles),
    appProxyOnlyBundles: sanitizeAppProxyBundles(prefs.appProxyOnlyBundles)
  };
}

export function setNodeLayoutPreference(prefs: SessionPreferences, layout: NodeLayoutMode): SessionPreferences {
  return {
    version: SESSION_PREFS_VERSION,
    policy: copyPolicy(prefs.policy),
    nodeSelections: copySelectionsMap(prefs.nodeSelections),
    themeMode: normalizeThemeMode(prefs.themeMode),
    nodeProbeUrl: normalizeNodeProbeUrl(prefs.nodeProbeUrl),
    nodeLayout: normalizeNodeLayout(layout),
    nodeSortMode: normalizeNodeSortMode(prefs.nodeSortMode),
    appProxyBypassBundles: sanitizeAppProxyBundles(prefs.appProxyBypassBundles),
    appProxyOnlyBundles: sanitizeAppProxyBundles(prefs.appProxyOnlyBundles)
  };
}

export function setNodeSortModePreference(prefs: SessionPreferences, sortMode: NodeSortMode): SessionPreferences {
  return {
    version: SESSION_PREFS_VERSION,
    policy: copyPolicy(prefs.policy),
    nodeSelections: copySelectionsMap(prefs.nodeSelections),
    themeMode: normalizeThemeMode(prefs.themeMode),
    nodeProbeUrl: normalizeNodeProbeUrl(prefs.nodeProbeUrl),
    nodeLayout: normalizeNodeLayout(prefs.nodeLayout),
    nodeSortMode: normalizeNodeSortMode(sortMode),
    appProxyBypassBundles: sanitizeAppProxyBundles(prefs.appProxyBypassBundles),
    appProxyOnlyBundles: sanitizeAppProxyBundles(prefs.appProxyOnlyBundles)
  };
}

export function setProfileNodeSelection(
  prefs: SessionPreferences,
  profileId: string,
  groupId: string,
  nodeId: string
): SessionPreferences {
  const nextSelections = copySelectionsMap(prefs.nodeSelections);
  if (!validPrefProfileId(profileId) || !validPrefTag(groupId) || !validPrefTag(nodeId)) {
    return {
      version: SESSION_PREFS_VERSION,
      policy: copyPolicy(prefs.policy),
      nodeSelections: nextSelections,
      themeMode: normalizeThemeMode(prefs.themeMode),
      nodeProbeUrl: normalizeNodeProbeUrl(prefs.nodeProbeUrl),
      nodeLayout: normalizeNodeLayout(prefs.nodeLayout),
      nodeSortMode: normalizeNodeSortMode(prefs.nodeSortMode),
      appProxyBypassBundles: sanitizeAppProxyBundles(prefs.appProxyBypassBundles),
      appProxyOnlyBundles: sanitizeAppProxyBundles(prefs.appProxyOnlyBundles)
    };
  }
  const existing = nextSelections[profileId];
  const nextGroups: Record<string, string> = Object.create(null);
  if (existing !== undefined) {
    const keys = Object.keys(existing);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      nextGroups[key] = existing[key];
    }
  } else if (Object.keys(nextSelections).length >= MAX_PREF_PROFILES) {
    return {
      version: SESSION_PREFS_VERSION,
      policy: copyPolicy(prefs.policy),
      nodeSelections: nextSelections,
      themeMode: normalizeThemeMode(prefs.themeMode),
      nodeProbeUrl: normalizeNodeProbeUrl(prefs.nodeProbeUrl),
      nodeLayout: normalizeNodeLayout(prefs.nodeLayout),
      nodeSortMode: normalizeNodeSortMode(prefs.nodeSortMode),
      appProxyBypassBundles: sanitizeAppProxyBundles(prefs.appProxyBypassBundles),
      appProxyOnlyBundles: sanitizeAppProxyBundles(prefs.appProxyOnlyBundles)
    };
  }
  if (nextGroups[groupId] === undefined && Object.keys(nextGroups).length >= MAX_PREF_GROUPS_PER_PROFILE) {
    return {
      version: SESSION_PREFS_VERSION,
      policy: copyPolicy(prefs.policy),
      nodeSelections: nextSelections,
      themeMode: normalizeThemeMode(prefs.themeMode),
      nodeProbeUrl: normalizeNodeProbeUrl(prefs.nodeProbeUrl),
      nodeLayout: normalizeNodeLayout(prefs.nodeLayout),
      nodeSortMode: normalizeNodeSortMode(prefs.nodeSortMode),
      appProxyBypassBundles: sanitizeAppProxyBundles(prefs.appProxyBypassBundles),
      appProxyOnlyBundles: sanitizeAppProxyBundles(prefs.appProxyOnlyBundles)
    };
  }
  nextGroups[groupId] = nodeId;
  nextSelections[profileId] = nextGroups;
  return {
    version: SESSION_PREFS_VERSION,
    policy: copyPolicy(prefs.policy),
    nodeSelections: nextSelections,
    themeMode: normalizeThemeMode(prefs.themeMode),
    nodeProbeUrl: normalizeNodeProbeUrl(prefs.nodeProbeUrl),
    nodeLayout: normalizeNodeLayout(prefs.nodeLayout),
    nodeSortMode: normalizeNodeSortMode(prefs.nodeSortMode),
    appProxyBypassBundles: sanitizeAppProxyBundles(prefs.appProxyBypassBundles),
    appProxyOnlyBundles: sanitizeAppProxyBundles(prefs.appProxyOnlyBundles)
  };
}

export function getProfileNodeSelections(prefs: SessionPreferences, profileId: string): Record<string, string> {
  if (!validPrefProfileId(profileId)) {
    return emptyMap<string>();
  }
  const groups = prefs.nodeSelections[profileId];
  if (groups === undefined) {
    return emptyMap<string>();
  }
  const copy: Record<string, string> = Object.create(null);
  const keys = Object.keys(groups);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    copy[key] = groups[key];
  }
  return copy;
}

export function removeProfilePreferences(prefs: SessionPreferences, profileId: string): SessionPreferences {
  const nextSelections: Record<string, Record<string, string>> = Object.create(null);
  const keys = Object.keys(prefs.nodeSelections);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key === profileId) {
      continue;
    }
    const groups = prefs.nodeSelections[key];
    const cleanGroups: Record<string, string> = Object.create(null);
    const groupKeys = Object.keys(groups);
    for (let j = 0; j < groupKeys.length; j++) {
      const gKey = groupKeys[j];
      cleanGroups[gKey] = groups[gKey];
    }
    nextSelections[key] = cleanGroups;
  }
  return {
    version: SESSION_PREFS_VERSION,
    policy: copyPolicy(prefs.policy),
    nodeSelections: nextSelections,
    themeMode: normalizeThemeMode(prefs.themeMode),
    nodeProbeUrl: normalizeNodeProbeUrl(prefs.nodeProbeUrl),
    nodeLayout: normalizeNodeLayout(prefs.nodeLayout),
    nodeSortMode: normalizeNodeSortMode(prefs.nodeSortMode),
    appProxyBypassBundles: sanitizeAppProxyBundles(prefs.appProxyBypassBundles),
    appProxyOnlyBundles: sanitizeAppProxyBundles(prefs.appProxyOnlyBundles)
  };
}

type PreferenceEdit = (state: SessionPreferences) => SessionPreferences | undefined;

type PreferenceFeedback = 'store' | 'caller';

interface PreferenceWaiter {
  resolve: (ok: boolean) => void;
  feedback: PreferenceFeedback;
}

interface DeferredTheme {
  mode: ThemeMode;
  saved: boolean;
}

/** Apply edits in call order, including those received during the initial EL2 read. */
export class SessionPreferencesStore {
  private readonly storage: PreferencesStorage;
  private readonly onWriteFailure?: () => void;
  private readonly onReadFailure?: () => void;
  private loading?: Promise<void>;
  private pendingEdits: Array<() => void> = [];
  private readFailed: boolean = false;
  private state: SessionPreferences = defaultSessionPreferences();
  private deferredTheme?: DeferredTheme;
  private appliedThemeRevision: number = 0;
  private saving: boolean = false;
  private waiters: PreferenceWaiter[] = [];

  constructor(storage: PreferencesStorage, onWriteFailure?: () => void, onReadFailure?: () => void) {
    this.storage = storage;
    this.onWriteFailure = onWriteFailure;
    this.onReadFailure = onReadFailure;
  }

  async load(): Promise<SessionPreferences> {
    if (this.saving) return this.current();
    if (this.loading === undefined) {
      this.loading = this.readSnapshot().then((snapshot: SessionPreferences | undefined): void => {
        this.readFailed = snapshot === undefined;
        if (snapshot !== undefined) this.state = snapshot;
        for (const apply of this.pendingEdits) apply();
        this.pendingEdits = [];
        this.loading = undefined;
        if (this.waiters.length > 0) void this.drain();
        if (this.readFailed) this.onReadFailure?.();
      });
    }
    await this.loading;
    return this.current();
  }

  private async readSnapshot(): Promise<SessionPreferences | undefined> {
    try {
      const raw = await this.storage.read();
      return raw === undefined ? defaultSessionPreferences() : decodeSessionPreferences(raw);
    } catch (_error) {
      return undefined;
    }
  }

  current(): SessionPreferences {
    return {
      version: this.state.version,
      policy: copyPolicy(this.state.policy),
      nodeSelections: copySelectionsMap(this.state.nodeSelections),
      themeMode: normalizeThemeMode(this.state.themeMode),
      nodeProbeUrl: normalizeNodeProbeUrl(this.state.nodeProbeUrl),
      nodeLayout: normalizeNodeLayout(this.state.nodeLayout),
      nodeSortMode: normalizeNodeSortMode(this.state.nodeSortMode),
      appProxyBypassBundles: sanitizeAppProxyBundles(this.state.appProxyBypassBundles),
      appProxyOnlyBundles: sanitizeAppProxyBundles(this.state.appProxyOnlyBundles)
    };
  }

  updatePolicy(policy: SessionPolicy, feedback: PreferenceFeedback = 'store'): Promise<boolean> {
    const copy = copyPolicy(policy);
    return this.change((state: SessionPreferences): SessionPreferences => setPolicyPreference(state, copy), feedback);
  }

  updateAppProxyLists(bypassBundles: string[], onlyBundles: string[]): void {
    const bypass = bypassBundles.slice();
    const only = onlyBundles.slice();
    void this.change((state: SessionPreferences): SessionPreferences => setAppProxyPreference(state, state.policy, bypass, only));
  }

  async updateThemeMode(themeMode: ThemeMode, feedback: PreferenceFeedback = 'store', applied: boolean = true): Promise<boolean> {
    // A theme rejected by the platform is only a preference if it reaches disk.
    const deferred: DeferredTheme | undefined = applied ? undefined : { mode: themeMode, saved: false };
    const saved = await this.change((state: SessionPreferences): SessionPreferences => {
      this.deferredTheme = this.readFailed ? undefined : deferred;
      if (!applied) return state;
      this.appliedThemeRevision++;
      return setThemeModePreference(state, themeMode);
    }, feedback);
    return deferred ? deferred.saved : saved;
  }

  updateNodeProbeUrl(url: string, feedback: PreferenceFeedback = 'store'): Promise<boolean> {
    return this.change((state: SessionPreferences): SessionPreferences => setNodeProbeUrlPreference(state, url), feedback);
  }

  updateNodeLayout(layout: NodeLayoutMode, feedback: PreferenceFeedback = 'store'): Promise<boolean> {
    return this.change((state: SessionPreferences): SessionPreferences => setNodeLayoutPreference(state, layout), feedback);
  }

  updateNodeSortMode(sortMode: NodeSortMode, feedback: PreferenceFeedback = 'store'): Promise<boolean> {
    return this.change((state: SessionPreferences): SessionPreferences => setNodeSortModePreference(state, sortMode), feedback);
  }

  setNodeSelection(profileId: string, groupId: string, nodeId: string,
    feedback: PreferenceFeedback = 'store'): Promise<boolean> {
    return this.change((state: SessionPreferences): SessionPreferences | undefined => {
      const next = setProfileNodeSelection(state, profileId, groupId, nodeId);
      return next.nodeSelections[profileId]?.[groupId] === nodeId ? next : undefined;
    }, feedback);
  }

  removeProfile(profileId: string): Promise<boolean> {
    return this.change((state: SessionPreferences): SessionPreferences => removeProfilePreferences(state, profileId));
  }

  nodeSelectionsFor(profileId: string): Record<string, string> {
    return getProfileNodeSelections(this.state, profileId);
  }

  private change(edit: PreferenceEdit, feedback: PreferenceFeedback = 'store'): Promise<boolean> {
    const settled = new Promise<boolean>((resolve: (ok: boolean) => void): void => {
      const waiter: PreferenceWaiter = { resolve, feedback };
      const apply = (): void => {
        const next = edit(this.state);
        if (next !== undefined) this.state = next;
        if (next === undefined || this.readFailed) this.fail([waiter]);
        else this.waiters.push(waiter);
      };
      if (this.loading !== undefined) this.pendingEdits.push(apply);
      else apply();
    });
    if (!this.saving && this.loading === undefined && this.waiters.length > 0) void this.drain();
    return settled;
  }

  private async drain(): Promise<void> {
    this.saving = true;
    try {
      while (this.waiters.length > 0) {
        const included = this.waiters.length;
        const theme = this.deferredTheme;
        this.deferredTheme = undefined;
        const revision = this.appliedThemeRevision;
        try {
          const snapshot = theme ? setThemeModePreference(this.state, theme.mode) : this.state;
          await this.storage.write(serializeSessionPreferences(snapshot));
          if (theme) {
            theme.saved = true;
            if (revision === this.appliedThemeRevision) this.state = setThemeModePreference(this.state, theme.mode);
          }
          for (const waiter of this.waiters.splice(0, included)) waiter.resolve(true);
        } catch (_error) {
          // A queued full snapshot can still persist all earlier edits.
          if (this.waiters.length === included) break;
        }
      }
    } finally {
      this.saving = false;
      this.fail(this.waiters.splice(0));
    }
  }

  private fail(waiters: PreferenceWaiter[]): void {
    for (const waiter of waiters) waiter.resolve(false);
    if (!this.readFailed && waiters.some((waiter: PreferenceWaiter): boolean => waiter.feedback === 'store')) {
      try {
        this.onWriteFailure?.();
      } catch (_error) {
        // Failure callback errors must not turn background drain into an unhandled rejection.
      }
    }
  }
}
