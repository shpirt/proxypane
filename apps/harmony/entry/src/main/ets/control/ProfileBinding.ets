import { common } from '@kit.AbilityKit';
import {
  tr, describeUserError, NodeGroup, ProfileRoutingCapabilities, SessionPolicy, SessionPreferencesStore, UiNodesController,
  UiSessionCoordinator, UiSessionState, sessionCommandBusy, savedSharedMember
} from '@proxypane/contract';
import { analyzeProfileGroups, analyzeProfileRouting, checkProfile, CORE_DIALECT, CORE_FAMILY, CORE_ID } from '@proxypane/vpn';
import {
  formatProfileRef, PickedJsonFile, ProfileFormat, ProfileMeta, ProfileStore, UiProfileController, UiProfileState
} from '@proxypane/profile-store';
import { openProfileStore } from '@proxypane/profile-store/harmony/HarmonyStore';
import { createProfileManager, pickProfile } from './HarmonyProfileAccess';

const PROFILE_FORMAT: ProfileFormat = { family: CORE_FAMILY, dialect: CORE_DIALECT };

interface ProfileBindingPorts {
  context: common.UIAbilityContext;
  session: UiSessionCoordinator;
  nodes: UiNodesController;
  preferences: SessionPreferencesStore;
  disposed: () => boolean;
  confirmDelete: (name: string, active: boolean, onConfirm: () => void) => void;
  onEdit: (id: string) => void;
  onProfile: (state: UiProfileState) => void;
  onOfflineRevision: (ref: string) => void;
  notify: (message: string) => void;
  onShow: (kind: string, message: string) => void;
}

// Each entry owns its projection cache and shares the sandbox writer. Running revisions may outlive the selected revision.
export class ProfileBinding {
  readonly controller: UiProfileController;
  private readonly store: ProfileStore;
  private readonly ports: ProfileBindingPorts;
  private readonly routing = new Map<string, ProfileRoutingCapabilities>();

  constructor(ports: ProfileBindingPorts) {
    this.ports = ports;
    this.store = openProfileStore(ports.context);
    // A late write from a disposed entry cannot establish that the replacement entry is idle.
    const inUse = (): boolean => this.storageInUse();
    const runningId = (): string => ports.disposed() ? '' : ports.session.getRunningProfileId();
    const manager = createProfileManager(this.store, ports.context.filesDir, inUse, runningId);
    this.controller = new UiProfileController({
      manager: manager,
      translate: tr,
      describeError: (code: string): string => describeUserError(code),
      isVpnActive: inUse,
      getRunningProfileId: runningId,
      disconnectVpn: (): Promise<boolean> => ports.session.disconnectVpn(),
      confirmDelete: ports.confirmDelete,
      pickJsonFile: (): Promise<PickedJsonFile | undefined> => pickProfile(ports.context),
      onNeedsUrlFix: (id: string): void => {
        if (!ports.disposed()) ports.onEdit(id);
      },
      onStateChange: (state: UiProfileState): void => {
        if (!ports.disposed()) ports.onProfile(state);
      },
      onSelectedLoaded: async (meta: ProfileMeta | undefined, current: () => boolean): Promise<void> => {
        if (ports.disposed()) return;
        try {
          await this.projectSelectedProfile(meta, current);
        } finally {
          if (!ports.disposed() && current()) {
            this.controller.pruneRevisionCache(this.routing, ports.session.getRunningProfileRef());
          }
        }
      },
      onProfileSelectedByUser: (meta: ProfileMeta): void => {
        if (!ports.disposed() && ports.session.isSessionConnected() && meta.id !== ports.session.getRunningProfileId()) {
          ports.session.runReloadSelectedProfile();
        }
      },
      onProfileContentChanged: (meta: ProfileMeta): void => {
        if (!ports.disposed() && ports.session.isSessionConnected() &&
          meta.id === ports.session.getRunningProfileId() && meta.id === this.controller.snapshot().selectedProfileId) {
          ports.session.runReloadSelectedProfile();
        }
      },
      onProfileDeleted: (id: string): void => {
        ports.preferences.removeProfile(id).catch(() => { ports.notify(tr('node_preferences_remove_failed')); });
      },
      onShow: ports.onShow,
      onToast: ports.notify
    });
  }

  private wasActive: boolean = true;

  private storageInUse(): boolean {
    const session = this.ports.session;
    return this.ports.disposed() || session.isVpnSessionActive() || session.getRunningProfileRef() !== '';
  }

  onSessionChange(state: UiSessionState): void {
    // A restart can return Starting before the service confirms the running profile.
    this.controller.setSelectionBusy(sessionCommandBusy(state) || state.launchingService ||
      state.snapshotView?.session.state === 'Starting' || state.profileSwitch?.phase === 'reconnecting');
    const active = this.storageInUse();
    if (this.wasActive && !active) {
      this.store.sweep([CORE_ID], (): boolean => this.storageInUse()).catch((): void => {
        if (!this.ports.disposed()) this.ports.onShow('message', 'profile.cleanup_failed');
      });
    }
    this.wasActive = active;
  }

  selectedRef(): string {
    const meta = this.controller.snapshot().selectedMeta;
    return meta?.current ? formatProfileRef(meta.id, meta.current.rev) : '';
  }

  capabilities(ref: string): ProfileRoutingCapabilities | undefined {
    return this.routing.get(ref);
  }

  async loadCapabilities(ref: string): Promise<ProfileRoutingCapabilities | undefined> {
    const body = await this.store.readBody(ref, PROFILE_FORMAT);
    if (this.ports.disposed() || this.ports.session.getRunningProfileRef() !== ref) return undefined;
    const caps = analyzeProfileRouting(body);
    this.routing.set(ref, caps);
    return caps;
  }

  async validate(policy: SessionPolicy, ref: string): Promise<string> {
    if (!ref) return '';
    try {
      const checked = checkProfile(await this.store.readBody(ref, PROFILE_FORMAT), policy);
      return checked.ok ? '' : checked.code;
    } catch (_error) {
      return 'store_error';
    }
  }

  private async projectSelectedProfile(meta: ProfileMeta | undefined, current: () => boolean): Promise<void> {
    const ports = this.ports;
    if (meta?.current) {
      const ref = formatProfileRef(meta.id, meta.current.rev);
      let caps: ProfileRoutingCapabilities;
      let groups: NodeGroup[];
      try {
        const body = await this.store.readBody(ref, PROFILE_FORMAT);
        if (ports.disposed() || !current()) return;
        caps = analyzeProfileRouting(body);
        groups = analyzeProfileGroups(body);
      } catch (error) {
        if (ports.disposed() || !current()) return;
        this.clearProjection(meta.id);
        throw error as Error;
      }
      this.routing.set(ref, caps);
      const saved = ports.preferences.nodeSelectionsFor(meta.id);
      ports.session.setSelectedProfile(meta.id, caps, savedSharedMember(caps, groups, saved));
      ports.onOfflineRevision(ref);
      ports.nodes.projectOfflineGroups(groups, caps, saved);
    } else {
      this.clearProjection(meta?.id ?? '');
    }
  }

  private clearProjection(id: string): void {
    this.ports.session.setSelectedProfile(id, undefined);
    this.ports.onOfflineRevision('');
    this.ports.nodes.clearOfflineGroups();
  }
}
