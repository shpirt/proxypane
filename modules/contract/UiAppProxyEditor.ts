import { tr } from './Localization';
import { AppProxyMode, sameAppProxyPolicy, SessionPolicy } from './RoutingPolicy';
import { SessionPreferencesStore } from './SessionPreferences';
import {
  countOtherAppBundles, isBundleName, MAX_APP_BUNDLES, MAX_BUNDLE_LENGTH, MAX_ONLY_OTHER_APPS, MIN_BUNDLE_LENGTH
} from './TunnelPlan';
import { sessionBlocksProfileChanges, UiSessionCoordinator } from './UiSessionController';

export interface AppProxyView {
  mode: AppProxyMode;
  bundles: string[];
  applying: boolean;
  reconnecting: boolean;
}

export interface ManualBundlePreview {
  additions: string[];
  duplicates: number[];
  rowErrors: string[];
  errorIndex: number;
  error: string;
}

export function splitManualBundles(raw: string): string[] {
  return raw.match(/[^\s,;]+/g) ?? [];
}

function invalidBundleMessage(value: string): string {
  if (value.includes('..')) return tr('bundle_extra_dot');
  if (value.length < MIN_BUNDLE_LENGTH) {
    return tr(value.includes('.') ? 'bundle_short' : 'bundle_short_no_dot', [String(MIN_BUNDLE_LENGTH)]);
  }
  if (value.length > MAX_BUNDLE_LENGTH) return tr('bundle_long', [String(MAX_BUNDLE_LENGTH)]);
  if (!/^[a-zA-Z]/.test(value)) return tr('bundle_first_letter');
  return tr(value.includes('.') ? 'invalid_bundle' : 'bundle_no_dot');
}

interface AppProxyDraft {
  original: SessionPolicy;
  mode: AppProxyMode;
  bypass: string[];
  only: string[];
}

function activeList(draft: AppProxyDraft): string[] {
  if (draft.mode === 'only') return draft.only;
  if (draft.mode === 'except') return draft.bypass;
  return [];
}

function maxOtherBundles(mode: AppProxyMode): number {
  return mode === 'only' ? MAX_ONLY_OTHER_APPS : MAX_APP_BUNDLES;
}

// A bulk action must never silently select just the first entries that fit.
export function toggleCatalogBundles(current: string[], visible: string[],
  maxOther: number = MAX_APP_BUNDLES, selfBundle?: string, ignoreSelfInCount: boolean = false): string[] | undefined {
  const allowed = selfBundle ? visible.filter((bundle: string): boolean => bundle !== selfBundle) : visible;
  const missing = allowed.filter((bundle: string): boolean => !current.includes(bundle));
  if (missing.length === 0) {
    return current.filter((bundle: string): boolean => !allowed.includes(bundle));
  }
  const currentCount = ignoreSelfInCount && selfBundle ? countOtherAppBundles(current, selfBundle) : current.length;
  return currentCount + missing.length > maxOther ? undefined : current.concat(missing);
}

/** Lists are saved as the user edits. Only the session coordinator commits an active policy. */
export class UiAppProxyEditor {
  private readonly session: UiSessionCoordinator;
  private readonly prefs: SessionPreferencesStore;
  private readonly publish: (view: AppProxyView) => void;
  private readonly toast: (message: string) => void;
  private readonly selfBundle: string;
  private draft: AppProxyDraft | undefined = undefined;
  private applying: boolean = false;
  private disposed: boolean = false;

  constructor(session: UiSessionCoordinator, prefs: SessionPreferencesStore,
    publish: (view: AppProxyView) => void, toast: (message: string) => void, selfBundle: string) {
    if (!isBundleName(selfBundle)) {
      throw new Error('invalid_self_bundle');
    }
    this.session = session;
    this.prefs = prefs;
    this.publish = publish;
    this.toast = toast;
    this.selfBundle = selfBundle;
  }

  begin(): boolean {
    if (this.disposed || this.draft !== undefined || this.applying) return false;
    if (this.editBlocked()) return false;
    const original = this.session.currentPolicy();
    const saved = this.prefs.current();
    const mode = original.appProxyMode ?? 'profile';
    // A previous draft can have been rejected, or a live session reattached.
    this.draft = {
      original: original,
      mode: mode,
      bypass: mode === 'except' ? (original.appProxyBundles ?? []).slice() : saved.appProxyBypassBundles,
      only: mode === 'only' ? (original.appProxyBundles ?? []).slice() : saved.appProxyOnlyBundles
    };
    this.showDraft(this.draft);
    return true;
  }

  private editBlocked(): boolean {
    if (this.session.profileWriteBlocksPolicyChange()) {
      this.toast(tr('profile_update_pending'));
    } else if (sessionBlocksProfileChanges(this.session.snapshot())) {
      this.toast(tr('policy_update_pending'));
    } else {
      return false;
    }
    return true;
  }

  private showDraft(draft: AppProxyDraft): void {
    this.publish({ mode: draft.mode, bundles: activeList(draft).slice(), applying: false, reconnecting: false });
  }

