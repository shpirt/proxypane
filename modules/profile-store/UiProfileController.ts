import { StoreError } from './Ports';
import { ProfileActionError, ProfileManager, ProfileOperationResult, suggestProfileName } from './ProfileManager';
import { formatProfileRef, ProfileEditChanges, ProfileMeta, refreshCode, sameProfileRevision, subscriptionHost } from './ProfileStore';

export interface UiProfileState {
  profiles: ProfileMeta[];
  selectedProfileId: string;
  selectedMeta: ProfileMeta | undefined;
  hasSelectedProfile: boolean;
  profileBusy: boolean;
  writeBlocked: boolean;
  refreshingProfileId: string;
  catalogReadFailed: boolean;
  profileErrorText: string;
}

export interface PickedJsonFile {
  name: string;
  content: string;
}

type ApplyResult = 'applied' | 'disconnected' | 'unconfirmed' | 'offline';

interface ProfileSession {
  runningId: string;
  current: () => boolean;
}

export interface UiProfilePorts {
  manager: ProfileManager;
  translate: (key: string, args?: string[]) => string;
  describeError: (code: string) => string;
  isVpnActive: () => boolean;
  getRunningProfileId?: () => string;
  disconnectVpn: () => Promise<boolean>;
  confirmDelete: (targetName: string, active: boolean, onConfirm: () => void) => void;
  pickJsonFile: () => Promise<PickedJsonFile | undefined>;
  onNeedsUrlFix: (id: string) => void;
  onStateChange: (state: UiProfileState) => void;
  onSelectedLoaded: (meta: ProfileMeta | undefined, current: () => boolean) => Promise<void>;
  captureSession: () => () => boolean;
  applyProfileRevision: (ref: string) => Promise<ApplyResult>;
  onProfileDeleted: (id: string) => void;
  onShow: (kind: string, text: string) => void;
  onToast: (message: string) => void;
}

export function formatImportNotes(notes: string[]): string {
  if (notes.length === 0) {
    return '';
  }
  if (notes.length <= 4) {
    return `; notes: ${notes.join(', ')}`;
  }
  return `; notes (${notes.length}): ${notes.slice(0, 4).join(', ')}...`;
}

function profileActionCode(error: Object): string {
  if (error instanceof ProfileActionError) {
    const actionErr = error as ProfileActionError;
    const detail = actionErr.detailCode;
    if (actionErr.code === 'store_error' && detail.length > 0) return detail;
    // The details sheet reads the stored validation code directly. Keep the same reason here.
    if (actionErr.code === 'invalid_profile' && (detail === 'invalid_config' || detail.startsWith('core_check:') ||
      detail.startsWith('invalid:') || detail.startsWith('missing:') || detail.startsWith('unsupported:') ||
      detail.startsWith('unsupported_path:') || detail.startsWith('too_large:'))) {
      return refreshCode(detail);
    }
    return actionErr.code;
  }
  return 'store_error';
}

export function describeProfileActionError(error: Object, describeError: (code: string) => string): string {
  return describeError(profileActionCode(error));
}

export function formatProfileActionLog(prefix: string, error: Object): string {
  if (error instanceof ProfileActionError) {
    const actionErr = error as ProfileActionError;
    return actionErr.detailCode.length > 0
      ? `${prefix}: ${actionErr.code} (${actionErr.detailCode})`
      : `${prefix}: ${actionErr.code}`;
  }
  return `${prefix}: store_error`;
}

interface PendingRefreshError {
  target: ProfileMeta;
  code: string;
}

export class UiProfileController {
  private readonly ports: UiProfilePorts;
  private refreshGeneration: number = 0;
  private links = new Map<string, string>();

  subscriptionUrl(id: string): string {
    return this.links.get(id) ?? '';
  }

  private profiles: ProfileMeta[] = [];
  private selectedProfileId: string = '';
  private selectedMeta: ProfileMeta | undefined = undefined;
  private hasSelectedProfile: boolean = false;
  private profileBusy: boolean = false;
  private sessionBusy: boolean = false;
  private refreshingProfileId: string = '';
  // Reading a URL or persisting failure metadata can itself fail. Keep these attempts
  // scoped to the affected subscription until the store has the result or the URL changes.
  private readonly pendingRefreshErrors = new Map<string, PendingRefreshError>();
  private catalogError: string = '';
  // Drafts can change while the accepted operation still owns the storage write.
  private addDraftRevision: number = 0;
  private editDraftRevision: number = 0;

