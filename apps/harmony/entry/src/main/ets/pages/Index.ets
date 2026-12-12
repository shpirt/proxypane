import { common, Want } from '@kit.AbilityKit';
import { SymbolGlyphModifier, uiObserver } from '@kit.ArkUI';
import { util } from '@kit.ArkTS';
import { BusinessError, pasteboard } from '@kit.BasicServicesKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { HdsTabs, HdsTabsController, hdsMaterial } from '@kit.UIDesignKit';
import bridge from 'libproxypane.so';
import {
  AppProxyMode, buildDiagnosticReport, ConnectionCounts, ConnectionArgs, ConnectionRecord, ConnectionSortMode, ConnectionStateFilter,
  ConnectionStatus, CONTROL_SOCKET, ControlSessionClient, CoreDescriptor, countConnections, describeUserError,
  DnsStrategy, formatAppProxySummary, formatLogLevel, isConnectionActive, isControlEnabled, LogEntry, LogLevel,
  MAX_APP_BUNDLES, NodeGroup, visibleLogs,
  NodeLayoutMode, NodeSortMode, NotificationPermission, ProbeArgs, ProbePage, ProfileRoutingCapabilities,
  formatClockTime, ProcessEventKind, ProcessGroup, projectVpnNotification, RoutingMode, sameAppProxyPolicy, ServiceSnapshot, SessionPolicy, SessionPreferencesStore,
  StopResult, StructuredLatency, ThemeMode, TrafficSnapshot, UiNodesClient, UiNodesController, UiNodesState,
  UiSessionClientLike, UiSessionCoordinator, UiSessionState, unavailableCoreDescriptor, validProbeUrl,
  VpnNotificationController, VpnNotificationSpec, VpnNotificationState
} from '@proxypane/contract';
import {
  analyzeProfileGroups, analyzeProfileRouting, buildCoreDescriptor, CORE_DIALECT, CORE_FAMILY, CORE_ID, checkProfile,
  deriveProfileCheck, MAX_CONFIG_BYTES
} from '@proxypane/vpn';
import {
  ChunkedReadError, formatProfileRef, PickedJsonFile, ProfileActionError, ProfileManager, ProfileMeta, ProfileStore,
  ProfileValidation, SubscriptionDownloader, UiProfileController, UiProfileState
} from '@proxypane/profile-store';
import { readAllBytesAsync } from '@proxypane/profile-store/harmony/HarmonyFileIo';
import { openProfileStore } from '@proxypane/profile-store/harmony/HarmonyStore';
import { HarmonySubscriptionTransport } from '@proxypane/profile-store/harmony/HarmonySubscriptionTransport';
import { LocalSocketTransport } from '../control/LocalSocketTransport';
import { appendLifecycleLog, clearLifecycleLog, readLifecycleLog } from '../control/LifecycleLog';
import { SelfInfo, selfInfo, VPN_ABILITY } from '../control/ControlRevision';
import { HarmonyPreferencesStorage } from '../control/HarmonyPreferencesStorage';
import { VpnAuthObserver } from '../control/VpnAuthObserver';
import { HarmonyNotificationPort } from '../notification/HarmonyNotificationPort';
import {
  applyApplicationColorMode,
  isMediumOrLarger,
  standardContentMaxWidth,
  ThemeColors,
  ThemeFont,
  ThemeMotion
} from '../theme/ThemeTokens';
import { HomeTab } from '../components/HomeTab';
import { AddProfileSheet } from '../components/AddProfileSheet';
import { SwitchProfileSheet } from '../components/SwitchProfileSheet';
import { GlobalExitSheet } from '../components/GlobalExitSheet';
import { NodesTab } from '../components/NodesTab';
import { NodeSortSheet } from '../components/NodeSortSheet';
import { ProfilesTab } from '../components/ProfilesTab';
import { ProfileMoreSheet } from '../components/ProfileMoreSheet';
import { EditProfileSheet } from '../components/EditProfileSheet';
import { ProfileInfoSheet } from '../components/ProfileInfoSheet';
import { SettingsTab } from '../components/SettingsTab';
import { ProcessLogPanel } from '../components/ProcessLogPanel';
import { LogsPage } from '../components/LogsPage';
import { AboutPage } from '../components/AboutPage';
import { AppProxyPage } from '../components/AppProxyPage';
import { AppCatalogPickerPage } from '../components/AppCatalogPickerPage';
import { ManualBundleSheet } from '../components/ManualBundleSheet';
import { parseBundleNameBatch } from '../components/HarmonyAppCatalog';
import { DnsStrategySheet } from '../components/DnsStrategySheet';
import { ProbeUrlSheet } from '../components/ProbeUrlSheet';
import { ThemeModeSheet } from '../components/ThemeModeSheet';
import { NotifySheet } from '../components/NotifySheet';
import { ConnectionsPage } from '../components/ConnectionsPage';
import { ConnectionDetailSheet } from '../components/ConnectionDetailSheet';

const STATUS_TAG = 'PPStatus';
const CONNECT_DEADLINE_MS = 10000;
const LOG_PULL_LIMIT = 20;
const MAX_DISPLAY_LOGS = 40;
const AUTO_LOG_INTERVAL_MS = 2000;
PersistentStorage.persistProp('connectionStateFilter', 'active');

const CONNECTIONS_POLL_INTERVAL_MS = 1500;

function loadCoreDescriptor(): CoreDescriptor {
  try {
    return buildCoreDescriptor(bridge.coreInfo());
  } catch (_error) {
    return unavailableCoreDescriptor('bridge_error');
  }
}

function describe(snapshot: ServiceSnapshot | undefined): string {
  if (snapshot === undefined) {
    return 'no snapshot';
  }
  const reason = snapshot.reason.length > 0 ? ` reason=${snapshot.reason}` : '';
  return `${snapshot.phase} ${snapshot.session.state} error=${snapshot.session.error}${reason}`;
}

async function readFile(uri: string): Promise<string> {
  let file: fileIo.File;
  try {
    file = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
  } catch (_openErr) {
    throw new ProfileActionError('store_error');
  }
  try {
    // Do not trust picker stat.size; read sequentially up to MAX_CONFIG_BYTES.
    let bytes: Uint8Array;
    try {
      bytes = await readAllBytesAsync(file.fd, MAX_CONFIG_BYTES);
    } catch (readErr) {
      if (readErr instanceof ChunkedReadError && readErr.code === 'too_large') {
        throw new ProfileActionError('too_large');
      }
      throw new ProfileActionError('store_error');
    }
    try {
      return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(bytes);
    } catch (_decodeErr) {
      throw new ProfileActionError('invalid_utf8');
    }
  } finally {
    fileIo.closeSync(file);
  }
}

function profileName(uri: string): string {
  const name = decodeURIComponent(uri.substring(uri.lastIndexOf('/') + 1)).replace(/\.json$/i, '');
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (clean.length > 0 ? clean : 'Imported profile').slice(0, 64);
}

/** Mobile-first 4-tab ProxyPane UI (首页 / 节点 / 配置 / 设置) with Navigation subpages.
 * All session state comes from ControlSessionClient; controls stay gated by CoreDescriptor capabilities.
 */
@Entry
@Component
struct Index {
  @Env(SystemProperties.BREAK_POINT) breakpoint: uiObserver.WindowSizeLayoutBreakpointInfo;
  private readonly coreDescriptor: CoreDescriptor = loadCoreDescriptor();
  private readonly navPathStack: NavPathStack = new NavPathStack();
  private readonly tabsController: HdsTabsController = new HdsTabsController();
  @State currentTab: number = 0;
  @State uptimeText: string = '00:00:00';
  @State trafficAvailable: boolean = false;
  @State rxTotalText: string = '—';
  @State txTotalText: string = '—';
  @State rxRateText: string = '—';
  @State txRateText: string = '—';
  @State userErrorText: string = '';
  @State profileErrorText: string = '';
  @State homeErrorKind: string = '';
  @State serviceEndedAbnormal: boolean = false;
  @State logEntries: LogEntry[] = [];
  @State logFilter: LogLevel | 'all' = 'all';
  @State logSearch: string = '';
  @State logSearchOpen: boolean = false;
  @State logPullFailed: boolean = false;
  @State logCleared: boolean = false;
  @State logDropped: number = 0;
  @State processGroups: ProcessGroup[] = [];
  @State liveProcessKey: string = '';
  @State processReadFailed: boolean = false;
  @State processOpen: boolean = false;
  @State autoPullLogs: boolean = false;
  private logsPageVisible: boolean = false;
  private processPageVisible: boolean = false;
  @State subName: string = '';
  @State subUrl: string = '';
  @State profiles: ProfileMeta[] = [];
  @State selectedProfileId: string = '';
  @State runningProfileId: string = '';
  @State hasSelectedProfile: boolean = false;
  @State connectionStatus: ConnectionStatus = 'disconnected';
  @State snapshotView: ServiceSnapshot | undefined = undefined;
  @State connectBusy: boolean = false;
  @State launchingService: boolean = false;
  @State stopBusy: boolean = false;
  @State profileBusy: boolean = false;
  @State nodeGroups: NodeGroup[] = [];
  @State offlineNodeGroups: NodeGroup[] = [];
  @State runtimeGroupsState: 'idle' | 'loading' | 'loaded' | 'error' = 'idle';
  @State memberTypeMap: Record<string, string> = {};
  @State nodesBusy: boolean = false;
  @State nodesProbeBusy: boolean = false;
  @State nodeProbeUrl: string = 'https://www.gstatic.com/generate_204';
  @State nodeDelayMap: Record<string, string> = {};
  @State nodeLatencyMap: Record<string, StructuredLatency> = {};
  @State probingGroupId: string = '';
  @State expandedGroupIds: string[] = [];
  @State showNodeSortSheet: boolean = false;
  @State routingMode: RoutingMode = 'rule';
  @State dnsStrategy: DnsStrategy = 'profile';
  @State globalOutbound: string = '';
  @State appProxyMode: AppProxyMode = 'profile';
  @State appProxyBundles: string[] = [];
  @State appProxyBypassBundles: string[] = [];
  @State appProxyOnlyBundles: string[] = [];
  @State appProxyReconnecting: boolean = false;
  private appProxyEditing: boolean = false;
  private appProxyApplying: boolean = false;
  @State showManualBundleSheet: boolean = false;
  @State manualSheetGen: number = 0;
  @State manualBundleDraft: string = '';
  @State manualBundleError: string = '';
  @State selectedProfileRouting: ProfileRoutingCapabilities | undefined = undefined;
  @State runningProfileRouting: ProfileRoutingCapabilities | undefined = undefined;
  @State switchingPolicy: boolean = false;
  @State notificationPermission: NotificationPermission = 'unknown';
  @State notificationBusy: boolean = false;
  @State themeMode: ThemeMode = 'system';
  @State nodeLayout: NodeLayoutMode = 'grid';
  @State nodeSortMode: NodeSortMode = 'default';
  @State showAddProfileSheet: boolean = false;
  @State addSheetGen: number = 0;
  @State showSwitchProfileSheet: boolean = false;
  @State showGlobalExitSheet: boolean = false;
  @State addSheetError: string = '';
  @State activeProfileSheetId: string = '';
  @State showProfileMoreSheet: boolean = false;
  @State showEditProfileSheet: boolean = false;
  @State editSheetGen: number = 0;
  @State showProfileInfoSheet: boolean = false;
  @State editDraftName: string = '';
  @State editDraftUrl: string = '';
  @State editSheetError: string = '';
  @State refreshingProfileId: string = '';
  @State showDnsSheet: boolean = false;
  @State showProbeUrlSheet: boolean = false;
  @State showThemeSheet: boolean = false;
  @State showNotifySheet: boolean = false;
  @State probeDraftUrl: string = '';
  @State probeSheetError: string = '';
  @State connections: ConnectionRecord[] = [];
  @State connectionsNowMs: number = 0;
  @State connectionsLoading: boolean = false;
  @State connectionsBusy: boolean = false;
  @State connectionReadFailures: number = 0;
  @StorageLink('connectionStateFilter') connectionsTab: ConnectionStateFilter = 'active';
  @State connectionsSortMode: ConnectionSortMode = 'date';
  @State connectionsSearchOpen: boolean = false;
  @State connectionsSearchQuery: string = '';
  @State connectionsPaused: boolean = false;
  @State connectionsPageVisible: boolean = false;
  @State showConnectionDetailSheet: boolean = false;
  @State activeConnectionDetailId: string = '';
  private connectionsGeneration: number = 0;
  private pageForeground: boolean = true;
  private connectionsLoadedEpoch: string | undefined = undefined;
  private refreshAfterRead: boolean = false;
  private readingConnectionCounts: boolean = false;
  @State summaryCounts: ConnectionCounts | undefined = undefined;
  private connectionReadKind: 'auto' | 'manual' | undefined = undefined;
  private connectionsTimer: number = -1;
  private context: common.UIAbilityContext | undefined = undefined;
  private store: ProfileStore | undefined = undefined;
  private manager: ProfileManager | undefined = undefined;
  private profile: ProfileMeta | undefined = undefined;
  private self: SelfInfo | undefined = undefined;
  private prefs: SessionPreferencesStore | undefined = undefined;
  private notifications: VpnNotificationController | undefined = undefined;
  private authObserver: VpnAuthObserver | undefined = undefined;
  private sessionCtrl: UiSessionCoordinator | undefined = undefined;
  private nodesCtrl: UiNodesController | undefined = undefined;
  private readonly profileRoutingCache: Map<string, ProfileRoutingCapabilities> =
    new Map<string, ProfileRoutingCapabilities>();
  private profileCtrl: UiProfileController | undefined = undefined;
  private client: ControlSessionClient = new ControlSessionClient(
    (): LocalSocketTransport => new LocalSocketTransport(),
    {
      onStatus: (status: ConnectionStatus, detail?: string): void => {
        hilog.info(0x0000, 'ProxyPaneUI', 'onStatus=%{public}s detail=%{public}s', status, detail ?? '');
        this.sessionCtrl?.observeStatus(status, detail);
      },
      onSnapshot: (snapshot: ServiceSnapshot): void => {
        this.sessionCtrl?.observeSnapshot(snapshot);
      },
      onTraffic: (traffic: TrafficSnapshot): void => {
        this.sessionCtrl?.observeTraffic(traffic);
      },
      onServiceEnded: (abnormal: boolean, lastSnapshot: ServiceSnapshot | undefined): void => {
        hilog.info(0x0000, 'ProxyPaneUI', 'onServiceEnded abnormal=%{public}s last=%{public}s',
          String(abnormal), describe(lastSnapshot));
        this.sessionCtrl?.observeServiceEnded(abnormal, lastSnapshot);
      }
    }
  );
  private readonly processRun: string = util.generateRandomUUID(true).toLowerCase();
  private logCursor: number = 0;
  private logGeneration: number = 0;
  private logBusy: boolean = false;
  private autoLogTimer: number = -1;
  private readonly onAbilityForeground = (): void => {
    const info = `eventHub.foreground status=${this.connectionStatus} connected=${String(this.client.connected)} snap=${describe(this.snapshotView)}`;
    hilog.info(0x0000, 'ProxyPaneUI', '%{public}s', info);
    this.pageForeground = true;
    this.startConnectionsTimer();
    this.startAutoLogTimer();
    this.notifications?.refreshPermission().catch(() => {});
    this.sessionCtrl?.syncOnForeground();
    if (this.connectionsPageVisible && !this.connectionsPaused) {
      this.startConnectionsTimer();
    }
  };
  private readonly onAbilityBackground = (): void => {
    this.pageForeground = false;
    this.stopAutoLogTimer();
    this.stopConnectionsTimer();
    this.sessionCtrl?.pauseForegroundSync();
  };