  selectMode(mode: AppProxyMode): void {
    if (this.draft === undefined || this.draft.mode === mode) return;
    this.draft.mode = mode;
    this.showDraft(this.draft);
  }

  private replace(bundles: string[]): void {
    const draft = this.draft;
    if (draft === undefined) return;
    if (draft.mode === 'only') draft.only = bundles;
    else if (draft.mode === 'except') draft.bypass = bundles;
    else return;
    this.showDraft(draft);
    this.prefs.updateAppProxyLists(draft.bypass, draft.only);
  }

  remove(bundle: string): void {
    if (this.draft === undefined) return;
    this.replace(activeList(this.draft).filter((item: string): boolean => item !== bundle));
  }

  clear(): void {
    this.replace([]);
  }

  toggle(bundles: string[]): void {
    if (this.draft === undefined || bundles.length === 0) return;
    const filtered = bundles.filter((item: string): boolean => item !== this.selfBundle);
    if (filtered.length === 0) {
      this.toast(tr(this.draft.mode === 'only' ? 'bundle_self_included' : 'bundle_self_excluded'));
      return;
    }
    const current = activeList(this.draft);
    const ignoreSelf = this.draft.mode === 'only';
    const limit = maxOtherBundles(this.draft.mode);
    const next = toggleCatalogBundles(current, filtered, limit, this.selfBundle, ignoreSelf);
    if (next === undefined) {
      const currentCount = ignoreSelf ? countOtherAppBundles(current, this.selfBundle) : current.length;
      const remaining = limit - currentCount;
      this.toast(remaining > 0 ? tr('selection_remaining', [String(remaining)]) : tr('selection_limit', [String(limit)]));
      return;
    }
    this.replace(next);
  }

  // The index belongs to the input rows, before removing blank or duplicate entries.
  previewManual(items: string[], mode: AppProxyMode, current: string[]): ManualBundlePreview {
    const rowErrors = new Array<string>(items.length).fill('');
    const result: ManualBundlePreview = { additions: [], duplicates: [], rowErrors, errorIndex: -1, error: '' };
    if (mode !== 'only' && mode !== 'except') {
      result.error = tr('choose_list_mode');
      return result;
    }
    const seen = new Set<string>(current);
    const limit = maxOtherBundles(mode);
    const used = mode === 'only' ? countOtherAppBundles(current, this.selfBundle) : current.length;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;
      if (!isBundleName(item)) {
        rowErrors[i] = invalidBundleMessage(item);
      } else if (item === this.selfBundle) {
        rowErrors[i] = tr(mode === 'only' ? 'bundle_self_included' : 'bundle_self_excluded');
      } else if (seen.has(item)) {
        result.duplicates.push(i);
      } else if (used + result.additions.length >= limit) {
        rowErrors[i] = tr('bundle_limit', [String(limit)]);
      } else {
        seen.add(item);
        result.additions.push(item);
      }
    }
    result.errorIndex = rowErrors.findIndex((message: string): boolean => message.length > 0);
    if (result.errorIndex >= 0) result.error = rowErrors[result.errorIndex];
    return result;
  }

  addManual(raw: string): string {
    const draft = this.draft;
    if (!draft) return tr('choose_list_mode');
    const items = splitManualBundles(raw);
    const current = activeList(draft);
    const result = this.previewManual(items, draft.mode, current);
    if (result.error) return result.error;
    if (items.length === 0) return tr('bundle_required');
    const added = result.additions.length;
    if (added > 0) this.replace(current.concat(result.additions));
    this.toast(added > 0 ? tr('bundles_added', [String(added)]) : tr('bundle_exists'));
    return '';
  }

  async exit(): Promise<void> {
    const draft = this.draft;
    if (draft === undefined) return;
    this.draft = undefined;
    const current = this.session.currentPolicy();
    const next: SessionPolicy = {
      routingMode: current.routingMode,
      dnsStrategy: current.dnsStrategy,
      globalOutbound: current.globalOutbound,
      appProxyMode: draft.mode,
      appProxyBundles: activeList(draft).slice()
    };
    const changed = !sameAppProxyPolicy(next, draft.original) && !sameAppProxyPolicy(next, current);
    // A refresh can start after entry. Check again before publishing a reconnect.
    const shouldApply = changed && !this.editBlocked();
    this.applying = shouldApply;
    if (shouldApply) {
      const reconnecting = this.session.isVpnSessionActive();
      this.publish({ mode: draft.mode, bundles: activeList(draft).slice(), applying: true, reconnecting: reconnecting });
      try {
        await this.session.applyPolicyChange(next, 'apps');
      } catch (_error) {
        if (!this.disposed) this.toast(tr('app_rules_failed'));
      }
    }
    this.applying = false;
    if (this.disposed) return;
    const policy = this.session.currentPolicy();
    this.publish({ mode: policy.appProxyMode ?? 'profile', bundles: policy.appProxyBundles ?? [],
      applying: false, reconnecting: false });
  }

  isEditing(): boolean {
    return this.draft !== undefined || this.applying;
  }

  dispose(): void {
    this.disposed = true;
    this.draft = undefined;
  }
}