  constructor(ports: UiProfilePorts) {
    this.ports = ports;
  }

  snapshot(): UiProfileState {
    return {
      profiles: this.profiles,
      selectedProfileId: this.selectedProfileId,
      selectedMeta: this.selectedMeta,
      hasSelectedProfile: this.hasSelectedProfile,
      profileBusy: this.profileBusy,
      writeBlocked: this.writeBlocked,
      refreshingProfileId: this.refreshingProfileId,
      catalogReadFailed: this.catalogError.length > 0,
      profileErrorText: this.catalogError ? this.ports.describeError(this.catalogError) : ''
    };
  }

  private emit(): void {
    this.ports.onStateChange(this.snapshot());
  }

  // A live tunnel may still use a revision that is no longer current.
  pruneRevisionCache<T>(cache: Map<string, T>, runningRef: string): void {
    if (cache.size === 0) return;
    const keep = new Set<string>();
    for (const meta of this.profiles) {
      if (meta.current !== null) keep.add(formatProfileRef(meta.id, meta.current.rev));
    }
    cache.forEach((_value: T, ref: string): void => {
      if (ref !== runningRef && !keep.has(ref)) cache.delete(ref);
    });
  }

  updateAddDraft(): void {
    this.addDraftRevision += 1;
  }

  updateEditDraft(): void {
    this.editDraftRevision += 1;
  }

  private get writeBlocked(): boolean {
    return this.profileBusy || this.sessionBusy;
  }

  private runProfile(action: () => Promise<void>): void {
    if (this.writeBlocked) {
      return;
    }
    this.profileBusy = true;
    this.emit();
    action().catch((error: Error): void => {
      this.ports.onShow('message', formatProfileActionLog('Profile action failed', error as Object));
    }).finally((): void => {
      this.profileBusy = false;
      this.emit();
    });
  }

  private isRunningProfile(id: string): boolean {
    if (!this.ports.isVpnActive()) {
      return false;
    }
    if (this.ports.getRunningProfileId === undefined) {
      return true;
    }
    const runningId = this.ports.getRunningProfileId();
    return runningId.length === 0 || runningId === id;
  }

  async refresh(): Promise<void> {
    if (await this.readCatalog() === this.refreshGeneration) this.notifyCatalogFailure();
  }

  runReloadCatalog(): void {
    this.runProfile((): Promise<void> => this.refresh());
  }

  private notifyCatalogFailure(): void {
    // An empty catalog has its own recovery view. A retained list needs one transient notice.
    if (this.catalogError && this.profiles.length > 0) {
      this.ports.onToast(this.ports.translate('profile_list_failed'));
    }
  }