  private syncSessionState(s: UiSessionState): void {
    this.connectionStatus = s.connectionStatus;
    this.snapshotView = s.snapshotView;
    this.connectBusy = s.connectBusy;
    this.stopBusy = s.stopBusy;
    this.launchingService = s.launchingService;
    this.switchingPolicy = s.switchingPolicy;
    this.runningProfileId = s.runningProfileId;
    this.runningProfileRouting = s.runningProfileRouting;
    this.selectedProfileId = s.selectedProfileId;
    this.selectedProfileRouting = s.selectedProfileRouting;
    this.routingMode = s.routingMode;
    this.dnsStrategy = s.dnsStrategy;
    this.globalOutbound = s.globalOutbound;
    if (!this.appProxyEditing && !this.appProxyApplying) {
      this.appProxyMode = s.appProxyMode;
      this.appProxyBundles = s.appProxyBundles.slice();
    }
    this.userErrorText = s.userErrorText;
    this.homeErrorKind = s.homeErrorKind;
    this.serviceEndedAbnormal = s.serviceEndedAbnormal;
    this.uptimeText = s.uptimeText;
    this.trafficAvailable = s.trafficAvailable;
    this.rxTotalText = s.rxTotalText;
    this.txTotalText = s.txTotalText;
    this.rxRateText = s.rxRateText;
    this.txRateText = s.txRateText;
    if (!this.isSessionConnected()) {
      this.stopConnectionsTimer();
      this.summaryCounts = undefined;
      this.connections = [];
      this.connectionReadFailures = 0;
      this.connectionsLoading = false;
      this.showConnectionDetailSheet = false;
      this.activeConnectionDetailId = '';
      this.connectionsLoadedEpoch = undefined;
      this.refreshAfterRead = false;
      this.connectionsGeneration++;
    } else {
      this.startConnectionsTimer();
    }
  }

  private syncNodesState(s: UiNodesState): void {
    this.nodeGroups = s.nodeGroups;
    this.offlineNodeGroups = s.offlineNodeGroups;
    this.runtimeGroupsState = s.runtimeGroupsState;
    this.memberTypeMap = s.memberTypeMap;
    this.nodeDelayMap = s.nodeDelayMap;
    this.nodeLatencyMap = s.nodeLatencyMap;
    this.expandedGroupIds = s.expandedGroupIds;
    this.nodesBusy = s.nodesBusy;
    this.nodesProbeBusy = s.nodesProbeBusy;
    this.probingGroupId = s.probingGroupId;
  }

  private syncProfileState(s: UiProfileState): void {
    this.profiles = s.profiles;
    this.selectedProfileId = s.selectedProfileId;
    this.profile = s.selectedMeta;
    this.hasSelectedProfile = s.hasSelectedProfile;
    this.profileBusy = s.profileBusy;
    this.refreshingProfileId = s.refreshingProfileId;
    this.profileErrorText = s.profileErrorText;
    this.addSheetError = s.addSheetError;
    this.editSheetError = s.editSheetError;
  }

  private initControllers(): void {
    const sessionClientAdapter: UiSessionClientLike = {
      isConnected: (): boolean => this.client.connected,
      getConnectionStatus: (): ConnectionStatus => this.client.connectionStatus,
      getCurrentEpoch: (): string => this.client.currentEpoch,
      attach: (endpoint: string, revision: string): Promise<ServiceSnapshot | undefined> =>
        this.client.attach(endpoint, revision),
      verifyConnection: async (): Promise<ServiceSnapshot | undefined> => {
        const startInfo = `verifyConnection start connected=${String(this.client.connected)} status=${this.client.connectionStatus}`;
        hilog.info(0x0000, 'ProxyPaneUI', '%{public}s', startInfo);
        try {
          const snap = await this.client.verifyConnection();
          const doneInfo = `verifyConnection done status=${this.client.connectionStatus} snap=${describe(snap)}`;
          hilog.info(0x0000, 'ProxyPaneUI', '%{public}s', doneInfo);
          return snap;
        } catch (err) {
          const rec = err as Record<string, Object>;
          const errCode = typeof rec['code'] === 'string' && rec['code'].length > 0 ? rec['code'] : 'verify_failed';
          hilog.error(0x0000, 'ProxyPaneUI', 'verifyConnection error code=%{public}s', errCode);
          throw err as Error;
        }
      },
      connectWithRetry: async (endpoint: string, revision: string, deadlineMs: number): Promise<void> => {
        await this.client.connectWithRetry(endpoint, revision, deadlineMs);
      },
      subscribe: async (args): Promise<void> => {
        await this.client.subscribe(args);
      },
      start: (op: string, ref: string, policy: SessionPolicy): Promise<ServiceSnapshot> =>
        this.client.start(op, ref, policy),
      reload: (op: string, ref: string, policy: SessionPolicy): Promise<ServiceSnapshot> =>
        this.client.reload(op, ref, policy),
      stop: (endpoint: string, revision: string): Promise<StopResult> =>
        this.client.stop(endpoint, revision),
      selectNode: (groupId: string, nodeId: string): Promise<ServiceSnapshot> =>
        this.client.selectNode(groupId, nodeId),
      setMode: (mode: RoutingMode): Promise<void> => this.client.setMode(mode)
    };

    const nodesClientAdapter: UiNodesClient = {
      listGroups: (offset: number, limit: number) => this.client.listGroups(offset, limit),
      selectNode: async (groupId: string, nodeId: string): Promise<void> => {
        await this.client.selectNode(groupId, nodeId);
      },
      probeNodes: (args: ProbeArgs): Promise<ProbePage> => this.client.probeNodes(args)
    };

    this.sessionCtrl = new UiSessionCoordinator({
      coreDescriptor: this.coreDescriptor,
      client: sessionClientAdapter,
      getEndpoint: (): string => this.endpoint(),
      getRevision: (): string => this.self?.revision ?? '',
      getSelectedProfileRef: (): string => this.profile !== undefined && this.profile.current !== null ?
        formatProfileRef(this.profile.id, this.profile.current.rev) : '',
      startVpnExtension: async (attempt: number): Promise<void> => {
        const self = this.self;
        if (self === undefined) {
          throw new Error('self_unavailable');
        }
        const want: Want = { bundleName: self.bundleName, abilityName: VPN_ABILITY };
        this.authObserver?.arm(attempt);
        await vpnExtension.startVpnExtensionAbility(want);
      },
      validateProfilePolicy: async (policy: SessionPolicy): Promise<string> => {
        const meta = this.profile;
        if (meta !== undefined && meta.current !== null && this.store !== undefined) {
          try {
            const body = await this.store.readBody(formatProfileRef(meta.id, meta.current.rev));
            const checked = checkProfile(body, policy);
            return checked.ok ? '' : checked.code;
          } catch (_error) {
            return 'store_error';
          }
        }
        return '';
      },
      persistPolicy: async (policy: SessionPolicy): Promise<boolean> => {
        return this.prefs !== undefined ? await this.prefs.updatePolicy(policy) : false;
      },
      persistNodeSelection: async (profileId: string, groupId: string, nodeId: string): Promise<boolean> => {
        return this.prefs !== undefined ? await this.prefs.setNodeSelection(profileId, groupId, nodeId) : false;
      },
      generateOperationId: (): string => util.generateRandomUUID(true).toLowerCase(),
      delay: (ms: number): Promise<void> => new Promise<void>((resolve: () => void): void => {
        setTimeout((): void => { resolve(); }, ms);
      }),
      onStateChange: (state: UiSessionState): void => { this.syncSessionState(state); },
      onShow: (kind: string, text: string): void => { this.show(kind, text); },
      onNotificationSync: (): void => { this.syncNotification(); },
      onNotificationReconcileStartup: (): void => {
        this.notifications?.reconcileStartup(this.currentNotificationSpec()).catch(() => {});
      },
      onResetLogs: (): void => { this.resetLogs(); },
      onProcessEvent: (attempt: number, kind: ProcessEventKind): void => {
        const key = attempt > 0 ? this.processRun + '-' + attempt : '';
        if (kind === 'requested' || kind === 'connected') {
          this.liveProcessKey = key;
        }
        appendLifecycleLog(this.context?.filesDir, 'ui', kind, key);
        if (this.processPageVisible || (this.logsPageVisible && this.processOpen)) {
          this.refreshLifecycleLogs();
        }
      },
      onAutoLogSync: (shouldRun: boolean): void => {
        if (shouldRun) {
          if (this.autoPullLogs && this.logsPageVisible && this.snapshotView?.session.state === 'Connected') {
            this.startAutoLogTimer();
          }
        } else {
          this.stopAutoLogTimer();
        }
      },
      onNodesRefresh: (ifEmptyOnly: boolean): void => {
        if (isControlEnabled(this.coreDescriptor, 'groups') && (!ifEmptyOnly || this.nodeGroups.length === 0)) {
          this.nodesCtrl?.runLoadGroups();
        }
      },
      onNodesClear: (): void => { this.nodesCtrl?.clearRuntime(); },
      onReplaySavedNodes: (opId: string, profileId: string, profileRef: string, epoch: string): void => {
        this.nodesCtrl?.replaySavedSelections(opId, profileId, profileRef, epoch).catch(() => {});
      },
      onRequestGlobalExitSheet: (): void => { this.showGlobalExitSheet = true; },
      resolveProfileRouting: (_profileId: string, profileRef: string): ProfileRoutingCapabilities | undefined =>
        this.profileRoutingCache.get(profileRef),
      isProfileOperationBusy: (): boolean => this.profileBusy,
      connectDeadlineMs: CONNECT_DEADLINE_MS,
      reconnectSettleMs: 400,
      stopRetryDelayMs: 150
    });

    this.nodesCtrl = new UiNodesController({
      coreDescriptor: this.coreDescriptor,
      client: nodesClientAdapter,
      isSessionConnected: (): boolean => this.isSessionConnected(),
      getSelectedProfileId: (): string => this.selectedProfileId,
      getRunningProfileId: (): string => this.runningProfileId,
      getRunningProfileRef: (): string => this.sessionCtrl?.getRunningProfileRef() ?? '',
      getOperationId: (): string => this.sessionCtrl?.getOperationId() ?? '',
      getEpoch: (): string => this.sessionCtrl?.getEpoch() ?? '',
      getSelectedRouting: (): ProfileRoutingCapabilities | undefined => this.selectedProfileRouting,
      getActiveRouting: (): ProfileRoutingCapabilities | undefined => this.sessionCtrl?.activeProfileRouting(),
      getSavedNodeSelections: (profileId: string): Record<string, string> =>
        this.prefs !== undefined ? this.prefs.nodeSelectionsFor(profileId) : {},
      persistNodeSelection: async (profileId: string, groupId: string, nodeId: string): Promise<boolean> => {
        return this.prefs !== undefined ? await this.prefs.setNodeSelection(profileId, groupId, nodeId) : false;
      },
      onGlobalOutboundSelected: (nodeId: string, online: boolean): void => {
        this.sessionCtrl?.onGlobalOutboundSelected(nodeId, online);
      },
      onStateChange: (state: UiNodesState): void => { this.syncNodesState(state); },
      onToast: (msg: string): void => { this.showToast(msg); },
      onLog: (msg: string): void => { hilog.info(0x0000, STATUS_TAG, '%{public}s', msg); }
    });

    const manager = this.manager;
    if (manager !== undefined) {
      this.profileCtrl = new UiProfileController({
        manager: manager,
        describeError: (code: string): string => describeUserError(code),
        isVpnActive: (): boolean => this.isVpnSessionActive(),
        getRunningProfileId: (): string => this.runningProfileId,
        disconnectVpn: async (): Promise<boolean> => {
          return this.sessionCtrl !== undefined ? await this.sessionCtrl.disconnectVpn() : false;
        },
        confirmDelete: (targetName: string, active: boolean, onConfirm: () => void): void => {
          this.getUIContext().showAlertDialog({
            title: `删除「${targetName}」？`,
            message: active ?
              '删除配置将先断开当前 VPN 连接，且不可撤销。' :
              '删除后该配置及历史备份将从本机移除，且不可撤销。',
            primaryButton: { value: '取消', action: (): void => {} },
            secondaryButton: {
              value: active ? '断开并删除' : '删除',
              fontColor: ThemeColors.statusError,
              action: onConfirm
            }
          });
        },
        pickJsonFile: async (): Promise<PickedJsonFile | undefined> => {
          const context = this.context;
          if (context === undefined) {
            return undefined;
          }
          const options = new picker.DocumentSelectOptions();
          options.maxSelectNumber = 1;
          options.fileSuffixFilters = ['.json'];
          try {
            const uris = await new picker.DocumentViewPicker(context).select(options);
            if (uris.length === 0) {
              return undefined;
            }
            return { name: profileName(uris[0]), content: await readFile(uris[0]) };
          } catch (error) {
            if (error instanceof ProfileActionError) {
              throw error;
            }
            throw new ProfileActionError('store_error');
          }
        },
        onNeedsUrlFix: (id: string): void => { this.openEditProfileSheet(id); },
        onStateChange: (state: UiProfileState): void => { this.syncProfileState(state); },
        onSelectedLoaded: async (meta: ProfileMeta | undefined): Promise<void> => {
          await this.projectSelectedProfile(meta);
        },
        onProfileSelectedByUser: (meta: ProfileMeta): void => {
          if (this.sessionCtrl?.isSessionConnected() && meta.id !== this.runningProfileId) {
            this.sessionCtrl.runReloadSelectedProfile();
          }
        },
        onProfileContentChanged: (meta: ProfileMeta): void => {
          if (this.sessionCtrl?.isSessionConnected() &&
            meta.id === this.runningProfileId &&
            meta.id === this.selectedProfileId) {
            this.sessionCtrl.runReloadSelectedProfile();
          }
        },
        onProfileDeleted: (id: string): void => {
          this.prefs?.removeProfile(id).catch(() => {});
        },
        onShow: (kind: string, text: string): void => { this.show(kind, text); },
        onToast: (msg: string): void => { this.showToast(msg); }
      });
    }
  }

