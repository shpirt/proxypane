import { AppProxyMode, sameAppProxyPolicy, SessionPolicy } from './RoutingPolicy';
import { SessionPreferencesStore } from './SessionPreferences';
import { isBundleName, MAX_APP_BUNDLES } from './TunnelPlan';
import { UiSessionCoordinator } from './UiSessionController';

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

// A bulk action must never silently select just the first entries that fit.
export function toggleCatalogBundles(current: string[], visible: string[]): string[] | undefined {
  const missing = visible.filter((bundle: string): boolean => !current.includes(bundle));
  if (missing.length === 0) {
    return current.filter((bundle: string): boolean => !visible.includes(bundle));
  }
  return current.length + missing.length > MAX_APP_BUNDLES ? undefined : current.concat(missing);
}

/** Lists are saved as the user edits. Only the session coordinator commits an active policy. */
export class UiAppProxyEditor {
  private readonly session: UiSessionCoordinator;
  private readonly prefs: SessionPreferencesStore;
  private readonly publish: (view: AppProxyView) => void;
  private readonly toast: (message: string) => void;
  private draft: AppProxyDraft | undefined = undefined;
  private applying: boolean = false;
  private disposed: boolean = false;

  constructor(session: UiSessionCoordinator, prefs: SessionPreferencesStore,
    publish: (view: AppProxyView) => void, toast: (message: string) => void) {
    this.session = session;
    this.prefs = prefs;
    this.publish = publish;
    this.toast = toast;
  }

  begin(): boolean {
    if (this.disposed || this.draft !== undefined || this.applying) return false;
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
    const current = activeList(this.draft);
    const next = toggleCatalogBundles(current, bundles);
    if (next === undefined) {
      const remaining = MAX_APP_BUNDLES - current.length;
      this.toast(remaining > 0 ? `还可选 ${remaining} 项，无法全选` : `已达到 ${MAX_APP_BUNDLES} 项上限`);
      return;
    }
    this.replace(next);
  }

  addManual(raw: string): string {
    const draft = this.draft;
    if (draft === undefined || (draft.mode !== 'only' && draft.mode !== 'except')) return '请先选择名单模式';
    const items = raw.split(/[\s,;]+/).filter((item: string): boolean => item.length > 0);
    if (items.length === 0) return '请输入至少一个 HarmonyOS 应用包名';
    const current = activeList(draft);
    const next = current.slice();
    for (const item of items) {
      if (!isBundleName(item)) return `包名格式无效：${item}`;
      if (next.includes(item)) continue;
      if (next.length >= MAX_APP_BUNDLES) return `最多选择 ${MAX_APP_BUNDLES} 个应用包名`;
      next.push(item);
    }
    const added = next.length - current.length;
    if (added > 0) this.replace(next);
    this.toast(added > 0 ? `已添加 ${added} 个包名` : '包名已在列表中');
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
    this.applying = changed;
    let failed = false;
    if (changed) {
      const reconnecting = this.session.isVpnSessionActive();
      this.publish({ mode: draft.mode, bundles: activeList(draft).slice(), applying: true, reconnecting: reconnecting });
      if (reconnecting) this.toast('正在重连以应用分应用规则');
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
    if (failed || (changed && !sameAppProxyPolicy(next, policy))) this.toast('分应用规则未生效，请检查连接状态');
  }

  isEditing(): boolean {
    return this.draft !== undefined || this.applying;
  }

  dispose(): void {
    this.disposed = true;
    this.draft = undefined;
  }
}
