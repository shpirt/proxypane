import { systemDateTime } from '@kit.BasicServicesKit';
import { CoreHandoff } from './CoreHandoff';
import { common, Want } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { vpnExtension } from '@kit.NetworkKit';
import { appLog, controlLog, profileLog } from '@proxypane/vpn/HarmonyLog';
import {
  tr, AppProxyView, ConnectionCounts, ConnectionArgs, ConnectionRecord, CONTROL_SOCKET, ControlSessionClient,
  CoreDescriptor, isControlEnabled, LogPage, ProfileRoutingCapabilities, ProcessEventKind,
  ProcessGroup, projectVpnNotification, SessionPolicy, SessionPreferences,
  SessionPreferencesStore, UiNodesController, UiNodesState, UiAppProxyEditor, UiConnectionsController,
  UiConnectionsState, UiSessionCoordinator, UiSessionState, VpnNotificationController, VpnNotificationSpec,
  VpnNotificationState
} from '@proxypane/contract';
import { UiProfileController, UiProfileState } from '@proxypane/profile-store';
import { EntryLifecycle } from './EntryLifecycle';
import { appendLifecycleLog, clearLifecycleLog, readLifecycleLog } from './LifecycleLog';
import { bindAppCore, SelfInfo, selfInfo, VPN_ABILITY } from './ControlRevision';
import { HarmonyPreferencesStorage } from './HarmonyPreferencesStorage';
import { VpnAuthObserver } from './VpnAuthObserver';
import { HarmonyNotificationPort } from '../notification/HarmonyNotificationPort';
import { LogSession } from './LogSession';
import { createControlClient, nodeCommands, sessionCommands } from './HarmonyControlAdapters';
import { ProfileBinding } from './ProfileBinding';

const CONNECT_DEADLINE_MS = 10000;

interface EntryPorts {
  notify: (message: string) => void;
  currentTab: () => number;
  paused: () => boolean;
  onConnections: (state: UiConnectionsState) => void;
  onSession: (state: UiSessionState) => void;
  onProfile: (state: UiProfileState) => void;
  onNodes: (state: UiNodesState) => void;
  onOfflineRevision: (ref: string) => void;
  onEdit: (id: string) => void;
  onRequestExit: () => void;
  confirmDelete: (name: string, active: boolean, onConfirm: () => void) => void;
  onNotification: (state: VpnNotificationState) => void;
  onPreferences: (state: SessionPreferences) => void;
  onAppProxy: (view: AppProxyView) => void;
}

// Owns the control channel and its consumers for one entry. The VPN extension
// owns the tunnel and can remain alive across UI destruction and reattachment.
export class EntryRuntime {
  private readonly ports: EntryPorts;
  readonly coreDescriptor: CoreDescriptor = bindAppCore();
  appProxyEditor: UiAppProxyEditor | undefined = undefined;
  context: common.UIAbilityContext | undefined = undefined;
  private profiles: ProfileBinding | undefined = undefined;
  self: SelfInfo | undefined = undefined;
  prefs: SessionPreferencesStore | undefined = undefined;
  notifications: VpnNotificationController | undefined = undefined;
  private authObserver: VpnAuthObserver | undefined = undefined;
  sessionCtrl: UiSessionCoordinator | undefined = undefined;
  nodesCtrl: UiNodesController | undefined = undefined;
  get profileCtrl(): UiProfileController | undefined {
    return this.profiles?.controller;
  }

  private readonly client: ControlSessionClient = createControlClient(
    (): UiSessionCoordinator | undefined => this.lifecycle.disposed ? undefined : this.sessionCtrl,
    (): void => {
      if (!this.lifecycle.disposed) this.logs.reader.observeEpoch(this.client.currentEpoch);
    }
  );
  readonly connectionsCtrl: UiConnectionsController = new UiConnectionsController({
    counts: (): Promise<ConnectionCounts> => this.client.connectionCounts(),
    list: (current: () => boolean): Promise<ConnectionRecord[]> => this.client.listConnections(current),
    change: (args: ConnectionArgs): Promise<void> => this.client.changeConnections(args),
    publish: (state: UiConnectionsState): void => {
      if (!this.lifecycle.disposed) this.ports.onConnections(state);
    },
    onChangeError: (key: string): void => {
      if (this.lifecycle.foreground) this.ports.notify(tr(key));
    },
    onPublishError: (): void => appLog.warn('Connections state publish failed')
  });
  private readonly processRun: string = util.generateRandomUUID(true).toLowerCase();
  private readonly handoff: CoreHandoff = new CoreHandoff(this.processRun);