  aboutToAppear(): void {
    try {
      this.context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      this.context.eventHub.on('pp:foreground', this.onAbilityForeground);
      this.context.eventHub.on('pp:background', this.onAbilityBackground);
      this.self = selfInfo();
      this.store = openProfileStore(this.context);
      this.manager = new ProfileManager({
        store: this.store,
        coreIds: [CORE_ID],
        family: CORE_FAMILY,
        dialect: CORE_DIALECT,
        maxConfigBytes: MAX_CONFIG_BYTES,
        check: async (body: string): Promise<ProfileValidation> => {
          const checked = deriveProfileCheck(body);
          if (!checked.ok) {
            return { ok: false, code: checked.code, notes: checked.notes };
          }
          try {
            await bridge.checkConfig(checked.config, this.context?.filesDir ?? '');
            return {
              ok: true,
              code: '',
              notes: checked.notes,
              nodeCount: checked.nodeCount,
              appScope: checked.appScope,
              appCount: checked.appCount
            };
          } catch (error) {
            const msg = (error as Error)?.message ?? '';
            const cleaned = msg.replace(/[^a-z0-9_:.\[\]$+-]/gi, '_').slice(0, 72);
            const code = cleaned.length > 0 ? `core_check:${cleaned}` : 'invalid_config';
            return { ok: false, code: code, notes: [] };
          }
        },
        downloader: new SubscriptionDownloader(new HarmonySubscriptionTransport()),
        isVpnActive: (): boolean => this.isVpnSessionActive(),
        getRunningProfileId: (): string => this.runningProfileId
      });
      this.prefs = new SessionPreferencesStore(new HarmonyPreferencesStorage(this.context));
      this.notifications = new VpnNotificationController(
        new HarmonyNotificationPort(this.context, this.self.bundleName),
        (state: VpnNotificationState): void => {
          this.notificationPermission = state.permission;
        }
      );
      this.authObserver = new VpnAuthObserver((attempt: number, granted: boolean): void => {
        this.sessionCtrl?.handleAuthResult(attempt, granted);
      });
      this.initControllers();
    } catch (error) {
      this.show('message', `Setup failed: ${(error as Error)?.message ?? 'unknown'}`);
      return;
    }
    this.loadInitialState();
    this.sessionCtrl?.runAttach();
  }

  onPageShow(): void {
    const info = `onPageShow status=${this.connectionStatus} connected=${String(this.client.connected)} snap=${describe(this.snapshotView)}`;
    hilog.info(0x0000, 'ProxyPaneUI', '%{public}s', info);
    this.pageForeground = true;
    this.startConnectionsTimer();
    this.notifications?.refreshPermission().catch(() => {});
    this.sessionCtrl?.syncOnForeground();
    if (this.processPageVisible || (this.logsPageVisible && this.processOpen)) {
      this.refreshLifecycleLogs();
    }
    if (this.autoPullLogs && this.logsPageVisible) {
      this.startAutoLogTimer();
    }
  }

  onPageHide(): void {
    this.stopAutoLogTimer();
    this.pageForeground = false;
    this.stopConnectionsTimer();
    this.sessionCtrl?.pauseForegroundSync();
  }

  aboutToDisappear(): void {
    this.pageForeground = false;
    this.stopAutoLogTimer();
    this.stopConnectionsTimer();
    this.context?.eventHub.off('pp:foreground', this.onAbilityForeground);
    this.context?.eventHub.off('pp:background', this.onAbilityBackground);
    this.sessionCtrl?.dispose();
    this.nodesCtrl?.cancelProbe();
    this.authObserver?.dispose();
    this.notifications?.dispose();
    this.client.close().catch(() => {});
  }

  private refreshLifecycleLogs(): void {
    try {
      this.processGroups = readLifecycleLog(this.context?.filesDir);
      this.processReadFailed = false;
    } catch (_error) {
      this.processReadFailed = true;
    }
  }

  private clearLifecycleLogs(): void {
    try {
      clearLifecycleLog(this.context?.filesDir);
    } catch (_error) {
      this.showToast('清空进程记录失败');
    }
    this.refreshLifecycleLogs();
  }

  private show(kind: string, _text: string): void {
    // Controller diagnostics do not belong in the kernel stream.
    hilog.debug(0x0000, STATUS_TAG, 'Controller event %{public}s', kind);
  }

  private isVpnSessionActive(): boolean {
    return this.sessionCtrl !== undefined ? this.sessionCtrl.isVpnSessionActive() : false;
  }

  private activeProfileRouting(): ProfileRoutingCapabilities | undefined {
    return this.sessionCtrl !== undefined ? this.sessionCtrl.activeProfileRouting() : this.selectedProfileRouting;
  }

  private async loadInitialState(): Promise<void> {
    if (this.prefs !== undefined) {
      const loaded = await this.prefs.load();
      this.themeMode = loaded.themeMode;
      this.nodeProbeUrl = loaded.nodeProbeUrl;
      this.nodeLayout = loaded.nodeLayout;
      this.nodeSortMode = loaded.nodeSortMode;
      this.appProxyBypassBundles = loaded.appProxyBypassBundles.slice();
      this.appProxyOnlyBundles = loaded.appProxyOnlyBundles.slice();
      this.sessionCtrl?.applyLoadedPolicy(loaded.policy);
    }
    await this.profileCtrl?.refresh();
  }

  private async projectSelectedProfile(meta: ProfileMeta | undefined): Promise<void> {
    if (meta !== undefined && meta.current !== null && this.store !== undefined) {
      try {
        const ref = formatProfileRef(meta.id, meta.current.rev);
        const body = await this.store.readBody(ref);
        const caps = analyzeProfileRouting(body);
        this.profileRoutingCache.set(ref, caps);
        this.sessionCtrl?.setSelectedProfile(meta.id, caps);
        const parsedGroups = analyzeProfileGroups(body);
        const savedSel: Record<string, string> =
          this.prefs !== undefined ? this.prefs.nodeSelectionsFor(meta.id) : {};
        this.nodesCtrl?.projectOfflineGroups(parsedGroups, caps, savedSel);
      } catch (_readError) {
        this.sessionCtrl?.setSelectedProfile(meta.id, undefined);
        this.nodesCtrl?.clearOfflineGroups();
      }
      return;
    }
    this.sessionCtrl?.setSelectedProfile(meta?.id ?? '', undefined);
    this.nodesCtrl?.clearOfflineGroups();
  }

  private endpoint(): string {
    return `${this.context?.filesDir ?? ''}/${CONTROL_SOCKET}`;
  }

  private resetLogs(): void {
    this.clearLogs();
    this.logCursor = 0;
    this.logCleared = false;
    this.sessionCtrl?.resetReplayOp();
  }

  private async pullLogs(): Promise<void> {
    if (!this.pageForeground || !this.logsPageVisible || this.logBusy || !this.client.connected ||
      !this.isSessionConnected()) {
      return;
    }
    this.logBusy = true;
    const generation = this.logGeneration;
    const epoch = this.client.currentEpoch;
    try {
      const page = await this.client.pullLogs(this.logCursor, LOG_PULL_LIMIT);
      if (generation !== this.logGeneration || epoch !== this.client.currentEpoch) {
        return;
      }
      this.logPullFailed = false;
      this.logCursor = page.nextSeq;
      this.logDropped += page.dropped;
      if (page.entries.length > 0) {
        this.logCleared = false;
        this.logEntries = this.logEntries.concat(page.entries).slice(-MAX_DISPLAY_LOGS);
      }
    } catch (_error) {
      if (generation === this.logGeneration && epoch === this.client.currentEpoch) {
        this.logPullFailed = true;
      }
    } finally {
      this.logBusy = false;
    }
  }

