import { tr } from './Localization';
import { AppProxyMode, sameAppProxyPolicy, SessionPolicy } from './RoutingPolicy';
import { SessionPreferencesStore } from './SessionPreferences';
import {
  countOtherAppBundles, isBundleName, MAX_APP_BUNDLES, MAX_ONLY_OTHER_APPS
} from './TunnelPlan';
import { sessionBlocksProfileChanges, UiSessionCoordinator } from './UiSessionController';

export interface AppProxyView {
  mode: AppProxyMode;
  bundles: string[];
  applying: boolean;
  reconnecting: boolean;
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

  addManual(raw: string): string {
    const draft = this.draft;
    if (draft === undefined || (draft.mode !== 'only' && draft.mode !== 'except')) return tr('choose_list_mode');
    const items = raw.split(/[\s,;]+/).filter((item: string): boolean => item.length > 0);
    if (items.length === 0) return tr('bundle_required');
    const current = activeList(draft);
    const next = current.slice();
    const ignoreSelf = draft.mode === 'only';
    const limit = maxOtherBundles(draft.mode);
    let count = ignoreSelf ? countOtherAppBundles(next, this.selfBundle) : next.length;
    for (const item of items) {
      if (!isBundleName(item)) return tr('invalid_bundle', [String(item)]);
      if (item === this.selfBundle) {
        return tr(draft.mode === 'only' ? 'bundle_self_included' : 'bundle_self_excluded');
      }
      if (next.includes(item)) continue;
      if (count >= limit) return tr('bundle_limit', [String(limit)]);
      next.push(item);
      count++;
    }
    const added = next.length - current.length;
    if (added > 0) this.replace(next);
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
    let failed = false;
    if (shouldApply) {
      const reconnecting = this.session.isVpnSessionActive();
      this.publish({ mode: draft.mode, bundles: activeList(draft).slice(), applying: true, reconnecting: reconnecting });
      if (reconnecting) this.toast(tr('app_rules_reconnecting'));
      try {
        await this.session.applyPolicyChange(next);
      } catch (_error) {
        failed = true;
      }
    }
    this.applying = false;
    if (this.disposed) return;
    const policy = this.session.currentPolicy();
    this.publish({ mode: policy.appProxyMode ?? 'profile', bundles: policy.appProxyBundles ?? [],
      applying: false, reconnecting: false });
    if (failed || (shouldApply && !sameAppProxyPolicy(next, policy))) {
      const errorText = this.session.snapshot().userErrorText;
      const specific = errorText === tr('error_apps_self_excluded') || errorText === tr('error_apps_limit_with_self') ||
        errorText === tr('error_profile_apply_required');
      this.toast(specific ? errorText : tr('app_rules_failed'));
    }
  }

  isEditing(): boolean {
    return this.draft !== undefined || this.applying;
  }

  dispose(): void {
    this.disposed = true;
    this.draft = undefined;
  }
}