  // Returning a boolean would miss a newer read queued by a subscriber during emit().
  // Actions compare the completed generation after their own await, before notifying the session.
  private async readCatalog(): Promise<number | undefined> {
    const generation = ++this.refreshGeneration;
    const current = (): boolean => generation === this.refreshGeneration;
    try {
      const selected = await this.ports.manager.selectedId();
      if (!current()) return undefined;
      const links = new Map<string, string>();
      const list = await this.ports.manager.list(links);
      if (!current()) return undefined;
      for (const item of list) {
        const pending = this.pendingRefreshErrors.get(item.id);
        if (pending === undefined) continue;
        // A confirmed broken URL has its own repair prompt. Keep any prior download failure.
        if (!sameProfileRevision(item, pending.target) ||
          (pending.code === 'url_unreadable' && item.status === 'url_unreadable') ||
          (item.lastRefreshErrorCode === pending.code && item.lastRefreshFailedAt >= item.updatedAt)) {
          this.pendingRefreshErrors.delete(item.id);
        } else {
          // list() returns detached UI metadata. Never persist a synthetic failure timestamp.
          item.lastRefreshErrorCode = pending.code;
          item.lastRefreshFailedAt = 0;
        }
      }
      this.selectedProfileId = selected;
      this.links = links;
      this.profiles = list;
      this.selectedMeta = list.find((meta: ProfileMeta): boolean => meta.id === selected);
      this.hasSelectedProfile = this.selectedMeta !== undefined &&
        this.selectedMeta.current !== null &&
        this.selectedMeta.status !== 'unreadable';
      await this.ports.onSelectedLoaded(this.selectedMeta, current);
      if (!current()) return undefined;
      this.catalogError = '';
      this.ports.onShow('profile', 'profile.loaded');
      this.emit();
      return generation;
    } catch (error) {
      if (!current()) return undefined;
      const code = error instanceof StoreError ? (error as StoreError).code : 'store_error';
      // A successful write may already have replaced the selection on disk.
      // Keep the list available for retry, but never start from its stale reference.
      this.selectedProfileId = '';
      this.selectedMeta = undefined;
      this.hasSelectedProfile = false;
      this.catalogError = code;
      // Invalidate the offline view even when selectedId() or list() failed before projection.
      try {
        await this.ports.onSelectedLoaded(undefined, current);
      } catch (projectionError) {
        // Preserve the read error and the original session's stop path if the observer fails.
        if (current()) this.ports.onShow('message', formatProfileActionLog('Clear selection failed', projectionError as Object));
      }
      if (!current()) return undefined;
      this.ports.onShow('profile', 'profile.unreadable');
      this.emit();
      // A failed read still belongs to this write unless a newer read has superseded it.
      return generation;
    }
  }

  // Capture before the picker, download or store write. A later connection never inherits this request.
  private captureSession(id?: string): ProfileSession | undefined {
    if (!this.ports.isVpnActive()) return undefined;
    const runningId = this.ports.getRunningProfileId?.() ?? '';
    if (id !== undefined && runningId && id !== runningId) return undefined;
    const current = this.ports.captureSession();
    return { runningId, current: (): boolean => !this.sessionBusy && this.ports.isVpnActive() && current() };
  }

  private async finishChange(session: ProfileSession | undefined, target: ProfileMeta, saved: string): Promise<void> {
    const item = this.profiles.find((meta: ProfileMeta): boolean => meta.id === target.id);
    if (!this.catalogError && (!item || !sameProfileRevision(item, target))) return;
    const readable = !this.catalogError && item?.status !== 'unreadable' && target.current !== null;
    if (!session || !this.ports.isVpnActive()) {
      this.notifyCatalogFailure();
      if (readable && saved) this.ports.onToast(saved);
      return;
    }
    const generation = this.refreshGeneration;
    let result: ApplyResult = 'unconfirmed';
    try {
      if (session.runningId && session.current()) {
        // A failed earlier switch can leave a different selection. Never activate it on refresh.
        if (readable && target.current && this.selectedProfileId === target.id) {
          result = await this.ports.applyProfileRevision(formatProfileRef(target.id, target.current.rev));
        } else if (await this.ports.disconnectVpn()) {
          result = 'disconnected';
        }
      }
    } catch (_error) {
      // The store commit already succeeded. An IPC error cannot establish the state of the tunnel.
      result = 'unconfirmed';
    }
    if (generation !== this.refreshGeneration) return;
    if (result === 'applied') {
      this.ports.onToast(saved ? this.ports.translate('profile_update_applied', [saved]) :
        this.ports.translate('profile_applied'));
    } else if (result === 'disconnected') {
      this.ports.onToast(this.ports.translate('profile_apply_disconnected'));
    } else if (result === 'offline') {
      if (saved) this.ports.onToast(saved);
    } else {
      this.ports.onToast(this.ports.translate('profile_apply_unconfirmed'));
    }
  }

  // Keep this separate from profileBusy: a controlled restart must be allowed to start the VPN.
  setSessionBusy(busy: boolean): void {
    if (this.sessionBusy === busy) return;
    this.sessionBusy = busy;
    this.emit();
  }

  runSelect(id: string): void {
    this.runProfile((): Promise<void> => this.select(id));
  }