  async requestCore(target: string): Promise<string> {
    if (!this.context || !this.self || !this.sessionCtrl) return 'unavailable';
    return this.handoff.request(target, this.coreDescriptor.coreId, this.context, this.self.bundleName, this.sessionCtrl,
      (): boolean => this.lifecycle.foreground);
  }

  readonly logs: LogSession = new LogSession({
    now: (): number => systemDateTime.getUptime(systemDateTime.TimeType.STARTUP),
    activeEpoch: (): string => this.lifecycle.logsActive &&
      this.client.connected && this.isSessionConnected() ? this.client.currentEpoch : '',
    pull: (cursor: number, limit: number): Promise<LogPage> => this.client.pullLogs(cursor, limit),
    clearThrough: (cursor: number): Promise<LogPage> => this.client.pullLogs(cursor, 1, true),
    foreground: (): boolean => this.lifecycle.foreground,
    readHistory: (): ProcessGroup[] => readLifecycleLog(this.context?.filesDir),
    clearHistory: (): void => { clearLifecycleLog(this.context?.filesDir); },
    onPublishError: (): void => appLog.warn('Log state publish failed')
  });
  readonly lifecycle: EntryLifecycle = new EntryLifecycle({
    syncConnections: (): void => { this.syncConnections(); },
    resumeSession: (): void => { this.sessionCtrl?.syncOnForeground(); },
    pauseSession: (): void => { this.sessionCtrl?.pauseForegroundSync(); },
    refreshPermission: (): void => {
      this.notifications?.refreshPermission().catch(() => appLog.warn('Notification query failed'));
    },
    refreshProcessHistory: (): void => { this.logs.refreshHistory(); },
    resumeLogs: (): void => { this.logs.resume(); },
    stopLogs: (): void => { this.logs.reader.stop(); },
    disposeLogs: (): void => { this.logs.dispose(); }
  });

  constructor(ports: EntryPorts) {
    this.ports = ports;
  }