  private clearLogs(): void {
    this.logGeneration++;
    this.logEntries = [];
    this.logCleared = true;
    this.logPullFailed = false;
    this.logDropped = 0;
  }

  private filteredLogs(): LogEntry[] {
    return visibleLogs(this.logEntries, this.logFilter, this.logSearch);
  }

  private copyVisibleLogs(): void {
    const text = this.filteredLogs().map((entry: LogEntry): string =>
      formatClockTime(entry.tsMs, true) + ' ' + formatLogLevel(entry.level) + ' ' + entry.text).join('\n');
    this.copyPlainText('可见日志', text);
  }

  private async copyDiagnosticReport(): Promise<void> {
    const report = buildDiagnosticReport({
      appVersion: this.self?.versionName || 'unknown',
      core: this.coreDescriptor,
      status: this.effectiveStatus(),
      snapshot: this.snapshotView,
      routingMode: this.routingMode,
      dnsStrategy: this.dnsStrategy,
      notificationPermission: this.notificationPermission,
      profileCount: this.profiles.length,
      hasSelectedProfile: this.hasSelectedProfile,
      logs: this.logEntries.map((entry: LogEntry): string => '#' + entry.seq + ' [' + entry.level + '] ' + entry.text)
    });
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, report);
      await pasteboard.getSystemPasteboard().setData(data);
      this.showToast('已复制脱敏诊断报告');
    } catch (_error) {
      this.showToast('复制诊断报告失败');
    }
  }

  private startAutoLogTimer(): void {
    if (!this.pageForeground || this.autoLogTimer >= 0 || !this.autoPullLogs || !this.logsPageVisible) {
      return;
    }
    if (!this.client.connected || this.snapshotView?.session.state !== 'Connected') {
      return;
    }
    this.autoLogTimer = setInterval((): void => {
      this.pullLogs();
    }, AUTO_LOG_INTERVAL_MS);
  }

  private stopAutoLogTimer(): void {
    this.logGeneration++;
    if (this.autoLogTimer >= 0) {
      clearInterval(this.autoLogTimer);
      this.autoLogTimer = -1;
    }
  }

  private connectionsFeatureEnabled(): boolean {
    return isControlEnabled(this.coreDescriptor, 'connections');
  }

  private connectionsCounts(): ConnectionCounts {
    return countConnections(this.connections);
  }

  private connectionsSettingsSummary(): string {
    if (!this.isSessionConnected() || !this.connectionsFeatureEnabled()) {
      return '';
    }
    return this.summaryCounts ? `${this.summaryCounts.active} 条活跃` : '';
  }

  private activeDetailConnection(): ConnectionRecord | undefined {
    if (this.activeConnectionDetailId.length === 0) {
      return undefined;
    }
    for (let i = 0; i < this.connections.length; i++) {
      if (this.connections[i].id === this.activeConnectionDetailId) {
        return this.connections[i];
      }
    }
    return undefined;
  }

  private startConnectionsTimer(): void {
    if (this.connectionsTimer >= 0 || !this.pageForeground || (this.connectionsPageVisible && this.connectionsPaused)) {
      return;
    }
    if (!this.isSessionConnected() || !this.connectionsFeatureEnabled()) {
      return;
    }
    this.pollVisibleConnections();
    this.connectionsTimer = setInterval((): void => this.pollVisibleConnections(), CONNECTIONS_POLL_INTERVAL_MS);
  }

  private pollVisibleConnections(): void {
    if (!this.pageForeground || !this.isSessionConnected() || !this.connectionsFeatureEnabled()) return;
    if (this.connectionsPageVisible) {
      if (!this.connectionsPaused) this.refreshConnections('auto').catch(() => {});
    } else if (this.currentTab === 0 || this.currentTab === 3) {
      this.refreshConnectionCounts().catch(() => {});
    }
  }

  private async refreshConnectionCounts(): Promise<void> {
    if (this.readingConnectionCounts) return;
    const epoch = this.client.currentEpoch;
    const generation = this.connectionsGeneration;
    this.readingConnectionCounts = true;
    try {
      const counts = await this.client.connectionCounts();
      if (epoch === this.client.currentEpoch && generation === this.connectionsGeneration && !this.connectionsPageVisible) {
        this.summaryCounts = counts;
      }
    } catch (error) {
      if (epoch === this.client.currentEpoch && generation === this.connectionsGeneration && !this.connectionsPageVisible) {
        this.summaryCounts = undefined;
      }
    } finally {
      this.readingConnectionCounts = false;
    }
  }

  private stopConnectionsTimer(): void {
    if (this.connectionsTimer >= 0) {
      clearInterval(this.connectionsTimer);
      this.connectionsTimer = -1;
    }
  }

  private async refreshConnections(kind: 'auto' | 'manual' = 'manual'): Promise<void> {
    if (!this.connectionsPageVisible || !this.isSessionConnected() || !this.connectionsFeatureEnabled()) {
      return;
    }
    if (this.connectionsBusy) return;
    if (this.connectionReadKind !== undefined) {
      if (kind === 'manual') this.refreshAfterRead = true;
      return;
    }
    const generation = this.connectionsGeneration;
    const epoch = this.client.currentEpoch;
    this.connectionReadKind = kind;
    this.connectionsLoading = this.connectionsLoadedEpoch !== epoch && this.connectionReadFailures === 0;
    try {
      const records = await this.client.listConnections();
      if (generation !== this.connectionsGeneration || epoch !== this.client.currentEpoch) return;
      this.connectionsNowMs = Date.now();
      this.connectionsLoadedEpoch = epoch;
      this.connections = records;
      this.summaryCounts = countConnections(records);
      this.connectionReadFailures = 0;
      if (this.showConnectionDetailSheet && !this.activeDetailConnection()) {
        this.showConnectionDetailSheet = false;
        this.activeConnectionDetailId = '';
      }
    } catch (error) {
      if (generation === this.connectionsGeneration && epoch === this.client.currentEpoch) {
        this.connectionReadFailures = Math.min(2, this.connectionReadFailures + 1);
      }
    } finally {
      this.connectionReadKind = undefined;
      this.connectionsLoading = false;
      if (this.refreshAfterRead) {
        this.refreshAfterRead = false;
        await this.refreshConnections();
      }
    }
  }

  private async copyPlainText(label: string, value: string): Promise<void> {
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed === '—') {
      return;
    }
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, trimmed);
      await pasteboard.getSystemPasteboard().setData(data);
      this.showToast(`已复制${label}`);
    } catch (_error) {
      this.showToast(`复制${label}失败`);
    }
  }

  private confirmCloseAllConnections(): void {
    const activeCount = this.connectionsCounts().active;
    if (activeCount <= 0 || !this.isSessionConnected() || !this.connectionsFeatureEnabled()) {
      return;
    }
    this.getUIContext().showAlertDialog({
      message: '断开全部活跃连接？',
      primaryButton: { value: '取消', action: (): void => {} },
      secondaryButton: {
        value: '全部断开',
        fontColor: ThemeColors.statusError,
        action: (): void => {
          this.closeAllConnections().catch(() => {});
        }
      }
    });
  }

  private async closeSingleConnection(id: string): Promise<void> {
    if (id.length === 0 || this.connectionsBusy || !this.isSessionConnected() || !this.connectionsFeatureEnabled()) {
      return;
    }
    await this.changeConnections({ action: 'close', id: id });
  }

  private async closeAllConnections(): Promise<void> {
    if (this.connectionReadFailures > 0) {
      this.showToast('请刷新列表后再断开全部连接');
      return;
    }
    if (this.connectionsBusy || !this.isSessionConnected() || !this.connectionsFeatureEnabled()) {
      return;
    }
    await this.changeConnections({ action: 'close_all' });
  }

  private async clearClosedConnections(): Promise<void> {
    if (this.connectionsBusy || !this.isSessionConnected() || !this.connectionsFeatureEnabled()) {
      return;
    }
    await this.changeConnections({ action: 'clear_closed' });
  }

  private async changeConnections(args: ConnectionArgs): Promise<void> {
    this.connectionsBusy = true;
    this.connectionsGeneration++;
    try {
      await this.client.changeConnections(args);
    } catch (error) {
      const ended = args.action === 'close' && (error as Error)?.message === 'connection_not_found';
      this.showToast(ended ? '这条连接已结束' : '操作未完成，请重试');
    } finally {
      this.connectionsBusy = false;
      await this.refreshConnections();
    }
  }

  private switchTab(index: number): void {
    this.currentTab = index;
    this.tabsController.changeIndex(index);
  }

  private onTabChanged(index: number): void {
    this.currentTab = index;
    if (index !== 1) {
      this.nodesCtrl?.cancelProbe();
    }
    if (index === 1 && this.isSessionConnected() && isControlEnabled(this.coreDescriptor, 'groups')) {
      this.nodesCtrl?.runLoadGroups();
    }
  }

  private isSessionConnected(): boolean {
    return this.sessionCtrl !== undefined ? this.sessionCtrl.isSessionConnected() : false;
  }

  private showToast(message: string): void {
    if (message.length === 0) {
      return;
    }
    try {
      this.getUIContext().getPromptAction().showToast({ message: message, duration: 1800 });
    } catch (_error) {
      // Ignore when UI context is detached.
    }
  }

  private effectiveStatus(): ConnectionStatus {
    return this.sessionCtrl !== undefined ? this.sessionCtrl.effectiveStatus() : this.connectionStatus;
  }

  private currentNotificationSpec(): VpnNotificationSpec {
    return projectVpnNotification(this.effectiveStatus(), this.snapshotView, this.coreDescriptor.coreId, this.routingMode);
  }

  private syncNotification(): void {
    this.notifications?.sync(this.currentNotificationSpec()).catch(() => {});
  }

  private openSubPage(name: string): void {
    if (name === 'logs') {
      this.logFilter = 'all';
      this.logSearch = '';
      this.logSearchOpen = false;
      this.processOpen = false;
    } else if (name === 'app_proxy') {
      if (this.appProxyReconnecting || this.appProxyApplying ||
        this.switchingPolicy || this.connectBusy || this.stopBusy) {
        return;
      }
      this.appProxyEditing = true;
    }
    this.navPathStack.pushPath({ name: name });
  }

  private buildPolicyWithOverrides(
    routingMode: RoutingMode,
    dnsStrategy: DnsStrategy,
    globalOutbound: string
  ): SessionPolicy {
    return {
      routingMode: routingMode,
      dnsStrategy: dnsStrategy,
      globalOutbound: globalOutbound,
      appProxyMode: this.appProxyMode,
      appProxyBundles: this.appProxyBundles.slice()
    };
  }

  private activeAppProxyBundlesFor(mode: AppProxyMode): string[] {
    if (mode === 'only') {
      return this.appProxyOnlyBundles;
    }
    if (mode === 'except') {
      return this.appProxyBypassBundles;
    }
    return [];
  }

  private commitAppProxyEdit(nextMode: AppProxyMode, nextBypass: string[], nextOnly: string[]): void {
    const activeBundles = nextMode === 'only' ? nextOnly.slice() :
      (nextMode === 'except' ? nextBypass.slice() : []);
    this.appProxyMode = nextMode;
    this.appProxyBypassBundles = nextBypass.slice();
    this.appProxyOnlyBundles = nextOnly.slice();
    this.appProxyBundles = activeBundles;
    const nextPolicy: SessionPolicy = {
      routingMode: this.routingMode,
      dnsStrategy: this.dnsStrategy,
      globalOutbound: this.globalOutbound,
      appProxyMode: nextMode,
      appProxyBundles: activeBundles
    };
    this.prefs?.updateAppProxy(nextPolicy, this.appProxyBypassBundles, this.appProxyOnlyBundles).catch(() => {});
  }

  private selectAppProxyMode(mode: AppProxyMode): void {
    this.getUIContext().animateTo({ curve: ThemeMotion.springStandard() }, (): void => {
      this.commitAppProxyEdit(mode, this.appProxyBypassBundles, this.appProxyOnlyBundles);
    });
  }

  private setActiveAppProxyList(next: string[]): void {
    if (this.appProxyMode === 'only') {
      this.commitAppProxyEdit(this.appProxyMode, this.appProxyBypassBundles, next);
    } else {
      this.commitAppProxyEdit(this.appProxyMode, next, this.appProxyOnlyBundles);
    }
  }

  private toggleAppProxyBundle(bundleName: string): void {
    const current = this.activeAppProxyBundlesFor(this.appProxyMode).slice();
    const idx = current.indexOf(bundleName);
    if (idx >= 0) {
      current.splice(idx, 1);
      this.setActiveAppProxyList(current);
      return;
    }
    if (current.length >= MAX_APP_BUNDLES) {
      this.showToast(`最多选择 ${MAX_APP_BUNDLES} 个应用包名`);
      return;
    }
    current.push(bundleName);
    this.setActiveAppProxyList(current);
  }

  private toggleAppProxyFilteredAll(filteredBundles: string[], allSelected: boolean): void {
    const current = this.activeAppProxyBundlesFor(this.appProxyMode).slice();
    if (allSelected) {
      const next: string[] = [];
      for (let i = 0; i < current.length; i++) {
        if (filteredBundles.indexOf(current[i]) < 0) {
          next.push(current[i]);
        }
      }
      this.setActiveAppProxyList(next);
      return;
    }
    for (let i = 0; i < filteredBundles.length; i++) {
      if (current.length >= MAX_APP_BUNDLES) {
        this.showToast(`已达到 ${MAX_APP_BUNDLES} 个上限`);
        break;
      }
      if (current.indexOf(filteredBundles[i]) < 0) {
        current.push(filteredBundles[i]);
      }
    }
    this.setActiveAppProxyList(current);
  }

  private submitManualBundles(): void {
    const parsed = parseBundleNameBatch(this.manualBundleDraft);
    if (parsed.valid.length === 0 && parsed.invalid.length === 0) {
      this.manualBundleError = '请输入至少一个 HarmonyOS 应用包名';
      return;
    }
    if (parsed.invalid.length > 0) {
      const preview = parsed.invalid.slice(0, 2).join(', ');
      this.manualBundleError = `包名格式无效：${preview}${parsed.invalid.length > 2 ? ' 等' : ''}`;
      return;
    }
    const current = this.activeAppProxyBundlesFor(this.appProxyMode).slice();
    let added = 0;
    for (let i = 0; i < parsed.valid.length; i++) {
      if (current.length >= MAX_APP_BUNDLES) {
        this.showToast(`已达到 ${MAX_APP_BUNDLES} 个上限`);
        break;
      }
      if (current.indexOf(parsed.valid[i]) < 0) {
        current.push(parsed.valid[i]);
        added++;
      }
    }
    this.manualBundleError = '';
    this.manualBundleDraft = '';
    this.showManualBundleSheet = false;
    this.setActiveAppProxyList(current);
    this.showToast(added > 0 ? `已添加 ${added} 个包名` : '包名已在列表中');
  }

  private appProxyRowSummary(): string {
    const base = formatAppProxySummary(this.appProxyMode, this.appProxyBundles.length);
    return this.appProxyReconnecting ? `${base} · 切换中` : base;
  }

  private flushAppProxyOnExit(): void {
    if (!this.appProxyEditing) {
      return;
    }
    this.appProxyEditing = false;
    const nextPolicy = this.buildPolicyWithOverrides(this.routingMode, this.dnsStrategy, this.globalOutbound);
    if (this.sessionCtrl !== undefined && !sameAppProxyPolicy(nextPolicy, this.sessionCtrl.currentPolicy())) {
      const willReconnect = this.isVpnSessionActive();
      this.appProxyApplying = true;
      this.appProxyReconnecting = willReconnect;
      if (willReconnect) {
        this.showToast('正在重连以应用分应用规则');
      }
      this.sessionCtrl.applyPolicyChange(nextPolicy).catch(() => {}).finally((): void => {
        this.appProxyApplying = false;
        this.appProxyReconnecting = false;
        if (!this.appProxyEditing && this.sessionCtrl !== undefined) {
          const committed = this.sessionCtrl.currentPolicy();
          this.appProxyMode = committed.appProxyMode ?? 'profile';
          this.appProxyBundles = (committed.appProxyBundles ?? []).slice();
        }
      });
    }
  }

  private applyThemeMode(mode: ThemeMode): void {
    this.themeMode = mode;
    this.prefs?.updateThemeMode(mode).catch(() => {});
    if (this.context === undefined || !applyApplicationColorMode(this.context, mode)) {
      hilog.warn(0x0000, STATUS_TAG, 'Failed to apply theme mode %{public}s', mode);
      this.showToast('主题切换未能立即生效，将在下次启动时应用');
    }
  }

  private saveProbeUrl(rawUrl: string): void {
    const trimmed = rawUrl.trim();
    if (!validProbeUrl(trimmed)) {
      this.probeSheetError = '请输入有效的 https:// 测速地址（不含凭据）';
      return;
    }
    this.probeSheetError = '';
    this.nodeProbeUrl = trimmed;
    this.probeDraftUrl = trimmed;
    this.prefs?.updateNodeProbeUrl(trimmed).catch(() => {});
    this.showProbeUrlSheet = false;
  }

  private requestNotificationEnable(): void {
    const controller = this.notifications;
    if (controller === undefined || this.notificationBusy) {
      return;
    }
    this.notificationBusy = true;
    controller.requestEnable().catch(() => {
      this.show('message', 'Notification permission update failed');
    }).finally(() => {
      this.notificationBusy = false;
    });
  }

  private openNotificationSettings(): void {
    const controller = this.notifications;
    if (controller === undefined || this.notificationBusy) {
      return;
    }
    this.notificationBusy = true;
    controller.openSettings().catch(() => {
      this.show('message', 'Notification settings open failed');
    }).finally(() => {
      this.notificationBusy = false;
    });
  }

  private canStartUi(): boolean {
    return this.sessionCtrl !== undefined &&
      this.sessionCtrl.canStartUi(this.hasSelectedProfile, this.coreDescriptor.linked);
  }

  private canCancelUi(): boolean {
    return this.sessionCtrl !== undefined && this.sessionCtrl.canCancelUi();
  }

  private canStopUi(): boolean {
    return this.sessionCtrl !== undefined && this.sessionCtrl.canStopUi();
  }

  private selectedProfileMeta(): ProfileMeta | undefined {
    return this.profiles.find((p: ProfileMeta): boolean => p.id === this.selectedProfileId);
  }

  private runningProfileMeta(): ProfileMeta | undefined {
    if (this.runningProfileId.length === 0) {
      return undefined;
    }
    return this.profiles.find((p: ProfileMeta): boolean => p.id === this.runningProfileId);
  }

  private globalExitDelay(): string {
    if (this.globalOutbound.length === 0) {
      return '';
    }
    return this.nodeDelayMap[this.globalOutbound] ?? '';
  }

  private activeSheetProfile(): ProfileMeta | undefined {
    if (this.activeProfileSheetId.length === 0) {
      return undefined;
    }
    return this.profiles.find((p: ProfileMeta): boolean => p.id === this.activeProfileSheetId);
  }

  private openAddProfileSheet(): void {
    this.addSheetError = '';
    this.subUrl = '';
    this.addSheetGen += 1;
    this.showAddProfileSheet = true;
  }

  private openEditProfileSheet(id: string): void {
    const target = this.profiles.find((p: ProfileMeta): boolean => p.id === id);
    if (target === undefined) {
      return;
    }
    this.activeProfileSheetId = id;
    this.editDraftName = target.name;
    this.editDraftUrl = '';
    this.editSheetError = '';
    this.editSheetGen += 1;
    if (this.showProfileMoreSheet) {
      this.showProfileMoreSheet = false;
      setTimeout((): void => {
        this.showEditProfileSheet = true;
      }, 150);
    } else {
      this.showEditProfileSheet = true;
    }
  }

  private openProfileInfoSheet(id: string): void {
    this.activeProfileSheetId = id;
    if (this.showProfileMoreSheet) {
      this.showProfileMoreSheet = false;
      setTimeout((): void => {
        this.showProfileInfoSheet = true;
      }, 150);
    } else {
      this.showProfileInfoSheet = true;
    }
  }

  private submitAddSubscriptionFromSheet(): void {
    const rawName = this.subName;
    const rawUrl = this.subUrl;
    // Clear the URL input immediately so credentials/tokens do not linger in UI state (ADR 0009).
    this.subUrl = '';
    this.addSheetGen += 1;
    this.profileCtrl?.submitAddSubscription(rawName, rawUrl, (): void => {
      this.subName = '';
      this.showAddProfileSheet = false;
    });
  }

  private saveEditProfile(): void {
    const target = this.activeSheetProfile();
    if (target === undefined) {
      return;
    }
    const nextName = this.editDraftName;
    const nextUrl = this.editDraftUrl;
    // Clear plaintext URL from UI state immediately (ADR 0009).
    this.editDraftUrl = '';
    this.editSheetGen += 1;
    this.profileCtrl?.runSaveEdit(target.id, nextName, nextUrl, (): void => {
      this.showEditProfileSheet = false;
    });
  }

  private currentWidthBp(): WidthBreakpoint {
    return this.breakpoint !== undefined ? this.breakpoint.widthBreakpoint : WidthBreakpoint.WIDTH_SM;
  }

  private sheetPreferType(): SheetType {
    return isMediumOrLarger(this.currentWidthBp()) ? SheetType.CENTER : SheetType.BOTTOM;
  }

  private buildBottomTabStyle(label: string, icon: Resource, activeIcon: Resource): BottomTabBarStyle {
    const symbol: TabBarSymbol = {
      normal: new SymbolGlyphModifier(icon)
        .fontSize(22)
        .fontColor([ThemeColors.textMuted]),
      selected: new SymbolGlyphModifier(activeIcon)
        .fontSize(22)
        .fontColor([ThemeColors.accentText])
    };
    return BottomTabBarStyle.of(symbol, label)
      .labelStyle({
        selectedColor: ThemeColors.accentText,
        unselectedColor: ThemeColors.textMuted
      });
  }

  @Builder
  private buildAddProfileSheet() {
    AddProfileSheet({
      subName: this.subName,
      subUrl: this.subUrl,
      profileBusy: this.profileBusy,
      errorText: this.addSheetError,
      sheetGen: this.addSheetGen,
      onNameChange: (v: string): void => {
        this.subName = v;
        this.addSheetError = '';
      },
      onUrlChange: (v: string): void => {
        if (!this.showAddProfileSheet) {
          return;
        }
        this.subUrl = v;
        this.addSheetError = '';
      },
      onSubmitSubscription: (): void => {
        this.submitAddSubscriptionFromSheet();
      },
      onError: (msg: string): void => {
        if (!this.showAddProfileSheet) {
          return;
        }
        this.addSheetError = msg;
      }
    })
  }

  @Builder
  private buildSwitchProfileSheet() {
    SwitchProfileSheet({
      profiles: this.profiles,
      selectedProfileId: this.selectedProfileId,
      runningProfileId: this.runningProfileId,
      sessionActive: this.isVpnSessionActive(),
      busy: this.profileBusy,
      onSelectProfile: (id: string): void => {
        this.showSwitchProfileSheet = false;
        if (id !== this.selectedProfileId) {
          this.profileCtrl?.runSelect(id);
        }
      },
      onManageProfiles: (): void => {
        this.showSwitchProfileSheet = false;
        this.switchTab(2);
      }
    })
  }

  @Builder
  private buildNodeSortSheet() {
    NodeSortSheet({
      nodeLayout: this.nodeLayout,
      nodeSortMode: this.nodeSortMode,
      onSetLayout: (mode: NodeLayoutMode): void => {
        this.nodeLayout = mode;
        this.prefs?.updateNodeLayout(mode).catch(() => {});
        this.showNodeSortSheet = false;
      },
      onSetSort: (mode: NodeSortMode): void => {
        this.nodeSortMode = mode;
        this.prefs?.updateNodeSortMode(mode).catch(() => {});
        this.showNodeSortSheet = false;
      }
    })
  }

  @Builder
  private buildProfileMoreSheet() {
    ProfileMoreSheet({
      profile: this.activeSheetProfile(),
      busy: this.profileBusy,
      onEdit: (): void => {
        if (this.activeProfileSheetId.length > 0) {
          this.openEditProfileSheet(this.activeProfileSheetId);
        }
      },
      onReimportLocal: (): void => {
        if (this.activeProfileSheetId.length > 0) {
          this.showProfileMoreSheet = false;
          this.profileCtrl?.replaceLocal(this.activeProfileSheetId);
        }
      },
      onShowInfo: (): void => {
        if (this.activeProfileSheetId.length > 0) {
          this.openProfileInfoSheet(this.activeProfileSheetId);
        }
      },
      onRollback: (): void => {
        if (this.activeProfileSheetId.length > 0) {
          this.showProfileMoreSheet = false;
          this.profileCtrl?.rollback(this.activeProfileSheetId);
        }
      },
      onAskDelete: (): void => {
        if (this.activeProfileSheetId.length > 0) {
          this.showProfileMoreSheet = false;
          this.profileCtrl?.askDelete(this.activeProfileSheetId);
        }
      }
    })
  }

  @Builder
  private buildEditProfileSheet() {
    EditProfileSheet({
      profile: this.activeSheetProfile(),
      draftName: this.editDraftName,
      draftUrl: this.editDraftUrl,
      busy: this.profileBusy,
      errorText: this.editSheetError,
      sheetGen: this.editSheetGen,
      onNameChange: (v: string): void => {
        this.editDraftName = v;
        this.editSheetError = '';
      },
      onUrlChange: (v: string): void => {
        if (!this.showEditProfileSheet) {
          return;
        }
        this.editDraftUrl = v;
        this.editSheetError = '';
      },
      onSave: (): void => {
        this.saveEditProfile();
      },
      onError: (msg: string): void => {
        if (!this.showEditProfileSheet) {
          return;
        }
        this.editSheetError = msg;
      }
    })
  }

  @Builder
  private buildProfileInfoSheet() {
    ProfileInfoSheet({
      profile: this.activeSheetProfile()
    })
  }

  @Builder
  private buildGlobalExitSheet() {
    GlobalExitSheet({
      candidates: this.activeProfileRouting()?.globalCandidates ?? [],
      selectedTag: this.globalOutbound,
      nodeDelayMap: this.nodeDelayMap,
      memberTypeMap: this.memberTypeMap,
      busy: this.switchingPolicy || this.connectBusy || this.stopBusy,
      onPick: (tag: string): void => {
        this.showGlobalExitSheet = false;
        this.sessionCtrl?.applyPolicyChange(
          this.buildPolicyWithOverrides('global', this.dnsStrategy, tag)
        ).catch(() => {});
      }
    })
  }

  @Builder
  private buildDnsStrategySheet() {
    DnsStrategySheet({
      dnsStrategy: this.dnsStrategy,
      isConnected: this.isSessionConnected(),
      busy: this.connectBusy || this.stopBusy || this.switchingPolicy,
      onSelect: (strategy: DnsStrategy): void => {
        this.showDnsSheet = false;
        if (strategy !== this.dnsStrategy) {
          this.sessionCtrl?.applyPolicyChange(
            this.buildPolicyWithOverrides(this.routingMode, strategy, this.globalOutbound)
          ).catch(() => {});
        }
      }
    })
  }

  @Builder
  private buildProbeUrlSheet() {
    ProbeUrlSheet({
      currentUrl: this.nodeProbeUrl,
      draftUrl: this.probeDraftUrl,
      errorText: this.probeSheetError,
      onDraftChange: (v: string): void => {
        this.probeDraftUrl = v;
        if (this.probeSheetError.length > 0) {
          this.probeSheetError = '';
        }
      },
      onPickPreset: (url: string): void => {
        this.saveProbeUrl(url);
      },
      onSave: (): void => {
        this.saveProbeUrl(this.probeDraftUrl);
      }
    })
  }

  @Builder
  private buildThemeModeSheet() {
    ThemeModeSheet({
      themeMode: this.themeMode,
      onSelect: (mode: ThemeMode): void => {
        this.showThemeSheet = false;
        this.applyThemeMode(mode);
      }
    })
  }

  @Builder
  private buildNotifySheet() {
    NotifySheet({
      permission: this.notificationPermission,
      busy: this.notificationBusy,
      onRequestEnable: (): void => {
        this.requestNotificationEnable();
      },
      onOpenSettings: (): void => {
        this.openNotificationSettings();
      }
    })
  }

  @Builder
  private buildConnectionDetailSheet() {
    ConnectionDetailSheet({
      connection: this.activeDetailConnection(),
      nowMs: this.connectionsNowMs,
      busy: this.connectionsBusy,
      onCopy: (label: string, value: string): void => {
        this.copyPlainText(label, value).catch(() => {});
      },
      onCloseConnection: (id: string): void => {
        this.closeSingleConnection(id).catch(() => {});
      }
    })
  }

  @Builder
  private buildConnectionsMoreMenu() {
    Menu() {
      MenuItemGroup({ header: '排序方式' }) {
        MenuItem({
          content: '最新建立',
          symbolEndIcon: this.connectionsSortMode === 'date' ?
            new SymbolGlyphModifier($r('sys.symbol.checkmark')).fontColor([ThemeColors.accentText]) : undefined
        })
          .id('conn-sort-date')
          .onClick((): void => {
            this.connectionsSortMode = 'date';
          })

        MenuItem({
          content: '实时速率',
          symbolEndIcon: this.connectionsSortMode === 'rate' ?
            new SymbolGlyphModifier($r('sys.symbol.checkmark')).fontColor([ThemeColors.accentText]) : undefined
        })
          .id('conn-sort-rate')
          .onClick((): void => {
            this.connectionsSortMode = 'rate';
          })

        MenuItem({
          content: '总流量',
          symbolEndIcon: this.connectionsSortMode === 'total' ?
            new SymbolGlyphModifier($r('sys.symbol.checkmark')).fontColor([ThemeColors.accentText]) : undefined
        })
          .id('conn-sort-total')
          .onClick((): void => {
            this.connectionsSortMode = 'total';
          })
      }

      MenuItemGroup() {
        if (this.connectionsTab === 'active' || this.connectionsTab === 'all') {
          MenuItem({ content: '断开全部连接' })
            .id('conn-menu-close-all')
            .contentFontColor(this.connectionsCounts().active > 0 ? ThemeColors.statusError : ThemeColors.textMuted)
            .enabled(this.connectionsCounts().active > 0 && !this.connectionsBusy && this.connectionReadFailures === 0)
            .onClick((): void => {
              this.confirmCloseAllConnections();
            })
        }
        if (this.connectionsTab === 'closed' || this.connectionsTab === 'all') {
          MenuItem({ content: '清空已关闭记录' })
            .id('conn-menu-clear-closed')
            .contentFontColor(this.connectionsCounts().closed > 0 ? ThemeColors.statusError : ThemeColors.textMuted)
            .enabled(this.connectionsCounts().closed > 0 && !this.connectionsBusy)
            .onClick((): void => {
              this.clearClosedConnections().catch(() => {});
            })
        }
      }
    }
  }

  @Builder
  private buildConnectionsNavMenus() {
    Row({ space: isMediumOrLarger(this.currentWidthBp()) ? 8 : 3 }) {
      Row() {
        Row() {
          SymbolGlyph($r('sys.symbol.magnifyingglass'))
            .fontSize(18)
            .fontColor([
              !this.isSessionConnected() || !this.connectionsFeatureEnabled() ? ThemeColors.textMuted :
                (this.connectionsSearchOpen ?
                  ThemeColors.accentText : ThemeColors.textPrimary)
            ])
            .animation(ThemeMotion.colorFast())
        }
        .width(38)
        .height(38)
        .borderRadius(999)
        .backgroundColor(ThemeColors.circleBtnBg)
        .justifyContent(FlexAlign.Center)
      }
      .id('conn-search-toggle-btn')
      .width(44)
      .height(44)
      .justifyContent(FlexAlign.Center)
      .enabled(this.isSessionConnected() && this.connectionsFeatureEnabled())
      .opacity(this.isSessionConnected() && this.connectionsFeatureEnabled() ? 1 : 0.45)
      .accessibilityText('搜索连接')
      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.92 })
      .onClick((): void => {
        this.getUIContext().animateTo({ curve: ThemeMotion.springSnappy() }, (): void => {
          this.connectionsSearchOpen = !this.connectionsSearchOpen;
          if (!this.connectionsSearchOpen) {
            this.connectionsSearchQuery = '';
          }
        });
      })

      Row() {
        Row() {
          SymbolGlyph(this.connectionsPaused ? $r('sys.symbol.play') : $r('sys.symbol.pause'))
            .fontSize(16)
            .fontColor([
              !this.isSessionConnected() || !this.connectionsFeatureEnabled() ? ThemeColors.textMuted :
                (this.connectionsPaused ? ThemeColors.statusWarn : ThemeColors.textPrimary)
            ])
            .animation(ThemeMotion.colorFast())
        }
        .width(38)
        .height(38)
        .borderRadius(999)
        .backgroundColor(ThemeColors.circleBtnBg)
        .justifyContent(FlexAlign.Center)
      }
      .id('conn-pause-toggle-btn')
      .width(44)
      .height(44)
      .justifyContent(FlexAlign.Center)
      .enabled(this.isSessionConnected() && this.connectionsFeatureEnabled())
      .opacity(this.isSessionConnected() && this.connectionsFeatureEnabled() ? 1 : 0.45)
      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.92 })
      .accessibilityText(this.connectionsPaused ? '恢复刷新' : '暂停刷新')
      .onClick((): void => {
        this.connectionsPaused = !this.connectionsPaused;
        if (this.connectionsPaused) {
          if (this.connectionReadKind === 'auto') {
            this.connectionsGeneration++;
            this.connectionsLoading = false;
          }
          this.stopConnectionsTimer();
          this.showToast('已暂停刷新');
        } else {
          this.startConnectionsTimer();
          this.showToast('已恢复实时刷新');
        }
      })

      Row() {
        Row() {
          SymbolGlyph($r('sys.symbol.dot_grid_1x2'))
            .fontSize(17)
            .fontColor([
              !this.isSessionConnected() || !this.connectionsFeatureEnabled() ? ThemeColors.textMuted :
                (this.connectionsSortMode !== 'date' ? ThemeColors.accentText : ThemeColors.textPrimary)
            ])
            .animation(ThemeMotion.colorFast())
        }
        .width(38)
        .height(38)
        .borderRadius(999)
        .backgroundColor(ThemeColors.circleBtnBg)
        .justifyContent(FlexAlign.Center)
      }
      .id('conn-more-menu-btn')
      .width(44)
      .height(44)
      .justifyContent(FlexAlign.Center)
      .enabled(this.isSessionConnected() && this.connectionsFeatureEnabled())
      .opacity(this.isSessionConnected() && this.connectionsFeatureEnabled() ? 1 : 0.45)
      .clickEffect({ level: ClickEffectLevel.LIGHT, scale: 0.92 })
      .accessibilityText('更多操作')
      .bindMenu(
        this.isSessionConnected() && this.connectionsFeatureEnabled() ?
          this.buildConnectionsMoreMenu() : undefined
      )
    }
    .height(44)
    .alignItems(VerticalAlign.Center)
  }

  @Builder
  private buildManualBundleSheet() {
    ManualBundleSheet({
      draftText: this.manualBundleDraft,
      errorText: this.manualBundleError,
      sheetGen: this.manualSheetGen,
      onDraftChange: (v: string): void => {
        this.manualBundleDraft = v;
        if (this.manualBundleError.length > 0) {
          this.manualBundleError = '';
        }
      },
      onSubmit: (): void => {
        this.submitManualBundles();
      }
    })
  }

  @Builder
  private buildLogMenu() {
    Menu() {
      MenuItem({ content: '复制可见日志', symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.square_and_square')) })
        .id('copy-visible-logs-btn')
        .enabled(this.filteredLogs().length > 0)
        .onClick((): void => { this.copyVisibleLogs(); })
      MenuItem({ content: '清空当前显示', symbolStartIcon: new SymbolGlyphModifier($r('sys.symbol.trash')) })
        .id('clear-logs-btn')
        .enabled(this.logEntries.length > 0)
        .onClick((): void => { this.clearLogs(); })
    }
  }

  @Builder
  private utilityIcon(icon: Resource) {
    Stack({ alignContent: Alignment.Center }) {
      SymbolGlyph(icon).fontSize(18).fontColor([ThemeColors.textPrimary])
    }
    .width(38).height(38)
    .borderRadius(19)
    .backgroundColor(ThemeColors.circleBtnBg)
  }

  private processPanelSelected(): boolean {
    return this.processOpen && isMediumOrLarger(this.currentWidthBp());
  }

  @Builder
  private buildLogActions() {
    Row({ space: isMediumOrLarger(this.currentWidthBp()) ? 8 : 3 }) {
      Row() {
        Row({ space: 7 }) {
          if (isMediumOrLarger(this.currentWidthBp())) {
            SymbolGlyph($r('sys.symbol.doc_text'))
              .fontSize(17)
              .fontColor([this.processOpen ? ThemeColors.accentText : ThemeColors.textPrimary])
          }
          Text('进程日志')
            .fontSize(isMediumOrLarger(this.currentWidthBp()) ? 14 : 13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.processPanelSelected() ?
              ThemeColors.accentText : ThemeColors.textPrimary)
        }
        .height(40)
        .padding({ left: isMediumOrLarger(this.currentWidthBp()) ? 13 : 7,
          right: isMediumOrLarger(this.currentWidthBp()) ? 13 : 7 })
        .borderRadius(20)
        .borderWidth(1)
        .borderColor(this.processPanelSelected() ? ThemeColors.accentText : Color.Transparent)
        .backgroundColor(this.processPanelSelected() ?
          ThemeColors.tileSelectedBg : ThemeColors.circleBtnBg)
        .animation(ThemeMotion.colorFast())
      }
      .id('process-logs-btn')
      .focusable(true)
      .height(44)
      .accessibilityText(this.processPanelSelected() ? '收起进程日志' : '查看进程日志')
      .onClick((): void => {
        if (isMediumOrLarger(this.currentWidthBp())) {
          if (!this.processOpen) {
            this.refreshLifecycleLogs();
          }
          this.processOpen = !this.processOpen;
        } else {
          this.refreshLifecycleLogs();
          this.openSubPage('process_logs');
        }
      })
      Row() {
        this.utilityIcon(this.logSearchOpen ? $r('sys.symbol.xmark') : $r('sys.symbol.magnifyingglass'))
      }
      .id('logs-search-btn')
      .focusable(true)
      .width(44).height(44).justifyContent(FlexAlign.Center)
      .accessibilityText(this.logSearchOpen ? '关闭搜索' : '搜索日志')
      .onClick((): void => {
        this.getUIContext().animateTo({ curve: ThemeMotion.springSnappy() }, (): void => {
          this.logSearchOpen = !this.logSearchOpen;
          if (!this.logSearchOpen) {
            this.logSearch = '';
          }
        });
      })
      Row() {
        this.utilityIcon($r('sys.symbol.dot_grid_1x2'))
      }
      .id('logs-more-btn')
      .focusable(true)
      .width(44).height(44).justifyContent(FlexAlign.Center)
      .accessibilityText('更多操作')
      .bindMenu(this.buildLogMenu())
    }
    .height(44)
  }

  @Builder
  private buildUtilityHeader(page: string) {
    Row({ space: isMediumOrLarger(this.currentWidthBp()) ? 8 : 3 }) {
      Row() {
        this.utilityIcon($r('sys.symbol.chevron_left'))
      }
      .width(44).height(44).justifyContent(FlexAlign.Center)
      .id(page === 'connections' ? 'conn-back-btn' : 'logs-back-btn')
      .focusable(true)
      .accessibilityText('返回')
      .onClick((): void => { this.navPathStack.pop(); })
      Text(page === 'connections' ? '连接' : (page === 'logs' ? '运行日志' : '诊断'))
        .fontSize(isMediumOrLarger(this.currentWidthBp()) ? 23 : 19)
        .fontWeight(FontWeight.Bold)
        .fontColor(ThemeColors.textPrimary)
        .maxLines(1)
        .minFontSize(15)
        .layoutWeight(1)
      if (!isMediumOrLarger(this.currentWidthBp())) {
        if (page === 'logs') {
          this.buildLogActions()
        } else if (page === 'connections') {
          this.buildConnectionsNavMenus()
        }
      }
    }
    .width('100%')
    .constraintSize({ maxWidth: standardContentMaxWidth(this.currentWidthBp()) })
    .padding({ top: isMediumOrLarger(this.currentWidthBp()) ? 16 : 6, bottom: 12 })
  }

  @Builder
  private buildProcessPanel() {
    ProcessLogPanel({
      groups: this.processGroups,
      liveKey: this.connectionStatus === 'connected' && this.snapshotView?.session.state === 'Connected' ?
        this.liveProcessKey : '',
      readFailed: this.processReadFailed,
      coreDescriptor: this.coreDescriptor,
      onRefresh: (): void => { this.refreshLifecycleLogs(); },
      onClear: (): void => { this.clearLifecycleLogs(); },
      onCopyDiagnostic: (): void => { this.copyDiagnosticReport(); }
    })
  }

  @Builder
  private buildNavDestination(name: string) {
    if (name === 'logs') {
      NavDestination() {
        Column() {
          this.buildUtilityHeader('logs')
          Column() {
            LogsPage({
              widthBp: this.currentWidthBp(),
              entries: this.filteredLogs(),
              hasEntries: this.logEntries.length > 0,
              filter: this.logFilter,
              query: this.logSearch,
              searching: this.logSearchOpen,
              split: this.processOpen,
              autoPullLogs: this.autoPullLogs,
              canPullLogs: this.connectionStatus === 'connected' && this.snapshotView?.session.state === 'Connected',
              serviceEnded: this.connectionStatus === 'service_ended' && this.logEntries.length > 0,
              failed: this.logPullFailed,
              cleared: this.logCleared,
              dropped: this.logDropped,
              onToggleAutoPull: (isOn: boolean): void => {
                this.autoPullLogs = isOn;
                if (isOn) {
                  this.pullLogs();
                  this.startAutoLogTimer();
                } else {
                  this.stopAutoLogTimer();
                }
              },
              onSearch: (value: string): void => { this.logSearch = value; },
              onFilter: (level: LogLevel | 'all'): void => { this.logFilter = level; },
              onPullLogs: (): void => { this.pullLogs(); },
              actions: () => { this.buildLogActions(); },
              processPanel: () => { this.buildProcessPanel(); }
            })
          }
          .width('100%')
          .layoutWeight(1)
        }
        .width('100%').height('100%').padding({ left: 16, right: 16 })
      }
      .hideTitleBar(true)
      .backgroundColor(ThemeColors.bgCanvas)
      .onShown((): void => {
        this.logsPageVisible = true;
        if (this.autoPullLogs || (!this.logCleared && this.logEntries.length === 0)) {
          this.pullLogs();
        }
        this.startAutoLogTimer();
      })
      .onHidden((): void => {
        this.logsPageVisible = false;
        this.stopAutoLogTimer();
      })
    } else if (name === 'process_logs') {
      NavDestination() {
        Column() {
          this.buildUtilityHeader('process_logs')
          Column() {
            this.buildProcessPanel()
          }
          .width('100%')
          .constraintSize({ maxWidth: standardContentMaxWidth(this.currentWidthBp()) })
          .layoutWeight(1)
        }
        .width('100%').height('100%').padding({ left: 16, right: 16 })
      }
      .hideTitleBar(true)
      .backgroundColor(ThemeColors.bgCanvas)
      .onShown((): void => { this.processPageVisible = true; })
      .onHidden((): void => { this.processPageVisible = false; })
    } else if (name === 'about') {
      NavDestination() {
        AboutPage({
          widthBp: this.currentWidthBp(),
          versionName: this.self?.versionName ?? '',
          coreLabel: this.coreDescriptor.linked ?
            `${this.coreDescriptor.coreId} ${this.coreDescriptor.coreVersion}` : ''
        })
      }
      .title('关于')
      .backgroundColor(ThemeColors.bgCanvas)
    } else if (name === 'app_proxy') {
      NavDestination() {
        AppProxyPage({
          widthBp: this.currentWidthBp(),
          mode: this.appProxyMode,
          bundles: this.activeAppProxyBundlesFor(this.appProxyMode),
          isConnected: this.isSessionConnected(),
          busy: this.connectBusy || this.stopBusy || this.switchingPolicy,
          onSelectMode: (m: AppProxyMode): void => {
            this.selectAppProxyMode(m);
          },
          onOpenCatalog: (): void => {
            this.navPathStack.pushPath({ name: 'app_catalog' });
          },
          onOpenManualSheet: (): void => {
            this.manualBundleDraft = '';
            this.manualBundleError = '';
            this.manualSheetGen += 1;
            this.showManualBundleSheet = true;
          },
          onRemoveBundle: (pkg: string): void => {
            const next = this.activeAppProxyBundlesFor(this.appProxyMode).filter((p: string): boolean => p !== pkg);
            this.setActiveAppProxyList(next);
          },
          onClearBundles: (): void => {
            this.setActiveAppProxyList([]);
          }
        })
      }
      .title('分应用代理')
      .backgroundColor(ThemeColors.bgCanvas)
      .onHidden((): void => {
        if (this.navPathStack.getAllPathName().indexOf('app_proxy') < 0) {
          this.flushAppProxyOnExit();
        }
      })
      .onDisAppear((): void => {
        this.flushAppProxyOnExit();
      })
    } else if (name === 'app_catalog') {
      NavDestination() {
        AppCatalogPickerPage({
          widthBp: this.currentWidthBp(),
          selectedBundles: this.activeAppProxyBundlesFor(this.appProxyMode),
          onToggleBundle: (pkg: string): void => {
            this.toggleAppProxyBundle(pkg);
          },
          onToggleFilteredAll: (filtered: string[], allSelected: boolean): void => {
            this.toggleAppProxyFilteredAll(filtered, allSelected);
          }
        })
      }
      .title('选择常见应用')
      .backgroundColor(ThemeColors.bgCanvas)
    } else if (name === 'connections') {
      NavDestination() {
        Column() {
          Column() {
            this.buildUtilityHeader('connections')
          }
          .width('100%')
          .padding({ left: 16, right: 16 })
          Column() {
            ConnectionsPage({
              widthBp: this.currentWidthBp(),
              isConnected: this.isSessionConnected(),
              connectionsEnabled: this.connectionsFeatureEnabled(),
              connections: this.connections,
              nowMs: this.connectionsNowMs,
              loading: this.connectionsLoading,
              refreshFailed: this.connectionReadFailures > 0 && (this.connectionReadFailures >= 2 ||
                this.connectionsLoadedEpoch !== this.client.currentEpoch || this.connectionsPaused),
              hasSnapshot: this.connectionsLoadedEpoch === this.client.currentEpoch,
              busy: this.connectionsBusy,
              tab: this.connectionsTab,
              sortMode: this.connectionsSortMode,
              searchOpen: this.connectionsSearchOpen,
              searchQuery: this.connectionsSearchQuery,
              onChangeTab: (tab: ConnectionStateFilter): void => {
                this.connectionsTab = tab;
              },
              onSearchQueryChange: (q: string): void => {
                this.connectionsSearchQuery = q;
              },
              onClearSearch: (): void => {
                this.connectionsSearchQuery = '';
                this.connectionsSearchOpen = false;
              },
              onReload: (): void => {
                this.refreshConnections().catch(() => {});
              },
              onOpenDetail: (id: string): void => {
                this.activeConnectionDetailId = id;
                this.connectionsNowMs = Date.now();
                this.showConnectionDetailSheet = true;
              },
              onCloseConnection: (id: string): void => {
                this.closeSingleConnection(id).catch(() => {});
              },
              onReturnHome: (): void => {
                this.navPathStack.pop();
                this.switchTab(0);
              }
            }) {
              this.buildConnectionsNavMenus()
            }
          }
          .width('100%')
          .layoutWeight(1)
        }
        .width('100%')
        .height('100%')
      }
      .hideTitleBar(true)
      .backgroundColor(ThemeColors.bgCanvas)
      .onShown((): void => {
        this.connectionsPageVisible = true;
        if (this.connectionsTimer >= 0) this.pollVisibleConnections();
        this.connectionsNowMs = Date.now();
        this.startConnectionsTimer();
      })
      .onHidden((): void => {
        this.connectionsPageVisible = false;
        this.startConnectionsTimer();
      })
      .onBackPressed((): boolean => {
        this.connectionsPageVisible = false;
        this.startConnectionsTimer();
        return false;
      })
    }
  }

  build() {
    Navigation(this.navPathStack) {
      Column() {
        HdsTabs({ controller: this.tabsController }) {
        TabContent() {
          HomeTab({
            widthBp: this.currentWidthBp(),
            profiles: this.profiles,
            selectedProfile: this.selectedProfileMeta(),
            runningProfile: this.runningProfileMeta(),
            effectiveStatus: this.effectiveStatus(),
            snapshotView: this.snapshotView,
            coreLinked: this.coreDescriptor.linked,
            routingModesEnabled: isControlEnabled(this.coreDescriptor, 'routingModes'),
            connectBusy: this.connectBusy,
            stopBusy: this.stopBusy,
            switchingPolicy: this.switchingPolicy,
            serviceEndedAbnormal: this.serviceEndedAbnormal,
            homeErrorKind: this.homeErrorKind,
            userErrorText: this.userErrorText,
            profileErrorText: this.profileErrorText,
            uptimeText: this.uptimeText,
            trafficAvailable: this.trafficAvailable,
            rxRateText: this.rxRateText,
            rxTotalText: this.rxTotalText,
            txRateText: this.txRateText,
            txTotalText: this.txTotalText,
            routingMode: this.routingMode,
            globalSupported: this.activeProfileRouting()?.globalSupported ?? true,
            directSupported: this.activeProfileRouting()?.directSupported ?? true,
            globalOutbound: this.globalOutbound,
            globalCandidatesCount: this.activeProfileRouting()?.globalCandidates.length ?? 0,
            policyGroupsCount: (this.isSessionConnected() ? this.nodeGroups : this.offlineNodeGroups).length,
            globalExitDelay: this.globalExitDelay(),
            canStart: this.canStartUi(),
            canCancel: this.canCancelUi(),
            canStop: this.canStopUi(),
            connectionsEnabled: this.connectionsFeatureEnabled() && this.summaryCounts !== undefined,
            activeConnectionsCount: this.summaryCounts?.active ?? 0,
            closedConnectionsCount: this.summaryCounts?.closed ?? 0,
            appProxyMode: this.appProxyMode,
            appProxyBundlesCount: this.appProxyBundles.length,
            appProxyBusy: this.appProxyReconnecting || this.appProxyApplying ||
              this.switchingPolicy || this.connectBusy || this.stopBusy,
            appProxyReconnecting: this.appProxyReconnecting,
            onConnect: (): void => {
              this.sessionCtrl?.runConnect();
            },
            onDisconnect: (): void => {
              this.sessionCtrl?.runDisconnect();
            },
            onReconnectSelected: (): void => {
              this.sessionCtrl?.runReconnect();
            },
            onOpenLogs: (): void => {
              this.openSubPage('logs');
            },
            onOpenNodes: (): void => {
              this.switchTab(1);
            },
            onOpenProfiles: (): void => {
              this.switchTab(2);
            },
            onOpenAddProfile: (): void => {
              this.openAddProfileSheet();
            },
            onImportLocal: (): void => {
              this.profileCtrl?.runImportLocal();
            },
            onOpenSwitchProfile: (): void => {
              this.showSwitchProfileSheet = true;
            },
            onOpenGlobalExit: (): void => {
              this.showGlobalExitSheet = true;
            },
            onSetRoutingMode: (mode: RoutingMode): void => {
              this.sessionCtrl?.applyPolicyChange(
                this.buildPolicyWithOverrides(mode, this.dnsStrategy, this.globalOutbound)
              ).catch(() => {});
            },
            onOpenConnections: (): void => {
              this.openSubPage('connections');
            },
            onOpenAppProxy: (): void => {
              this.openSubPage('app_proxy');
            }
          })
        }
        .tabBar(this.buildBottomTabStyle('首页', $r('sys.symbol.house'), $r('sys.symbol.house_fill')))

        TabContent() {
          NodesTab({
            widthBp: this.currentWidthBp(),
            profilesCount: this.profiles.length,
            groups: this.isSessionConnected() ? this.nodeGroups : this.offlineNodeGroups,
            isConnected: this.isSessionConnected(),
            runtimeGroupsState: this.runtimeGroupsState,
            groupsEnabled: isControlEnabled(this.coreDescriptor, 'groups'),
            nodeSelectionEnabled: isControlEnabled(this.coreDescriptor, 'nodeSelection'),
            probeEnabled: isControlEnabled(this.coreDescriptor, 'probe'),
            bridgeAbiVersion: this.coreDescriptor.bridgeAbiVersion,
            nodesBusy: this.nodesBusy,
            probingGroupId: this.probingGroupId,
            nodeLayout: this.nodeLayout,
            nodeSortMode: this.nodeSortMode,
            nodeLatencyMap: this.nodeLatencyMap,
            expandedGroupIds: this.expandedGroupIds,
            onOpenAddProfile: (): void => {
              this.openAddProfileSheet();
            },
            onImportLocal: (): void => {
              this.profileCtrl?.runImportLocal();
            },
            onOpenSortSheet: (): void => {
              this.showNodeSortSheet = true;
            },
            onToggleGroup: (groupId: string): void => {
              this.getUIContext().animateTo({ curve: ThemeMotion.springStandard() }, (): void => {
                this.nodesCtrl?.toggleGroupExpanded(groupId);
              });
            },
            onToggleAllGroups: (): void => {
              const currentGroups = this.isSessionConnected() ? this.nodeGroups : this.offlineNodeGroups;
              this.getUIContext().animateTo({ curve: ThemeMotion.springStandard() }, (): void => {
                this.nodesCtrl?.toggleAllGroupsExpanded(currentGroups);
              });
            },
            onReloadGroups: (): void => {
              this.nodesCtrl?.runLoadGroups();
            },
            onSelectNode: (groupId: string, nodeId: string): void => {
              this.nodesCtrl?.runSelectNode(groupId, nodeId);
            },
            onProbeGroup: (group: NodeGroup): void => {
              this.nodesCtrl?.runProbeGroup(group, this.nodeProbeUrl);
            }
          })
        }
        .tabBar(this.buildBottomTabStyle('节点', $r('sys.symbol.worldclock'), $r('sys.symbol.worldclock_fill')))

        TabContent() {
          ProfilesTab({
            widthBp: this.currentWidthBp(),
            profiles: this.profiles,
            selectedProfileId: this.selectedProfileId,
            runningProfileId: this.runningProfileId,
            sessionActive: this.isVpnSessionActive(),
            profileBusy: this.profileBusy,
            refreshingProfileId: this.refreshingProfileId,
            userErrorText: this.profileErrorText,
            onOpenAddProfile: (): void => {
              this.openAddProfileSheet();
            },
            onImportLocal: (): void => {
              this.profileCtrl?.runImportLocal();
            },
            onRefreshAll: (): void => {
              this.profileCtrl?.refreshAll();
            },
            onSelectProfile: (id: string): void => {
              if (id !== this.selectedProfileId) {
                this.profileCtrl?.runSelect(id);
              }
            },
            onRefreshProfile: (id: string): void => {
              this.profileCtrl?.refreshSingle(id);
            },
            onMoreProfile: (id: string): void => {
              this.activeProfileSheetId = id;
              this.showProfileMoreSheet = true;
            }
          })
        }
        .tabBar(this.buildBottomTabStyle('配置', $r('sys.symbol.doc_text'), $r('sys.symbol.doc_text_fill')))

        TabContent() {
          SettingsTab({
            widthBp: this.currentWidthBp(),
            dnsStrategy: this.dnsStrategy,
            appProxySummary: this.appProxyRowSummary(),
            appProxyBusy: this.appProxyReconnecting || this.appProxyApplying ||
              this.switchingPolicy || this.connectBusy || this.stopBusy,
            appProxyReconnecting: this.appProxyReconnecting,
            nodeProbeUrl: this.nodeProbeUrl,
            themeMode: this.themeMode,
            notificationPermission: this.notificationPermission,
            versionName: this.self?.versionName ?? '',
            dnsPolicyEnabled: isControlEnabled(this.coreDescriptor, 'dnsPolicy'),
            probeEnabled: isControlEnabled(this.coreDescriptor, 'probe'),
            connectionsSummary: this.connectionsSettingsSummary(),
            onOpenDnsSheet: (): void => {
              this.showDnsSheet = true;
            },
            onOpenAppProxy: (): void => {
              this.openSubPage('app_proxy');
            },
            onOpenProbeUrlSheet: (): void => {
              const isPreset = this.nodeProbeUrl === 'https://www.gstatic.com/generate_204' ||
                this.nodeProbeUrl === 'https://cp.cloudflare.com/generate_204';
              this.probeDraftUrl = isPreset ? '' : this.nodeProbeUrl;
              this.probeSheetError = '';
              this.showProbeUrlSheet = true;
            },
            onOpenConnections: (): void => {
              this.openSubPage('connections');
            },
            onOpenThemeSheet: (): void => {
              this.showThemeSheet = true;
            },
            onOpenNotifySheet: (): void => {
              this.pageForeground = true;
    this.startConnectionsTimer();
    this.notifications?.refreshPermission().catch(() => {});
              this.showNotifySheet = true;
            },
            onOpenLogs: (): void => {
              this.openSubPage('logs');
            },
            onOpenAbout: (): void => {
              this.openSubPage('about');
            }
          })
        }
        .tabBar(this.buildBottomTabStyle('设置', $r('sys.symbol.gearshape'), $r('sys.symbol.gearshape_fill')))
      }
      .barPosition(BarPosition.End)
      .vertical(false)
      .barOverlap(true)
      .barMode(BarMode.Fixed)
      .barBackgroundColor(Color.Transparent)
      .animationDuration(220)
      .barFloatingStyle({
        barWidth: { mediumWidth: 350, largeWidth: 392 },
        systemMaterialEffect: {
          materialType: hdsMaterial.MaterialType.IMMERSIVE,
          materialLevel: hdsMaterial.MaterialLevel.ADAPTIVE
        }
      })
      .onSelected((index: number): void => {
        this.currentTab = index;
      })
      .onChange((index: number): void => {
        this.onTabChanged(index);
      })
      .layoutWeight(1)
      .width('100%')

      Column()
        .height(0)
        .bindSheet($$this.showAddProfileSheet, this.buildAddProfileSheet(), {
          title: { title: '添加订阅' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas,
          onDisappear: (): void => {
            this.addSheetGen += 1;
            this.subUrl = '';
            this.addSheetError = '';
          }
        })

      Column()
        .height(0)
        .bindSheet($$this.showSwitchProfileSheet, this.buildSwitchProfileSheet(), {
          title: { title: '切换配置' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCard
        })

      Column()
        .height(0)
        .bindSheet($$this.showGlobalExitSheet, this.buildGlobalExitSheet(), {
          title: { title: '选择全局节点' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showNodeSortSheet, this.buildNodeSortSheet(), {
          title: { title: '排序与视图' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showProfileMoreSheet, this.buildProfileMoreSheet(), {
          title: { title: this.activeSheetProfile()?.name ?? '更多操作' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showEditProfileSheet, this.buildEditProfileSheet(), {
          title: { title: this.activeSheetProfile()?.source === 'subscription' ? '编辑名称与链接' : '重命名' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas,
          onDisappear: (): void => {
            this.editSheetGen += 1;
            this.editDraftUrl = '';
            this.editSheetError = '';
          }
        })

      Column()
        .height(0)
        .bindSheet($$this.showProfileInfoSheet, this.buildProfileInfoSheet(), {
          title: { title: '配置信息' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showDnsSheet, this.buildDnsStrategySheet(), {
          title: { title: 'DNS 解析' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showProbeUrlSheet, this.buildProbeUrlSheet(), {
          title: { title: '延迟测速地址' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas,
          onDisappear: (): void => {
            this.probeSheetError = '';
          }
        })

      Column()
        .height(0)
        .bindSheet($$this.showThemeSheet, this.buildThemeModeSheet(), {
          title: { title: '深色模式' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showNotifySheet, this.buildNotifySheet(), {
          title: { title: '状态栏与通知' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showManualBundleSheet, this.buildManualBundleSheet(), {
          title: { title: '手动添加包名' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas,
          onDisappear: (): void => {
            this.manualSheetGen += 1;
            this.manualBundleDraft = '';
            this.manualBundleError = '';
          }
        })

      Column()
        .height(0)
        .bindSheet($$this.showConnectionDetailSheet, this.buildConnectionDetailSheet(), {
          title: { title: '连接详情' },
          height: SheetSize.FIT_CONTENT,
          preferType: this.sheetPreferType(),
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas,
          onDisappear: (): void => {
            this.activeConnectionDetailId = '';
          }
        })
      }
      .height('100%')
      .width('100%')
      .backgroundColor(ThemeColors.bgCanvas)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
    }
    .mode(NavigationMode.Stack)
    .hideTitleBar(true)
    .hideToolBar(true)
    .navDestination(this.buildNavDestination)
    .width('100%')
    .height('100%')
    .backgroundColor(ThemeColors.bgCanvas)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }
}