  private async select(id: string): Promise<void> {
    const session = this.captureSession();
    let meta: ProfileMeta;
    try {
      meta = await this.ports.manager.select(id);
    } catch (error) {
      this.ports.onShow('message', formatProfileActionLog('Select failed', error as Object));
      this.ports.onToast(this.ports.translate('profile_selection_failed'));
      return;
    }
    if (await this.readCatalog() === this.refreshGeneration &&
      (this.catalogError || this.selectedProfileId === meta.id)) {
      await this.finishChange(session, meta, '');
    }
  }

  private async shouldSelectAfterImport(): Promise<boolean> {
    if (this.selectedProfileId.length > 0) {
      return false;
    }
    const currentSelected = await this.ports.manager.selectedId();
    return currentSelected.length === 0;
  }

  runImportLocal(): void {
    this.runProfile((): Promise<void> => this.importLocal());
  }

  private async importLocal(): Promise<void> {
    try {
      const picked = await this.ports.pickJsonFile();
      if (picked === undefined) {
        this.ports.onShow('message', 'Import cancelled');
        return;
      }
      const selectAfter = await this.shouldSelectAfterImport();
      const outcome: ProfileOperationResult = await this.ports.manager.importFile(picked.name, picked.content, selectAfter);
      const notes = formatImportNotes(outcome.notes);
      this.ports.onShow('message', `Imported${notes}`);
      await this.refresh();
    } catch (error) {
      this.importFailed('Import refused', error as Object);
    }
  }

  private importFailed(prefix: string, error: Object): void {
    const code = profileActionCode(error);
    this.ports.onShow('message', formatProfileActionLog(prefix, error));
    if (code === 'invalid_config' || code.startsWith('core_check:')) {
      this.ports.onToast(this.ports.translate('profile_import_core_failed'));
    } else {
      this.ports.onToast(code === 'store_error' ? this.ports.translate('profile_import_failed') :
        this.ports.describeError(code));
    }
  }

  private subscriptionUrlError(url: string): string {
    try {
      subscriptionHost(url);
      return '';
    } catch (_error) {
      return this.ports.describeError('invalid_url');
    }
  }

  submitAddSubscription(rawName: string, rawUrl: string, onSuccess: () => void, showInline: (message: string) => boolean): void {
    if (this.writeBlocked) {
      return;
    }
    const trimmedUrl = rawUrl.trim();
    const urlError = trimmedUrl.length === 0 ? this.ports.translate('enter_an_https_subscription_url') : this.subscriptionUrlError(trimmedUrl);
    if (urlError.length > 0) {
      showInline(urlError);
      return;
    }
    const revision = this.addDraftRevision;
    this.runProfile(async (): Promise<void> => {
      const session = this.captureSession();
      const finalName = rawName.trim() ? suggestProfileName(rawName, trimmedUrl) : '';
      try {
        const selectAfter = await this.shouldSelectAfterImport();
        const outcome = await this.ports.manager.addSubscription(finalName, trimmedUrl, selectAfter, session?.current);
        this.ports.onShow('message', `profile.subscription_added notes=${outcome.notes.length}`);
        await this.refresh();
        if (revision === this.addDraftRevision) onSuccess();
        if (!this.catalogError) this.ports.onToast(this.ports.translate('subscription_added'));
      } catch (error) {
        this.ports.onShow('message', formatProfileActionLog('Subscription failed', error as Object));
        if (revision !== this.addDraftRevision ||
          !showInline(describeProfileActionError(error as Object, this.ports.describeError))) {
          this.ports.onToast(this.ports.translate('could_not_add_subscription'));
        }
      }
    });
  }

  private async refreshSubscriptionInternal(target: ProfileMeta,
    session: ProfileSession | undefined): Promise<ProfileOperationResult | undefined> {
    const id = target.id;
    try {
      const outcome = await this.ports.manager.refreshSubscription(id, target, session?.current);
      this.pendingRefreshErrors.delete(id);
      this.ports.onShow('message', `profile.saved rev=${outcome.meta.current?.rev ?? 0}`);
      return outcome;
    } catch (error) {
      const code = profileActionCode(error as Object);
      if (code === 'stale_refresh') {
        this.pendingRefreshErrors.delete(id);
        return undefined;
      }
      // A broken URL has a separate repair prompt. Do not replace an unsaved download failure.
      const pending = this.pendingRefreshErrors.get(id);
      if (code !== 'url_unreadable' || pending === undefined || !sameProfileRevision(target, pending.target)) {
        this.pendingRefreshErrors.set(id, { target: target, code: refreshCode(code) });
      }
      this.ports.onShow('message', formatProfileActionLog('Refresh failed', error as Object));
      return undefined;
    }
  }