  private initControllers(): void {
    this.sessionCtrl = new UiSessionCoordinator({
      coreDescriptor: this.coreDescriptor,
      client: sessionCommands(this.client),
      getEndpoint: (): string => this.endpoint(),
      getRevision: (): string => this.self?.revision ?? '',
      getSelectedProfileRef: (): string => this.profiles?.selectedRef() ?? '',
      startVpnExtension: async (attempt: number): Promise<void> => {
        const self = this.self;
        if (self === undefined || this.lifecycle.disposed) {
          throw new Error('self_unavailable');
        }
        const ticket = this.context ? this.handoff.issueLaunch(this.context.filesDir) : '';
        if (!ticket) throw new Error('handoff_pending');
        const want: Want = { bundleName: self.bundleName, abilityName: VPN_ABILITY,
          parameters: { ppLaunch: ticket } };
        this.authObserver?.arm(attempt);
        await vpnExtension.startVpnExtensionAbility(want);
      },
      validateProfilePolicy: async (policy: SessionPolicy, ref: string): Promise<string> =>
        this.profiles ? this.profiles.validate(policy, ref) : 'store_error',
      persistPolicy: async (policy: SessionPolicy, feedback: 'store' | 'caller' = 'store'): Promise<boolean> => {
        return this.prefs !== undefined ? await this.prefs.updatePolicy(policy, feedback) : false;
      },
      persistNodeSelection: async (profileId: string, groupId: string, nodeId: string): Promise<boolean> => {
        return this.prefs !== undefined ? await this.prefs.setNodeSelection(profileId, groupId, nodeId, 'caller') : false;
      },
      generateOperationId: (): string => util.generateRandomUUID(true).toLowerCase(),
      delay: (ms: number): Promise<void> => new Promise<void>((resolve: () => void): void => {
        setTimeout((): void => { resolve(); }, ms);
      }),
      onStateChange: (state: UiSessionState): void => {
        if (this.lifecycle.disposed) return;
        this.profiles?.onSessionChange(state);
        this.ports.onSession(state);
        this.syncConnections();
      },
      onPolicyError: (key: string): void => {
        if (this.lifecycle.foreground) this.ports.notify(tr(key));
      },
      // Diagnostic messages may contain user data. Never forward them to the UI.
      onShow: (_kind: string, message: string): void => {
        if (message === 'session.attach_failed') controlLog.warn('Session attach failed');
        if (message === 'session.disconnect_failed') controlLog.warn('Session disconnect failed');
      },
      onNotificationSync: (): void => { this.syncNotification(); },
      onNotificationReconcileStartup: (): void => {
        this.notifications?.reconcileStartup(this.currentNotificationSpec()).catch((): void => {
          appLog.warn('Notification reconciliation failed');
        });
      },
      onResetLogs: (): void => { this.resetLogs(); },
      onProcessEvent: (attempt: number, kind: ProcessEventKind, epoch?: string): void => {
        if (this.lifecycle.disposed) return;
        const key = attempt > 0 ? this.processRun + '-' + attempt : '';
        appendLifecycleLog(this.context?.filesDir, 'ui', kind, key, epoch);
        this.logs.refreshHistory(kind === 'requested' || kind === 'connected' ? key : undefined);
      },
      onAutoLogSync: (shouldRun: boolean): void => {
        if (this.lifecycle.disposed) return;
        if (shouldRun) {
          this.logs.reader.resume(this.logs.automatic);
        } else {
          this.logs.reader.stop();
        }
      },
      onRoutingRead: (state: 'loading' | 'error'): void => { this.nodesCtrl?.setRoutingReadState(state); },
      onNodesRefresh: (ifEmptyOnly: boolean): void => {
        if (!this.lifecycle.disposed && isControlEnabled(this.coreDescriptor, 'groups')) {
          this.nodesCtrl?.runLoadGroups(ifEmptyOnly);
        }
      },
      reflectSelection: (groupId: string, nodeId: string, online: boolean): void => {
        this.nodesCtrl?.reflectSelection(groupId, nodeId, online);
      },
      takeOverSelection: (groupId: string, preservePending: boolean): Promise<boolean> | undefined =>
        this.nodesCtrl?.takeOverSelection(groupId, preservePending),
      onNodesClear: (): void => { this.nodesCtrl?.clearRuntime(); },
      onReplaySavedNodes: (opId: string, profileId: string, profileRef: string, epoch: string,
        policySelector: string): void => {
        this.nodesCtrl?.replaySavedSelections(opId, profileId, profileRef, epoch, policySelector).catch((): void => {
          profileLog.warn('Node selection replay failed');
        });
      },
      onRequestGlobalExitSheet: (): void => { if (!this.lifecycle.disposed) this.ports.onRequestExit(); },
      loadProfileRouting: async (ref: string): Promise<ProfileRoutingCapabilities | undefined> =>
        this.profiles?.loadCapabilities(ref),
      resolveProfileRouting: (_profileId: string, profileRef: string): ProfileRoutingCapabilities | undefined =>
        this.profiles?.capabilities(profileRef),
      isProfileOperationBusy: (): boolean => this.profileCtrl?.snapshot().profileBusy ?? false,
      connectDeadlineMs: CONNECT_DEADLINE_MS,
      launchReadiness: (): string => this.context ? this.handoff.launchReadiness(this.context.filesDir) : 'blocked'
    });

    this.nodesCtrl = new UiNodesController({
      coreDescriptor: this.coreDescriptor,
      client: nodeCommands(this.client),
      isSessionConnected: (): boolean => this.isSessionConnected(),
      getSelectedProfileRef: (): string => this.profiles?.selectedRef() ?? '',
      getSelectedProfileId: (): string => this.profileCtrl?.snapshot().selectedProfileId ?? '',
      getRunningProfileId: (): string => this.sessionCtrl?.getRunningProfileId() ?? '',
      getRunningProfileRef: (): string => this.sessionCtrl?.getRunningProfileRef() ?? '',
      getOperationId: (): string => this.sessionCtrl?.getOperationId() ?? '',
      getEpoch: (): string => this.sessionCtrl?.getEpoch() ?? '',
      getSelectedRouting: (): ProfileRoutingCapabilities | undefined => this.sessionCtrl?.getSelectedRouting(),
      canSelectNode: (): boolean => this.sessionCtrl?.canSelectNode() ?? false,
      isGlobalSelectionBusy: (groupId: string): boolean => this.sessionCtrl?.isGlobalSelectionBusy(groupId) ?? false,
      retryRunningRouting: (): void => { this.sessionCtrl?.retryRunningRouting(); },
      getActiveRouting: (): ProfileRoutingCapabilities | undefined => this.sessionCtrl?.activeProfileRouting(),
      getSavedNodeSelections: (profileId: string): Record<string, string> =>
        this.prefs !== undefined ? this.prefs.nodeSelectionsFor(profileId) : {},
      persistNodeSelection: async (profileId: string, groupId: string, nodeId: string): Promise<boolean> => {
        return this.prefs !== undefined ? await this.prefs.setNodeSelection(profileId, groupId, nodeId, 'caller') : false;
      },
      onGlobalOutboundSelected: (nodeId: string, online: boolean): void => {
        this.sessionCtrl?.onGlobalOutboundSelected(nodeId, online);
      },
      onStateChange: (state: UiNodesState): void => { if (!this.lifecycle.disposed) this.ports.onNodes(state); },
      onToast: (msg: string): void => { if (this.lifecycle.foreground) this.ports.notify(msg); },
      onLog: (event: string, count?: number): void => {
        if (event === 'replay_failed') profileLog.warn('Node selection replay failed');
        else if (event === 'groups_loaded') profileLog.info('Node groups loaded', count);
        else if (event === 'probe_complete') profileLog.info('Successful node probes', count);
      }
    });

    if (!this.context || !this.prefs || !this.self) throw new Error('profile_dependencies_unavailable');
    this.profiles = new ProfileBinding({
      context: this.context, selfBundle: this.self.bundleName, session: this.sessionCtrl, nodes: this.nodesCtrl,
      preferences: this.prefs,
      disposed: (): boolean => this.lifecycle.disposed,
      confirmDelete: this.ports.confirmDelete,
      onProfile: (state: UiProfileState): void => { this.ports.onProfile(state); },
      onEdit: (id: string): void => { this.ports.onEdit(id); },
      onOfflineRevision: (ref: string): void => { this.ports.onOfflineRevision(ref); },
      notify: (message: string): void => {
        if (this.lifecycle.foreground) this.ports.notify(message);
      },
      onShow: (_kind: string, message: string): void => {
        if (message === 'profile.cleanup_failed') profileLog.warn('Profile cleanup failed');
      }
    });
  }

