import { StoreError } from './Ports';
import { ProfileActionError, ProfileManager, ProfileOperationResult, suggestProfileName } from './ProfileManager';
import { formatProfileRef, ProfileEditChanges, ProfileMeta, sameProfileRevision, subscriptionHost } from './ProfileStore';

export interface UiProfileState {
  profiles: ProfileMeta[];
  selectedProfileId: string;
  selectedMeta: ProfileMeta | undefined;
  hasSelectedProfile: boolean;
  profileBusy: boolean;
  refreshingProfileId: string;
  profileErrorText: string;
  profileStatusMessage: string;
  addSheetError: string;
  editSheetError: string;
  profileText: string;
}

export interface PickedJsonFile {
  name: string;
  content: string;
}

export interface UiProfilePorts {
  manager: ProfileManager;
  describeError: (code: string) => string;
  isVpnActive: () => boolean;
  getRunningProfileId?: () => string;
  disconnectVpn: () => Promise<boolean>;
  confirmDelete: (targetName: string, active: boolean, onConfirm: () => void) => void;
  pickJsonFile: () => Promise<PickedJsonFile | undefined>;
  onNeedsUrlFix: (id: string) => void;
  onStateChange: (state: UiProfileState) => void;
  onSelectedLoaded: (meta: ProfileMeta | undefined, current: () => boolean) => Promise<void>;
  onProfileSelectedByUser?: (meta: ProfileMeta) => void;
  onProfileContentChanged?: (meta: ProfileMeta) => void;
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
      detail.startsWith('invalid:') || detail.startsWith('missing:') || detail.startsWith('unsupported:'))) {
      return detail;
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
  private profiles: ProfileMeta[] = [];
  private selectedProfileId: string = '';
  private selectedMeta: ProfileMeta | undefined = undefined;
  private hasSelectedProfile: boolean = false;
  private profileBusy: boolean = false;
  private refreshingProfileId: string = '';
  // Reading a URL or persisting failure metadata can itself fail. Keep these attempts
  // scoped to the affected subscription until the store has the result or the URL changes.
  private readonly pendingRefreshErrors = new Map<string, PendingRefreshError>();
  private catalogError: string = '';
  private actionError: string = '';
  private profileStatusMessage: string = '';
  // Drafts can change while the accepted operation still owns the storage write.
  private addDraftRevision: number = 0;
  private editDraftRevision: number = 0;
  private addSheetError: string = '';
  private editSheetError: string = '';
  private profileText: string = '当前配置：正在加载';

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
      refreshingProfileId: this.refreshingProfileId,
      profileErrorText: this.catalogError || this.actionError,
      profileStatusMessage: this.profileStatusMessage,
      addSheetError: this.addSheetError,
      editSheetError: this.editSheetError,
      profileText: this.profileText
    };
  }

  private emit(): void {
    this.ports.onStateChange(this.snapshot());
  }

  // A live tunnel may still use a revision already dropped from the store's two-version history.
  pruneRevisionCache<T>(cache: Map<string, T>, runningRef: string): void {
    if (cache.size === 0) return;
    const keep = new Set<string>();
    for (const meta of this.profiles) {
      if (meta.current !== null) keep.add(formatProfileRef(meta.id, meta.current.rev));
      if (meta.previous !== null) keep.add(formatProfileRef(meta.id, meta.previous.rev));
    }
    cache.forEach((_value: T, ref: string): void => {
      if (ref !== runningRef && !keep.has(ref)) cache.delete(ref);
    });
  }

  private notifyStatus(message: string): void {
    this.profileStatusMessage = message;
    this.ports.onToast(message);
  }

  updateAddDraft(error: string = ''): void {
    this.addDraftRevision += 1;
    if (this.addSheetError !== error) {
      this.addSheetError = error;
      this.emit();
    }
  }

  updateEditDraft(error: string = ''): void {
    this.editDraftRevision += 1;
    if (this.editSheetError !== error) {
      this.editSheetError = error;
      this.emit();
    }
  }

  clearProfileStatusMessage(): void {
    if (this.profileStatusMessage.length > 0) {
      this.profileStatusMessage = '';
      this.emit();
    }
  }

  private runProfile(action: () => Promise<void>): void {
    if (this.profileBusy) {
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
    await this.readCatalog();
  }

  // Returning a boolean would miss a newer read queued by a subscriber during emit().
  // Actions compare the completed generation after their own await, before notifying the session.
  private async readCatalog(): Promise<number | undefined> {
    const generation = ++this.refreshGeneration;
    const current = (): boolean => generation === this.refreshGeneration;
    try {
      const selected = await this.ports.manager.selectedId();
      if (!current()) return undefined;
      const list = await this.ports.manager.list();
      if (!current()) return undefined;
      for (const item of list) {
        const pending = this.pendingRefreshErrors.get(item.id);
        if (pending === undefined) continue;
        if (!sameProfileRevision(item, pending.target) ||
          (item.lastRefreshErrorCode === pending.code && item.lastRefreshFailedAt >= item.updatedAt)) {
          this.pendingRefreshErrors.delete(item.id);
        } else {
          // list() returns detached UI metadata. Never persist a synthetic failure timestamp.
          item.lastRefreshErrorCode = pending.code;
          item.lastRefreshFailedAt = 0;
        }
      }
      this.selectedProfileId = selected;
      this.profiles = list;
      this.selectedMeta = list.find((meta: ProfileMeta): boolean => meta.id === selected);
      this.hasSelectedProfile = this.selectedMeta !== undefined &&
        this.selectedMeta.current !== null &&
        this.selectedMeta.status !== 'unreadable';
      await this.ports.onSelectedLoaded(this.selectedMeta, current);
      if (!current()) return undefined;
      this.catalogError = '';
      const meta = this.selectedMeta;
      this.profileText = meta === undefined || meta.current === null ? '当前配置：未导入' :
        `当前配置：${meta.name} (r${meta.current.rev}, ${meta.current.bytes} B, ${meta.status})`;
      this.ports.onShow('profile', this.profileText);
      this.emit();
      return generation;
    } catch (error) {
      if (!current()) return undefined;
      const code = error instanceof StoreError ? (error as StoreError).code : 'store_error';
      this.catalogError = this.ports.describeError(code);
      this.profileText = `Profile: unreadable (${code})`;
      this.ports.onShow('profile', this.profileText);
      this.emit();
      return undefined;
    }
  }

  private matchesRevision(target: ProfileMeta): boolean {
    const item = this.profiles.find((meta: ProfileMeta): boolean => meta.id === target.id);
    return item !== undefined && item.status !== 'unreadable' && item.current !== null &&
      sameProfileRevision(item, target);
  }

  runSelect(id: string): void {
    this.runProfile((): Promise<void> => this.select(id));
  }

  async select(id: string): Promise<void> {
    try {
      const meta = await this.ports.manager.select(id);
      this.actionError = '';
      this.ports.onShow('message', 'profile.selected');
      if (await this.readCatalog() === this.refreshGeneration &&
        this.selectedProfileId === meta.id && this.matchesRevision(meta)) {
        this.ports.onProfileSelectedByUser?.(meta);
      }
    } catch (error) {
      this.actionError = describeProfileActionError(error as Object, this.ports.describeError);
      this.ports.onShow('message', formatProfileActionLog('Select failed', error as Object));
      this.emit();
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

  async importLocal(): Promise<void> {
    try {
      const picked = await this.ports.pickJsonFile();
      if (picked === undefined) {
        this.ports.onShow('message', 'Import cancelled');
        return;
      }
      const selectAfter = await this.shouldSelectAfterImport();
      const outcome: ProfileOperationResult = await this.ports.manager.importFile(picked.name, picked.content, selectAfter);
      this.actionError = '';
      const notes = formatImportNotes(outcome.notes);
      this.ports.onShow('message', `Imported${notes}`);
      await this.refresh();
    } catch (error) {
      this.actionError = describeProfileActionError(error as Object, this.ports.describeError);
      this.ports.onShow('message', formatProfileActionLog('Import refused', error as Object));
      this.emit();
      this.ports.onToast(this.actionError);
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

  submitAddSubscription(rawName: string, rawUrl: string, onSuccess: () => void, onAccepted?: () => void): void {
    if (this.profileBusy) {
      return;
    }
    const trimmedUrl = rawUrl.trim();
    this.addSheetError = trimmedUrl.length === 0 ? '请输入 https:// 订阅链接' : this.subscriptionUrlError(trimmedUrl);
    if (this.addSheetError.length > 0) {
      this.emit();
      return;
    }
    const revision = this.addDraftRevision;
    onAccepted?.();
    this.runProfile(async (): Promise<void> => {
      const finalName = rawName.trim() ? suggestProfileName(rawName, trimmedUrl) : '';
      try {
        const selectAfter = await this.shouldSelectAfterImport();
        const outcome = await this.ports.manager.addSubscription(finalName, trimmedUrl, selectAfter);
        this.actionError = '';
        this.ports.onShow('message', `profile.subscription_added notes=${outcome.notes.length}`);
        await this.refresh();
        if (revision === this.addDraftRevision) onSuccess();
        this.ports.onToast('订阅已添加');
      } catch (error) {
        this.ports.onShow('message', formatProfileActionLog('Subscription failed', error as Object));
        if (revision !== this.addDraftRevision) {
          this.ports.onToast('添加订阅失败');
          return;
        }
        this.addSheetError = describeProfileActionError(error as Object, this.ports.describeError);
        this.emit();
      }
    });
  }

  private async refreshSubscriptionInternal(target: ProfileMeta): Promise<ProfileOperationResult | undefined> {
    const id = target.id;
    try {
      const outcome = await this.ports.manager.refreshSubscription(id, target);
      this.pendingRefreshErrors.delete(id);
      this.ports.onShow('message', `profile.updated rev=${outcome.meta.current?.rev ?? 0}`);
      return outcome;
    } catch (error) {
      const code = profileActionCode(error as Object);
      if (code === 'stale_refresh') {
        this.pendingRefreshErrors.delete(id);
        return undefined;
      }
      this.pendingRefreshErrors.set(id, { target: target, code: code });
      this.ports.onShow('message', formatProfileActionLog('Refresh failed', error as Object));
      return undefined;
    }
  }

  refreshSingle(id: string): void {
    if (this.profileBusy) {
      return;
    }
    const target = this.profiles.find((p: ProfileMeta): boolean => p.id === id);
    if (target === undefined) return;
    if (target.status === 'url_unreadable') {
      this.ports.onNeedsUrlFix(id);
      return;
    }
    this.runProfile(async (): Promise<void> => {
      this.refreshingProfileId = id;
      this.emit();
      try {
        const outcome = await this.refreshSubscriptionInternal(target);
        // Failure timestamps and error codes are stored even when the revision is unchanged.
        if (await this.readCatalog() === this.refreshGeneration &&
          outcome !== undefined && this.matchesRevision(outcome.meta)) {
          if (outcome.changed !== false) {
            this.ports.onProfileContentChanged?.(outcome.meta);
            this.notifyStatus('订阅已更新');
          } else {
            this.notifyStatus('订阅已是最新，配置无变化');
          }
        }
      } finally {
        this.refreshingProfileId = '';
        this.emit();
      }
    });
  }

  refreshAll(): void {
    if (this.profileBusy) {
      return;
    }
    const targets = this.profiles.filter((p: ProfileMeta): boolean =>
      p.source === 'subscription' && p.status !== 'url_unreadable');
    if (targets.length === 0) {
      this.notifyStatus('暂无可直接更新的订阅（请先修复链接）');
      this.emit();
      return;
    }
    this.runProfile(async (): Promise<void> => {
      const results = new Map<string, ProfileOperationResult>();
      const failures = new Map<string, ProfileMeta>();
      for (const target of targets) {
        this.refreshingProfileId = target.id;
        this.emit();
        const outcome = await this.refreshSubscriptionInternal(target);
        if (outcome !== undefined) results.set(target.id, outcome);
        else failures.set(target.id, target);
      }
      this.refreshingProfileId = '';
      if (await this.readCatalog() !== this.refreshGeneration) return;
      // A removed or replaced subscription belongs to neither the success nor the failure count.
      let okCount = 0;
      let changedCount = 0;
      let failed = 0;
      let changedRunningMeta: ProfileMeta | undefined = undefined;
      for (const item of this.profiles) {
        const failure = failures.get(item.id);
        if (failure !== undefined && sameProfileRevision(item, failure)) failed++;
        const outcome = results.get(item.id);
        if (outcome === undefined || !sameProfileRevision(item, outcome.meta)) continue;
        okCount++;
        if (outcome.changed !== false) {
          changedCount++;
          if (item.status !== 'unreadable' && this.isRunningProfile(item.id)) changedRunningMeta = outcome.meta;
        }
      }
      if (changedRunningMeta !== undefined) {
        this.ports.onProfileContentChanged?.(changedRunningMeta);
      }
      const total = okCount + failed;
      if (total === 0) return;
      if (okCount === 0) {
        this.notifyStatus(`${failed} 个订阅全部更新失败`);
      } else if (failed > 0) {
        const changed = changedCount > 0 ? `${changedCount} 个有变化，` : '';
        const unchanged = okCount > changedCount ? `${okCount - changedCount} 个无变化，` : '';
        this.notifyStatus(`${changed}${unchanged}${failed} 个失败`);
      } else {
        this.notifyStatus(changedCount > 0 ?
          `已更新 ${okCount}/${total} 个订阅（${changedCount} 个有变化）` :
          `已检查 ${okCount}/${total} 个订阅，配置均无变化`);
      }
      this.emit();
    });
  }

  replaceLocal(id: string): void {
    this.runProfile(async (): Promise<void> => {
      try {
        const picked = await this.ports.pickJsonFile();
        if (picked === undefined) {
          return;
        }
        const outcome = await this.ports.manager.replaceLocalProfile(id, picked.content);
        this.actionError = '';
        if (await this.readCatalog() !== this.refreshGeneration || !this.matchesRevision(outcome.meta)) return;
        if (outcome.changed !== false) {
          this.ports.onProfileContentChanged?.(outcome.meta);
          this.notifyStatus(`已重新导入 ${outcome.meta.name}`);
        } else {
          this.notifyStatus(`${outcome.meta.name} 内容无变化`);
        }
      } catch (error) {
        this.actionError = describeProfileActionError(error as Object, this.ports.describeError);
        this.ports.onShow('message', formatProfileActionLog('Reimport refused', error as Object));
        this.emit();
        this.ports.onToast(this.actionError);
      }
    });
  }

  rollback(id: string): void {
    this.runProfile(async (): Promise<void> => {
      try {
        const outcome = await this.ports.manager.rollback(id);
        this.pendingRefreshErrors.delete(id);
        this.actionError = '';
        this.ports.onShow('message', `profile.rolled_back rev=${outcome.meta.current?.rev ?? 0}`);
        if (await this.readCatalog() !== this.refreshGeneration || !this.matchesRevision(outcome.meta)) return;
        this.ports.onProfileContentChanged?.(outcome.meta);
        this.notifyStatus('已恢复上一可用配置');
        this.emit();
      } catch (error) {
        this.actionError = describeProfileActionError(error as Object, this.ports.describeError);
        this.ports.onShow('message', formatProfileActionLog('Rollback failed', error as Object));
        this.emit();
      }
    });
  }

  askDelete(id: string): void {
    const target = this.profiles.find((p: ProfileMeta): boolean => p.id === id);
    if (target === undefined) {
      return;
    }
    const affectsRunning = this.isRunningProfile(id);
    this.ports.confirmDelete(target.name, affectsRunning, (): void => {
      this.runProfile(async (): Promise<void> => {
        if (this.isRunningProfile(id)) {
          const stopped = await this.ports.disconnectVpn();
          if (!stopped) {
            this.actionError = '请先断开当前 VPN 连接后再试';
            this.emit();
            return;
          }
        }
        try {
          await this.ports.manager.deleteProfile(id);
          this.pendingRefreshErrors.delete(id);
          this.ports.onProfileDeleted(id);
          this.actionError = '';
          this.ports.onShow('message', 'Profile deleted');
          await this.refresh();
          this.notifyStatus('配置已删除');
          this.emit();
        } catch (error) {
          this.actionError = describeProfileActionError(error as Object, this.ports.describeError);
          this.ports.onShow('message', formatProfileActionLog('Delete failed', error as Object));
          this.emit();
        }
      });
    });
  }

  runSaveEdit(id: string, rawName: string, rawUrl: string, onSuccess: () => void, onAccepted?: () => void): void {
    this.runProfile((): Promise<void> => this.saveEdit(id, rawName, rawUrl, onSuccess, onAccepted));
  }

  async saveEdit(id: string, rawName: string, rawUrl: string, onSuccess: () => void,
    onAccepted?: () => void): Promise<void> {
    const target = this.profiles.find((p: ProfileMeta): boolean => p.id === id);
    if (target === undefined) {
      return;
    }
    const nextName = rawName.trim();
    const nextUrl = rawUrl.trim();
    if (nextName.length === 0) {
      this.editSheetError = '配置名称不能为空';
      this.emit();
      return;
    }
    if (target.source === 'subscription' && target.status === 'url_unreadable' && nextUrl.length === 0) {
      this.editSheetError = '原链接已不可读，请输入新的 https:// 订阅链接';
      this.emit();
      return;
    }
    if (target.source === 'subscription' && nextUrl.length > 0) {
      this.editSheetError = this.subscriptionUrlError(nextUrl);
      if (this.editSheetError.length > 0) {
        this.emit();
        return;
      }
    }
    const revision = this.editDraftRevision;
    this.editSheetError = '';
    onAccepted?.();
    try {
      const changes: ProfileEditChanges = {};
      if (nextName !== target.name) {
        changes.name = nextName;
      }
      if (target.source === 'subscription' && nextUrl.length > 0) {
        changes.subscriptionUrl = nextUrl;
      }
      if (changes.name !== undefined || changes.subscriptionUrl !== undefined) {
        await this.ports.manager.editProfile(target.id, changes);
        if (changes.subscriptionUrl !== undefined) this.pendingRefreshErrors.delete(target.id);
      }
      this.actionError = '';
      this.notifyStatus('配置已更新');
      await this.refresh();
      if (revision === this.editDraftRevision) onSuccess();
    } catch (error) {
      this.ports.onShow('message', formatProfileActionLog('Edit failed', error as Object));
      if (revision !== this.editDraftRevision) {
        this.ports.onToast('保存配置失败');
        return;
      }
      this.editSheetError = describeProfileActionError(error as Object, this.ports.describeError);
      this.emit();
    }
  }
}