  refreshSingle(id: string): void {
    if (this.writeBlocked) {
      return;
    }
    const target = this.profiles.find((p: ProfileMeta): boolean => p.id === id);
    if (target === undefined) return;
    if (target.status === 'url_unreadable') {
      this.ports.onNeedsUrlFix(id);
      return;
    }
    this.runProfile(async (): Promise<void> => {
      const session = this.captureSession();
      this.refreshingProfileId = id;
      this.emit();
      try {
        const outcome = await this.refreshSubscriptionInternal(target, session);
        // Failure timestamps and error codes are stored even when the revision is unchanged.
        if (await this.readCatalog() !== this.refreshGeneration) return;
        if (outcome === undefined) {
          this.notifyCatalogFailure();
        } else {
          const changed = outcome.changed !== false;
          const affectsRunning = !session?.runningId || session.runningId === id;
          await this.finishChange(changed && affectsRunning ? session : undefined, outcome.meta, changed ?
            this.ports.translate('subscription_updated') : this.ports.translate('subscription_current'));
        }
      } finally {
        this.refreshingProfileId = '';
        this.emit();
      }
    });
  }

  refreshAll(): void {
    if (this.writeBlocked) {
      return;
    }
    const subscriptions = this.profiles.filter((p: ProfileMeta): boolean => p.source === 'subscription');
    if (subscriptions.length === 0) {
      this.ports.onToast(this.ports.translate('no_subscriptions_to_update'));
      return;
    }
    this.runProfile(async (): Promise<void> => {
      const session = this.captureSession();
      const runningId = session?.runningId ?? '';
      const activeIndex = subscriptions.findIndex((p: ProfileMeta): boolean => p.id === runningId);
      if (activeIndex >= 0) subscriptions.push(subscriptions.splice(activeIndex, 1)[0]);
      const results = new Map<string, ProfileOperationResult>();
      const failures = new Map<string, ProfileMeta>();
      for (const target of subscriptions) {
        if (target.status === 'url_unreadable') {
          failures.set(target.id, target);
          continue;
        }
        this.refreshingProfileId = target.id;
        this.emit();
        const outcome = await this.refreshSubscriptionInternal(target, session);
        if (outcome !== undefined) results.set(target.id, outcome);
        else failures.set(target.id, target);
      }
      this.refreshingProfileId = '';
      if (await this.readCatalog() !== this.refreshGeneration) return;
      if (this.catalogError) {
        const active = results.get(runningId);
        if (active && active.changed !== false) await this.finishChange(session, active.meta, '');
        else this.notifyCatalogFailure();
        return;
      }
      // A removed or replaced subscription belongs to neither the success nor the failure count.
      let okCount = 0;
      let failed = 0;
      let changedRunningMeta: ProfileMeta | undefined = undefined;
      for (const item of this.profiles) {
        const failure = failures.get(item.id);
        if (failure !== undefined && sameProfileRevision(item, failure)) failed++;
        const outcome = results.get(item.id);
        if (outcome === undefined || !sameProfileRevision(item, outcome.meta)) continue;
        okCount++;
        if (session && outcome.changed !== false && (!runningId || item.id === runningId)) {
          changedRunningMeta = outcome.meta;
        }
      }
      if (okCount + failed === 0) return;
      let message: string;
      if (okCount === 0) {
        message = this.ports.translate('updates_failed', [String(failed)]);
      } else if (failed === 0) {
        message = this.ports.translate('subscriptions_updated', [String(okCount)]);
      } else {
        message = this.ports.translate('subscription_updates_mixed', [String(okCount), String(failed)]);
      }
      if (changedRunningMeta) await this.finishChange(session, changedRunningMeta, message);
      else this.ports.onToast(message);
      this.emit();
    });
  }