  private bootTimer: number | undefined = undefined;

  start(context: common.UIAbilityContext): void {
    if (this.context || this.lifecycle.disposed) return;
    this.context = context;
    this.finishStart(0);
  }

  private finishStart(retry: number): void {
    if (!this.context || this.lifecycle.disposed) return;
    try {
      if (retry === 0) {
        this.context.eventHub.on('pp:foreground', this.lifecycle.onAbilityForeground);
        this.context.eventHub.on('pp:background', this.lifecycle.hide);
        this.self = selfInfo(this.coreDescriptor);
      }
      if (!this.self?.revision) throw new Error('core_binding_unavailable');
      const result = this.handoff.boot(this.context.filesDir);
      if (result === 'busy' && retry < 4) {
        this.bootTimer = setTimeout((): void => {
          this.bootTimer = undefined;
          this.finishStart(retry + 1);
        }, 25);
        return;
      }
      if (result !== 'ok') throw new Error(result);
      this.prefs = new SessionPreferencesStore(new HarmonyPreferencesStorage(this.context), (): void => {
        if (this.lifecycle.foreground) this.ports.notify(tr('settings_save_failed'));
      }, (): void => {
        if (this.lifecycle.foreground) this.ports.notify(tr('settings_read_failed'));
      });
      this.notifications = new VpnNotificationController(
        new HarmonyNotificationPort(this.context, this.self.bundleName),
        (state: VpnNotificationState): void => {
          if (!this.lifecycle.disposed) this.ports.onNotification(state);
        }
      );
      this.authObserver = new VpnAuthObserver((attempt: number, granted: boolean): void => {
        if (!this.lifecycle.disposed) this.sessionCtrl?.handleAuthResult(attempt, granted);
      });
      this.initControllers();
    } catch (_error) {
      appLog.error('Entry setup failed');
      const loadFailed = _error instanceof Error && _error.message === 'core_load_failed';
      this.ports.notify(tr(loadFailed ? 'error_core_load' : 'initialization_failed'));
      this.dispose();
      return;
    }
    this.loadInitialState().catch((): void => {
      if (!this.lifecycle.disposed) this.ports.notify(tr('initial_load_failed'));
    });
    this.sessionCtrl?.runAttach();
  }