  replaceLocal(id: string): void {
    this.runProfile(async (): Promise<void> => {
      const session = this.captureSession(id);
      try {
        const picked = await this.ports.pickJsonFile();
        if (picked === undefined) {
          return;
        }
        const outcome = await this.ports.manager.replaceLocalProfile(id, picked.content);
        if (await this.readCatalog() !== this.refreshGeneration) return;
        const changed = outcome.changed !== false;
        await this.finishChange(changed ? session : undefined, outcome.meta, changed ?
          this.ports.translate('reimported', [outcome.meta.name]) :
          this.ports.translate('profile_unchanged', [outcome.meta.name]));
      } catch (error) {
        this.importFailed('Reimport refused', error as Object);
      }
    });
  }

  askDelete(id: string): void {
    if (this.writeBlocked) return;
    const target = this.profiles.find((p: ProfileMeta): boolean => p.id === id);
    if (target === undefined) {
      return;
    }
    const affectsRunning = this.isRunningProfile(id);
    this.ports.confirmDelete(target.name, affectsRunning, (): void => {
      this.runProfile(async (): Promise<void> => {
        try {
          if (this.isRunningProfile(id) && !await this.ports.disconnectVpn()) {
            this.ports.onToast(this.ports.describeError('vpn_active_disconnect_required'));
            return;
          }
          await this.ports.manager.deleteProfile(id);
          this.pendingRefreshErrors.delete(id);
          this.ports.onProfileDeleted(id);
          this.ports.onShow('message', 'Profile deleted');
          await this.refresh();
          if (!this.catalogError) this.ports.onToast(this.ports.translate('profile_deleted'));
          this.emit();
        } catch (error) {
          this.ports.onShow('message', formatProfileActionLog('Delete failed', error as Object));
          const code = profileActionCode(error as Object);
          this.ports.onToast(code === 'store_error' ? this.ports.translate('profile_delete_failed') :
            this.ports.describeError(code));
        }
      });
    });
  }

  runSaveEdit(id: string, rawName: string, rawUrl: string, onSuccess: () => void, showInline: (message: string) => boolean): void {
    this.runProfile((): Promise<void> => this.saveEdit(id, rawName, rawUrl, onSuccess, showInline));
  }

  private async saveEdit(id: string, rawName: string, rawUrl: string, onSuccess: () => void,
    showInline: (message: string) => boolean): Promise<void> {
    const target = this.profiles.find((p: ProfileMeta): boolean => p.id === id);
    if (target === undefined) {
      return;
    }
    const nextName = rawName.trim();
    const nextUrl = rawUrl.trim();
    if (nextName.length === 0) {
      showInline(this.ports.translate('enter_a_profile_name'));
      return;
    }
    if (target.source === 'subscription' && target.status === 'url_unreadable' && nextUrl.length === 0) {
      showInline(this.ports.translate('replacement_url_required'));
      return;
    }
    if (target.source === 'subscription' && nextUrl.length > 0) {
      const urlError = this.subscriptionUrlError(nextUrl);
      if (urlError.length > 0) {
        showInline(urlError);
        return;
      }
    }
    const revision = this.editDraftRevision;
    try {
      const changes: ProfileEditChanges = {};
      if (nextName !== target.name) {
        changes.name = nextName;
      }
      if (target.source === 'subscription' && nextUrl.length > 0 && nextUrl !== this.subscriptionUrl(id)) {
        changes.subscriptionUrl = nextUrl;
      }
      if (changes.name !== undefined || changes.subscriptionUrl !== undefined) {
        await this.ports.manager.editProfile(target.id, changes);
        if (changes.subscriptionUrl !== undefined) this.pendingRefreshErrors.delete(target.id);
      }
      await this.refresh();
      if (!this.catalogError) this.ports.onToast(this.ports.translate('profile_updated'));
      if (revision === this.editDraftRevision) onSuccess();
    } catch (error) {
      this.ports.onShow('message', formatProfileActionLog('Edit failed', error as Object));
      if (revision !== this.editDraftRevision ||
        !showInline(describeProfileActionError(error as Object, this.ports.describeError))) {
        this.ports.onToast(this.ports.translate('could_not_save_profile'));
      }
    }
  }
}