  dispose(): void {
    if (this.lifecycle.disposed) return;
    if (this.bootTimer !== undefined) {
      clearTimeout(this.bootTimer);
      this.bootTimer = undefined;
    }
    this.handoff.cancel();
    this.lifecycle.dispose();
    this.connectionsCtrl.dispose();
    this.appProxyEditor?.dispose();
    this.unbind('pp:foreground', this.lifecycle.onAbilityForeground);
    this.unbind('pp:background', this.lifecycle.hide);
    this.sessionCtrl?.dispose();
    this.nodesCtrl?.dispose();
    this.authObserver?.dispose();
    this.notifications?.dispose();
    this.client.close().catch((): void => {
      controlLog.warn('Control channel close failed');
    });
  }

  private unbind(event: string, listener: () => void): void {
    try {
      this.context?.eventHub.off(event, listener);
    } catch (_error) {
      appLog.warn('Failed to remove entry listener');
    }
  }

  private async loadInitialState(): Promise<void> {
    if (this.prefs !== undefined) {
      const loaded = await this.prefs.load();
      if (this.lifecycle.disposed) return;
      this.ports.onPreferences(loaded);
      if (this.sessionCtrl !== undefined && this.self !== undefined) {
        this.sessionCtrl.applyLoadedPolicy(loaded.policy);
        this.appProxyEditor = new UiAppProxyEditor(this.sessionCtrl, this.prefs,
          (view: AppProxyView): void => { if (!this.lifecycle.disposed) this.ports.onAppProxy(view); },
          (message: string): void => { this.ports.notify(message); }, this.self.bundleName);
      }
    }
    await this.profileCtrl?.refresh();
  }

  private endpoint(): string {
    return `${this.context?.filesDir ?? ''}/${CONTROL_SOCKET}`;
  }

  private resetLogs(): void {
    this.logs.reader.reset();
    this.sessionCtrl?.resetReplayOp();
  }

  connectionSession(): string {
    if (!this.isSessionConnected() || !isControlEnabled(this.coreDescriptor, 'connections') || !this.client.currentEpoch) return '';
    return `${this.client.currentEpoch}/${this.sessionCtrl?.getOperationId() ?? ''}`;
  }

  syncConnections(): void {
    if (this.lifecycle.disposed) return;
    this.connectionsCtrl.sync(this.connectionSession(),
      this.lifecycle.connectionView(this.ports.currentTab(), this.ports.paused()));
  }

  private isSessionConnected(): boolean {
    return !this.lifecycle.disposed && (this.sessionCtrl?.isSessionConnected() ?? false);
  }

  private currentNotificationSpec(): VpnNotificationSpec {
    const state = this.sessionCtrl?.snapshot();
    return projectVpnNotification(this.sessionCtrl?.effectiveStatus() ?? 'disconnected',
      state?.snapshotView, this.coreDescriptor.coreId, state?.routingMode ?? 'rule');
  }

  refreshLanguage(): void {
    if (this.lifecycle.disposed) return;
    if (this.sessionCtrl) this.ports.onSession(this.sessionCtrl.snapshot());
    if (this.profileCtrl) this.ports.onProfile(this.profileCtrl.snapshot());
    this.syncNotification();
  }

  private syncNotification(): void {
    this.notifications?.sync(this.currentNotificationSpec()).catch((): void => {
      appLog.warn('Notification sync failed');
    });
  }
}
