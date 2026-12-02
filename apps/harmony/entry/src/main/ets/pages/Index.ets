import { common, Want } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { BusinessError, pasteboard } from '@kit.BasicServicesKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { http, vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge from 'libproxypane.so';
import {
  buildDiagnosticReport, canCancelConnection, canStartConnection, canStopConnection, ConnectionStatus,
  CONTROL_SOCKET, ControlSessionClient, CoreCapabilityEntry, CoreDescriptor, describeUserError, DnsStrategy,
  formatByteCount, formatByteRate, formatDuration, formatProbeDelay, formatRoutingModeLabel,
  formatServiceStateLabel, GroupMember, isControlEnabled, LogEntry, MAX_PROBE_NODES, NodeGroup, NodeLayoutMode,
  NodeSortMode, NotificationPermission, PolicySwitch, PolicySwitchPorts, PolicySwitchState, ProbeNodeResult,
  ProfileRoutingCapabilities, projectVpnNotification, RoutingMode, runBatchedProbe, ServiceSnapshot, SessionPolicy,
  SessionPreferencesStore, StopResult, StructuredLatency, ThemeMode, toStructuredLatency, TrafficSnapshot,
  unavailableCoreDescriptor, validProbeUrl, VpnNotificationController, VpnNotificationSpec, VpnNotificationState
} from '@proxypane/contract';
import {
  analyzeProfileGroups, analyzeProfileRouting, buildCoreDescriptor, CORE_DIALECT, CORE_FAMILY, CORE_ID, checkProfile,
  deriveProfileCheck, MAX_CONFIG_BYTES
} from '@proxypane/vpn';
import {
  formatProfileRef, ProfileActionError, ProfileManager, ProfileMeta, ProfileStore,
  ProfileValidation, StoreError, SubscriptionDownloader
} from '@proxypane/profile-store';
import { openProfileStore } from '@proxypane/profile-store/harmony/HarmonyStore';
import { HarmonySubscriptionTransport } from '@proxypane/profile-store/harmony/HarmonySubscriptionTransport';
import { LocalSocketTransport } from '../control/LocalSocketTransport';
import { SelfInfo, selfInfo, VPN_ABILITY } from '../control/ControlRevision';
import { HarmonyPreferencesStorage } from '../control/HarmonyPreferencesStorage';
import { VpnAuthObserver } from '../control/VpnAuthObserver';
import { HarmonyNotificationPort } from '../notification/HarmonyNotificationPort';
import { ThemeColors, ThemeFont } from '../theme/ThemeTokens';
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

const STATUS_TAG = 'PPStatus';
const CONNECT_DEADLINE_MS = 10000;
const LOG_PULL_LIMIT = 20;
const MAX_DISPLAY_LOGS = 40;
const AUTO_LOG_INTERVAL_MS = 2000;

function loadCoreDescriptor(): CoreDescriptor {
  try {
    return buildCoreDescriptor(bridge.coreInfo());
  } catch (_error) {
    return unavailableCoreDescriptor('bridge_error');
  }
}

function formatCoreSummary(descriptor: CoreDescriptor): string {
  if (!descriptor.linked) {
    return '内核：未链接';
  }
  return `内核：${descriptor.coreId} (${descriptor.familyId}, ABI ${descriptor.bridgeAbiVersion})`;
}

function describe(snapshot: ServiceSnapshot | undefined): string {
  if (snapshot === undefined) {
    return 'no snapshot';
  }
  const reason = snapshot.reason.length > 0 ? ` reason=${snapshot.reason}` : '';
  return `${snapshot.phase} ${snapshot.session.state} error=${snapshot.session.error}${reason}`;
}

function readFile(uri: string): string {
  const file = fileIo.openSync(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const size = fileIo.statSync(file.fd).size;
    if (size > MAX_CONFIG_BYTES) {
      throw new Error('profile file is larger than 1 MiB');
    }
    const buffer = new ArrayBuffer(size);
    let offset = 0;
    while (offset < size) {
      const read = fileIo.readSync(file.fd, buffer, { offset: offset, length: size - offset });
      if (read <= 0) {
        break;
      }
      offset += read;
    }
    return util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(new Uint8Array(buffer, 0, offset));
  } finally {
    fileIo.closeSync(file);
  }
}

function profileName(uri: string): string {
  const name = decodeURIComponent(uri.substring(uri.lastIndexOf('/') + 1)).replace(/\.json$/i, '');
  const clean = name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return (clean.length > 0 ? clean : 'Imported profile').slice(0, 64);
}

/** Mobile-first 4-tab ProxyPane UI (连接 / 配置 / 节点 / 日志). All session state comes from
 * ControlSessionClient; node/group controls stay gated by CoreDescriptor capabilities.
 */
@Entry
@Component
struct Index {
  private readonly coreDescriptor: CoreDescriptor = loadCoreDescriptor();
  @State currentTab: number = 0;
  @State coreText: string = formatCoreSummary(this.coreDescriptor);
  @State profileText: string = '当前配置：正在加载';
  @State serviceText: string = '服务状态：未连接';
  @State trafficText: string = '流量统计：空闲';
  @State uptimeText: string = '00:00:00';
  @State trafficAvailable: boolean = false;
  @State rxTotalText: string = '—';
  @State txTotalText: string = '—';
  @State rxRateText: string = '—';
  @State txRateText: string = '—';
  @State messageText: string = '';
  @State userErrorText: string = '';
  @State homeErrorKind: string = '';
  @State serviceEndedAbnormal: boolean = false;
  @State logsText: string = '暂无日志';
  @State autoPullLogs: boolean = false;
  @State showAdvancedProbe: boolean = false;
  @State probeUrl: string = 'https://www.baidu.com';
  @State probeText: string = '';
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
  @State logBusy: boolean = false;
  @State probeBusy: boolean = false;
  @State nodeGroups: NodeGroup[] = [];
  @State offlineNodeGroups: NodeGroup[] = [];
  @State memberTypeMap: Record<string, string> = {};
  @State nodesBusy: boolean = false;
  @State nodesProbeBusy: boolean = false;
  @State nodesStatusText: string = '';
  @State nodeProbeUrl: string = 'https://www.gstatic.com/generate_204';
  @State nodeDelayMap: Record<string, string> = {};
  @State nodeLatencyMap: Record<string, StructuredLatency> = {};
  @State probingGroupId: string = '';
  @State expandedGroupIds: string[] = [];
  @State showNodeSortSheet: boolean = false;
  @State routingMode: RoutingMode = 'rule';
  private activeSessionPolicy: SessionPolicy | undefined = undefined;
  @State dnsStrategy: DnsStrategy = 'profile';
  @State globalOutbound: string = '';
  @State profileRouting: ProfileRoutingCapabilities | undefined = undefined;
  private readonly policySwitch: PolicySwitch = new PolicySwitch();
  @State switchingPolicy: boolean = false;
  @State notificationPermission: NotificationPermission = 'unknown';
  @State notificationBusy: boolean = false;
  @State themeMode: ThemeMode = 'system';
  @State nodeLayout: NodeLayoutMode = 'grid';
  @State nodeSortMode: NodeSortMode = 'default';
  @State showAddProfileSheet: boolean = false;
  @State showSwitchProfileSheet: boolean = false;
  @State showGlobalExitSheet: boolean = false;
  @State addSheetError: string = '';
  @State activeProfileSheetId: string = '';
  @State showProfileMoreSheet: boolean = false;
  @State showEditProfileSheet: boolean = false;
  @State showProfileInfoSheet: boolean = false;
  @State editDraftName: string = '';
  @State editDraftUrl: string = '';
  @State editSheetError: string = '';
  @State refreshingProfileId: string = '';
  @State profileStatusMessage: string = '';
  private context: common.UIAbilityContext | undefined = undefined;
  private store: ProfileStore | undefined = undefined;
  private manager: ProfileManager | undefined = undefined;
  private profile: ProfileMeta | undefined = undefined;
  private self: SelfInfo | undefined = undefined;
  private prefs: SessionPreferencesStore | undefined = undefined;
  private appliedNodeReplayOp: string = '';
  private notifications: VpnNotificationController | undefined = undefined;
  private authObserver: VpnAuthObserver | undefined = undefined;
  private lastAuthDeniedAttempt: number = 0;
  private lastFailedStartAttempt: number = 0;
  private client: ControlSessionClient = new ControlSessionClient(
    (): LocalSocketTransport => new LocalSocketTransport(),
    {
      onStatus: (status: ConnectionStatus, detail?: string): void => this.onStatusChanged(status, detail),
      onSnapshot: (snapshot: ServiceSnapshot): void => this.onSnapshotUpdated(snapshot),
      onTraffic: (traffic: TrafficSnapshot): void => this.onTrafficUpdated(traffic),
      onServiceEnded: (abnormal: boolean, lastSnapshot: ServiceSnapshot | undefined): void =>
        this.onServiceEnded(abnormal, lastSnapshot)
    }
  );
  private lastSnapshot: ServiceSnapshot | undefined = undefined;
  private logCursor: number = 0;
  private logLines: string[] = [];
  private autoLogTimer: number = -1;
  private stopRequestedByUser: boolean = false;
  private connectAttemptGen: number = 0;
  private nodesOpGen: number = 0;

  aboutToAppear(): void {
    try {
      this.context = this.getUIContext().getHostContext() as common.UIAbilityContext;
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
        isVpnActive: (): boolean => this.isVpnSessionActive()
      });
      this.prefs = new SessionPreferencesStore(new HarmonyPreferencesStorage(this.context));
      this.notifications = new VpnNotificationController(
        new HarmonyNotificationPort(this.context, this.self.bundleName),
        (state: VpnNotificationState): void => {
          this.notificationPermission = state.permission;
        }
      );
      this.authObserver = new VpnAuthObserver((attempt: number, granted: boolean): void => {
        this.handleVpnAuthResult(attempt, granted);
      });
    } catch (error) {
      this.show('message', `Setup failed: ${(error as Error)?.message ?? 'unknown'}`);
      return;
    }
    this.loadInitialState();
    this.runAttach(() => this.attachExisting());
  }

  onPageShow(): void {
    this.notifications?.refreshPermission().catch(() => {});
    if (this.autoPullLogs && this.currentTab === 3) {
      this.startAutoLogTimer();
    }
  }

  onPageHide(): void {
    this.stopAutoLogTimer();
  }

  aboutToDisappear(): void {
    this.stopAutoLogTimer();
    this.authObserver?.dispose();
    this.notifications?.dispose();
    this.client.close().catch(() => {});
  }

  private handleVpnAuthResult(attempt: number, granted: boolean): void {
    if (!granted) {
      this.lastAuthDeniedAttempt = attempt;
      if (!this.stopRequestedByUser &&
        (attempt === this.connectAttemptGen || attempt === this.lastFailedStartAttempt)) {
        this.homeErrorKind = 'auth_denied';
        this.userErrorText = describeUserError('auth_denied');
        this.connectAttemptGen++;
        this.launchingService = false;
        this.syncNotification();
        this.show('service', 'Service: authorization denied');
      }
      return;
    }
    if (this.isConnectCancelled(attempt) && this.self !== undefined) {
      // User cancelled while system authorization dialog was open: stop waiting Extension instead of starting.
      this.client.stop(this.endpoint(), this.self.revision).catch(() => {});
    }
  }

  /** logText replaces text in hilog when the UI line holds data the log must not (addresses). */
  private show(kind: string, text: string, logText?: string): void {
    if (kind === 'profile') {
      this.profileText = text;
    } else if (kind === 'service') {
      this.serviceText = text;
    } else if (kind === 'traffic') {
      this.trafficText = text;
    } else if (kind === 'logs') {
      this.logsText = text;
    } else if (kind === 'probe') {
      this.probeText = text;
    } else {
      this.messageText = text;
    }
    hilog.info(0x0000, STATUS_TAG, '%{public}s: %{public}s', kind, logText ?? text);
  }

  private onStatusChanged(status: ConnectionStatus, detail?: string): void {
    this.connectionStatus = status;
    if (status === 'syncing' || status === 'disconnected' || status === 'service_ended') {
      this.policySwitch.interrupt();
    }
    if (status === 'connected') {
      if (this.autoPullLogs && this.currentTab === 3 && this.snapshotView?.session.state === 'Connected') {
        this.startAutoLogTimer();
      }
      if (this.snapshotView?.session.state === 'Connected' && isControlEnabled(this.coreDescriptor, 'groups')) {
        this.runNodes(() => this.loadNodeGroups());
      }
    } else {
      this.stopAutoLogTimer();
      this.trafficAvailable = false;
      this.rxTotalText = '—';
      this.txTotalText = '—';
      this.rxRateText = '—';
      this.txRateText = '—';
      if (status !== 'syncing') {
        this.clearNodeRuntimeState();
      }
    }
    if (status === 'syncing') {
      this.show('service', `Service: syncing (${detail ?? 'reconnecting'}); last ${describe(this.lastSnapshot)}`);
    }
    this.syncNotification();
  }

  private onSnapshotUpdated(snapshot: ServiceSnapshot): void {
    this.policySwitch.observe(snapshot);
    const prev = describe(this.lastSnapshot);
    this.lastSnapshot = snapshot;
    this.snapshotView = snapshot;
    if (snapshot.session.state === 'Connected' && snapshot.session.error === 'none') {
      this.userErrorText = '';
      this.homeErrorKind = '';
      this.serviceEndedAbnormal = false;
      if (this.runningProfileId.length === 0) {
        this.runningProfileId = this.selectedProfileId;
      }
    } else if (snapshot.reason === 'vpn_conflict') {
      this.homeErrorKind = 'vpn_conflict';
      this.userErrorText = describeUserError('vpn_conflict');
    } else if (snapshot.reason.length > 0) {
      this.userErrorText = describeUserError(snapshot.reason);
    } else if (snapshot.session.error !== 'none') {
      this.userErrorText = describeUserError(snapshot.session.error);
    }
    if (snapshot.session.state !== 'Connected') {
      this.stopAutoLogTimer();
      this.trafficAvailable = false;
      this.rxTotalText = '—';
      this.txTotalText = '—';
      this.rxRateText = '—';
      this.txRateText = '—';
      this.clearNodeRuntimeState();
    } else {
      if (this.autoPullLogs && this.currentTab === 3) {
        this.startAutoLogTimer();
      }
      if (this.connectionStatus === 'connected' && this.nodeGroups.length === 0 &&
        !this.nodesBusy && isControlEnabled(this.coreDescriptor, 'groups')) {
        this.runNodes(() => this.loadNodeGroups());
      }
      if (snapshot.session.operationId.length > 0 && snapshot.session.operationId !== this.appliedNodeReplayOp) {
        this.appliedNodeReplayOp = snapshot.session.operationId;
        this.replaySavedNodeSelections(snapshot.session.operationId).catch(() => {});
      }
    }
    const next = describe(snapshot);
    if (next !== prev) {
      this.show('service', `Service: ${next}`);
    }
    this.syncNotification();
  }

  private onTrafficUpdated(traffic: TrafficSnapshot): void {
    this.uptimeText = formatDuration(traffic.uptimeMs);
    this.trafficAvailable = traffic.available;
    if (!traffic.available) {
      this.rxTotalText = '—';
      this.txTotalText = '—';
      this.rxRateText = '—';
      this.txRateText = '—';
      this.trafficText = `Traffic: unavailable (uptime ${Math.floor(traffic.uptimeMs / 1000)}s)`;
      return;
    }
    this.rxTotalText = formatByteCount(traffic.rxBytes);
    this.txTotalText = formatByteCount(traffic.txBytes);
    this.rxRateText = formatByteRate(traffic.rxRateBps);
    this.txRateText = formatByteRate(traffic.txRateBps);
    this.trafficText = `Traffic: rx=${traffic.rxBytes}B (${traffic.rxRateBps} B/s) ` +
      `tx=${traffic.txBytes}B (${traffic.txRateBps} B/s) uptime=${Math.floor(traffic.uptimeMs / 1000)}s`;
  }

  private onServiceEnded(abnormal: boolean, lastSnapshot: ServiceSnapshot | undefined): void {
    this.stopAutoLogTimer();
    this.clearNodeRuntimeState();
    this.lastSnapshot = undefined;
    this.snapshotView = lastSnapshot !== undefined && lastSnapshot.session.error === 'cleanup_failed' ?
      lastSnapshot : undefined;
    this.connectionStatus = 'service_ended';
    this.activeSessionPolicy = undefined;
    this.runningProfileId = '';
    this.trafficAvailable = false;
    this.trafficText = 'Traffic: idle';
    this.uptimeText = '00:00:00';
    this.rxTotalText = '—';
    this.txTotalText = '—';
    this.rxRateText = '—';
    this.txRateText = '—';
    this.logCursor = 0;
    const endedUnexpectedly = abnormal && !this.stopRequestedByUser;
    this.serviceEndedAbnormal = endedUnexpectedly;
    if (endedUnexpectedly) {
      const reasonCode = lastSnapshot !== undefined && lastSnapshot.reason.length > 0 ?
        lastSnapshot.reason : (lastSnapshot?.session.error ?? 'ended');
      this.logLines.push(`[service] 后台连接已中断 (${reasonCode})`);
      if (this.logLines.length > MAX_DISPLAY_LOGS) {
        this.logLines = this.logLines.slice(this.logLines.length - MAX_DISPLAY_LOGS);
      }
      this.logsText = this.logLines.join('\n');
    }
    if (lastSnapshot !== undefined && lastSnapshot.reason === 'vpn_conflict') {
      this.homeErrorKind = 'vpn_conflict';
      this.userErrorText = describeUserError('vpn_conflict');
    } else if (lastSnapshot !== undefined && lastSnapshot.reason.length > 0) {
      this.userErrorText = describeUserError(lastSnapshot.reason);
    } else if (lastSnapshot !== undefined && lastSnapshot.session.error !== 'none') {
      this.userErrorText = describeUserError(lastSnapshot.session.error);
    }
    if (abnormal) {
      this.show('service', `Service: ended unexpectedly (last ${describe(lastSnapshot)})`);
    } else {
      this.show('service', `Service: ended (last ${describe(lastSnapshot)})`);
    }
    this.syncNotification();
  }

  private async attachExisting(): Promise<void> {
    const self = this.self;
    if (self === undefined) {
      return;
    }
    const existing = await this.client.attach(this.endpoint(), self.revision);
    if (existing !== undefined && existing.phase !== 'ending') {
      await this.client.subscribe({ state: true, traffic: true });
    }
  }

  private hasExistingVpnSession(): boolean {
    if (this.connectBusy || this.stopBusy || this.launchingService) {
      return true;
    }
    const status = this.client.connectionStatus;
    if (status === 'service_ended') {
      return false;
    }
    if (this.client.connected || status === 'connecting' || status === 'syncing') {
      return true;
    }
    const snap = this.lastSnapshot;
    return snap !== undefined && snap.phase !== 'ending' && snap.session.state !== 'Idle';
  }

  private isVpnSessionActive(): boolean {
    return this.switchingPolicy || this.hasExistingVpnSession();
  }

  private async loadInitialState(): Promise<void> {
    if (this.prefs !== undefined) {
      const loaded = await this.prefs.load();
      this.themeMode = loaded.themeMode;
      this.nodeProbeUrl = loaded.nodeProbeUrl;
      this.nodeLayout = loaded.nodeLayout;
      this.nodeSortMode = loaded.nodeSortMode;
      if (!this.switchingPolicy && !this.launchingService && !this.client.connected &&
        this.lastSnapshot === undefined) {
        this.routingMode = loaded.policy.routingMode;
        this.dnsStrategy = loaded.policy.dnsStrategy;
        this.globalOutbound = loaded.policy.globalOutbound;
      }
    }
    await this.refreshProfile();
  }

  private async replaySavedNodeSelections(opId: string): Promise<void> {
    if (this.prefs === undefined || this.selectedProfileId.length === 0 ||
      !isControlEnabled(this.coreDescriptor, 'nodeSelection') || !isControlEnabled(this.coreDescriptor, 'groups')) {
      return;
    }
    const saved = this.prefs.nodeSelectionsFor(this.selectedProfileId);
    const savedGroupIds = Object.keys(saved);
    if (savedGroupIds.length === 0) {
      return;
    }
    const internalGlobalTag = this.profileRouting?.globalSelectorInternal ?
      (this.profileRouting?.globalSelectorTag ?? '') : '';
    let offset = 0;
    let replayed = false;
    for (let pageIdx = 0; pageIdx < 4; pageIdx++) {
      if (!this.isSessionConnected() || this.snapshotView?.session.operationId !== opId) {
        return;
      }
      const page = await this.client.listGroups(offset, 16);
      for (let i = 0; i < page.groups.length; i++) {
        const group = page.groups[i];
        if (internalGlobalTag.length > 0 && group.id === internalGlobalTag) {
          continue;
        }
        const targetNode = saved[group.id];
        if (group.type !== 'selector' || targetNode === undefined || group.selected === targetNode) {
          continue;
        }
        const exists = group.members.some((m: GroupMember): boolean => m.id === targetNode);
        if (!exists || !this.isSessionConnected() || this.snapshotView?.session.operationId !== opId) {
          continue;
        }
        try {
          await this.client.selectNode(group.id, targetNode);
          replayed = true;
        } catch (_error) {
          // Best-effort replay; ignore transient mismatch.
        }
      }
      if (!page.hasMore || page.nextOffset <= offset) {
        break;
      }
      offset = page.nextOffset;
    }
    if (replayed && this.isSessionConnected()) {
      this.runNodes(() => this.loadNodeGroups());
    }
  }

  private async refreshProfile(): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    try {
      const selected = await manager.selectedId();
      const list = await manager.list();
      this.selectedProfileId = selected;
      this.profiles = list;
      this.profile = list.find((meta: ProfileMeta) => meta.id === selected);
      const meta = this.profile;
      this.hasSelectedProfile = meta !== undefined && meta.current !== null;
      if (meta !== undefined && meta.current !== null && this.store !== undefined) {
        try {
          const body = await this.store.readBody(formatProfileRef(meta.id, meta.current.rev));
          const caps = analyzeProfileRouting(body);
          this.profileRouting = caps;
          if (this.globalOutbound.length === 0 || caps.globalCandidates.indexOf(this.globalOutbound) < 0) {
            this.globalOutbound = caps.defaultGlobalOutbound;
          }
          if (this.routingMode === 'global' && (!caps.globalSupported || this.globalOutbound.length === 0)) {
            this.routingMode = 'rule';
          }
          const parsedGroups = analyzeProfileGroups(body);
          const savedSel: Record<string, string> =
            this.prefs !== undefined ? this.prefs.nodeSelectionsFor(meta.id) : {};
          const nextTypeMap: Record<string, string> = {};
          const visibleOffline: NodeGroup[] = [];
          for (let i = 0; i < parsedGroups.length; i++) {
            const g = parsedGroups[i];
            for (let j = 0; j < g.members.length; j++) {
              const m = g.members[j];
              if (nextTypeMap[m.id] === undefined && m.type.length > 0) {
                nextTypeMap[m.id] = m.type;
              }
            }
            if (caps.globalSelectorInternal && caps.globalSelectorTag.length > 0 && g.id === caps.globalSelectorTag) {
              continue;
            }
            let selectedMember = g.selected;
            const savedNode = savedSel[g.id];
            if (g.type === 'selector' && savedNode !== undefined &&
              g.members.some((m: GroupMember): boolean => m.id === savedNode)) {
              selectedMember = savedNode;
            }
            const updatedGroup: NodeGroup = {
              id: g.id,
              type: g.type,
              selectable: g.selectable,
              selected: selectedMember,
              members: g.members
            };
            visibleOffline.push(updatedGroup);
          }
          this.memberTypeMap = nextTypeMap;
          this.offlineNodeGroups = visibleOffline;
          if (!this.isSessionConnected()) {
            this.syncDefaultExpandedGroups(visibleOffline);
          }
        } catch (_readError) {
          this.profileRouting = undefined;
          this.offlineNodeGroups = [];
          this.memberTypeMap = {};
        }
      } else {
        this.profileRouting = undefined;
        this.offlineNodeGroups = [];
        this.memberTypeMap = {};
        this.globalOutbound = '';
        if (this.routingMode === 'global') {
          this.routingMode = 'rule';
        }
      }
      this.show('profile', meta === undefined || meta.current === null ? '当前配置：未导入' :
        `当前配置：${meta.name} (r${meta.current.rev}, ${meta.current.bytes} B, ${meta.status})`);
    } catch (error) {
      const code = error instanceof StoreError ? (error as StoreError).code : 'store_error';
      const msg = (error as Error)?.message ?? 'unknown';
      this.userErrorText = describeUserError(code);
      this.show('profile', `Profile: unreadable (${msg})`);
    }
  }

  private formatImportNotes(notes: string[]): string {
    if (notes.length === 0) {
      return '';
    }
    if (notes.length <= 4) {
      return `; notes: ${notes.join(', ')}`;
    }
    return `; notes (${notes.length}): ${notes.slice(0, 4).join(', ')}...`;
  }

  private formatActionError(prefix: string, error: Object): string {
    if (error instanceof ProfileActionError) {
      const actionErr = error as ProfileActionError;
      const useDetail = actionErr.detailCode.length > 0 && (
        actionErr.code === 'store_error' ||
        (actionErr.code === 'invalid_profile' &&
          (actionErr.detailCode === 'invalid_config' || actionErr.detailCode.startsWith('core_check:')))
      );
      const errCode = useDetail ? actionErr.detailCode : actionErr.code;
      this.userErrorText = describeUserError(errCode);
      return `${prefix}: ${actionErr.message}`;
    }
    this.userErrorText = describeUserError('store_error');
    return `${prefix}: ${(error as Error)?.message ?? 'store error'}`;
  }

  private async importProfile(): Promise<void> {
    const manager = this.manager;
    const context = this.context;
    if (manager === undefined || context === undefined) {
      return;
    }
    const options = new picker.DocumentSelectOptions();
    options.maxSelectNumber = 1;
    options.fileSuffixFilters = ['.json'];
    const uris = await new picker.DocumentViewPicker(context).select(options);
    if (uris.length === 0) {
      this.show('message', 'Import cancelled');
      return;
    }
    try {
      const outcome = await manager.importFile(profileName(uris[0]), readFile(uris[0]), true);
      this.userErrorText = '';
      const notes = this.formatImportNotes(outcome.notes);
      this.show('message', `Imported${notes}`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Import refused', error as Object));
    }
  }

  private async addSubscription(): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    const name = this.subName;
    const url = this.subUrl;
    // Clear the URL input immediately so credentials/tokens do not linger in UI state.
    this.subUrl = '';
    try {
      const outcome = await manager.addSubscription(name, url, true);
      this.subName = '';
      this.userErrorText = '';
      const notes = this.formatImportNotes(outcome.notes);
      this.show('message', `Subscription added (${outcome.meta.host})${notes}`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Subscription failed', error as Object));
    }
  }

  private async selectProfile(id: string): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    try {
      const meta = await manager.select(id);
      this.userErrorText = '';
      this.show('message', `Selected ${meta.name}`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Select failed', error as Object));
    }
  }

  private async refreshSubscription(id: string): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    try {
      const outcome = await manager.refreshSubscription(id);
      this.userErrorText = '';
      const notes = this.formatImportNotes(outcome.notes);
      this.show('message', `Updated ${outcome.meta.name} (r${outcome.meta.current?.rev ?? 0})${notes}`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Refresh failed', error as Object));
      if (error instanceof ProfileActionError && (error as ProfileActionError).code === 'url_unreadable') {
        await this.refreshProfile();
      }
    }
  }

  private async updateSubscriptionUrl(id: string): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    const url = this.subUrl;
    this.subUrl = '';
    try {
      const meta = await manager.updateSubscriptionUrl(id, url);
      this.userErrorText = '';
      this.show('message', `Updated URL (${meta.host})`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('URL update failed', error as Object));
    }
  }

  private async rollbackProfile(id: string): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    try {
      const outcome = await manager.rollback(id);
      this.userErrorText = '';
      this.show('message', `Rolled back ${outcome.meta.name} to r${outcome.meta.current?.rev ?? 0}`);
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Rollback failed', error as Object));
    }
  }

  private async deleteProfile(id: string): Promise<void> {
    const manager = this.manager;
    if (manager === undefined) {
      return;
    }
    try {
      await manager.deleteProfile(id);
      this.prefs?.removeProfile(id).catch(() => {});
      this.userErrorText = '';
      this.show('message', 'Profile deleted');
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Delete failed', error as Object));
    }
  }

  private endpoint(): string {
    return `${this.context?.filesDir ?? ''}/${CONTROL_SOCKET}`;
  }

  private isConnectCancelled(attempt: number): boolean {
    return this.stopRequestedByUser || attempt !== this.connectAttemptGen;
  }

  private async connectVpn(policy: SessionPolicy = this.currentPolicy()): Promise<boolean> {
    const meta = this.profile;
    const self = this.self;
    if (meta === undefined || meta.current === null || self === undefined) {
      this.show('message', 'Import a profile first');
      return false;
    }
    const attempt = ++this.connectAttemptGen;
    this.stopRequestedByUser = false;
    this.userErrorText = '';
    this.homeErrorKind = '';
    this.serviceEndedAbnormal = false;
    if (this.connectionStatus === 'service_ended') {
      this.snapshotView = undefined;
    }
    this.launchingService = true;
    this.syncNotification();
    try {
      if (!this.client.connected) {
        let existing: ServiceSnapshot | undefined;
        try {
          existing = await this.client.attach(this.endpoint(), self.revision);
        } catch (_error) {
          this.show('service', 'Service: previous session status unknown; use Disconnect to stop');
          return false;
        }
        if (this.isConnectCancelled(attempt)) {
          this.show('message', 'Connection cancelled');
          return false;
        }
        if (existing !== undefined) {
          if (existing.phase === 'session') {
            await this.client.subscribe({ state: true, traffic: true });
            this.show('message', 'Attached to running session');
            return false;
          }
          if (existing.phase === 'ending') {
            this.show('message', 'Previous session is still ending; wait and retry');
            return false;
          }
          // existing.phase === 'waiting': subscribe before start so fast failures deliver ending state.
          this.resetLogs();
          await this.client.subscribe({ state: true, traffic: true });
          if (this.isConnectCancelled(attempt)) {
            this.show('message', 'Connection cancelled');
            return false;
          }
          const op = util.generateRandomUUID(true).toLowerCase();
          return await this.startPolicy(op, formatProfileRef(meta.id, meta.current.rev), policy);
        }
      } else if (this.lastSnapshot !== undefined) {
        if (this.lastSnapshot.phase === 'session') {
          this.show('message', 'Session already active');
          return false;
        }
        if (this.lastSnapshot.phase === 'ending') {
          this.show('message', 'Previous session is still ending; wait and retry');
          return false;
        }
        this.resetLogs();
        await this.client.subscribe({ state: true, traffic: true });
        if (this.isConnectCancelled(attempt)) {
          this.show('message', 'Connection cancelled');
          return false;
        }
        const op = util.generateRandomUUID(true).toLowerCase();
        return await this.startPolicy(op, formatProfileRef(meta.id, meta.current.rev), policy);
      }
      this.resetLogs();
      const want: Want = { bundleName: self.bundleName, abilityName: VPN_ABILITY };
      this.show('service', 'Service: starting (authorization may be requested)');
      this.authObserver?.arm(attempt);
      // The first start shows the system authorization dialog; the Extension then waits for start.
      try {
        await vpnExtension.startVpnExtensionAbility(want);
      } catch (startErr) {
        const bizErr = startErr as BusinessError;
        if (bizErr?.code === 2203002) {
          this.homeErrorKind = 'vpn_conflict';
          this.userErrorText = describeUserError('vpn_conflict');
          return false;
        }
        this.lastFailedStartAttempt = attempt;
        if (this.lastAuthDeniedAttempt === attempt) {
          this.homeErrorKind = 'auth_denied';
          this.userErrorText = describeUserError('auth_denied');
          return false;
        }
        throw startErr as Error;
      }
      if (this.isConnectCancelled(attempt)) {
        this.client.stop(this.endpoint(), self.revision).catch(() => {});
        this.show('message', 'Connection cancelled');
        return false;
      }
      await this.client.connectWithRetry(this.endpoint(), self.revision, CONNECT_DEADLINE_MS);
      if (this.isConnectCancelled(attempt)) {
        this.client.stop(this.endpoint(), self.revision).catch(() => {});
        this.show('message', 'Connection cancelled');
        return false;
      }
      await this.client.subscribe({ state: true, traffic: true });
      if (this.isConnectCancelled(attempt)) {
        this.client.stop(this.endpoint(), self.revision).catch(() => {});
        this.show('message', 'Connection cancelled');
        return false;
      }
      const op = util.generateRandomUUID(true).toLowerCase();
      return await this.startPolicy(op, formatProfileRef(meta.id, meta.current.rev), policy);
    } finally {
      this.launchingService = false;
      this.syncNotification();
    }
  }

  private async startPolicy(op: string, ref: string, policy: SessionPolicy): Promise<boolean> {
    if (this.switchingPolicy) {
      const ok = await this.policySwitch.confirmStart(op,
        (): Promise<ServiceSnapshot> => this.client.start(op, ref, policy), CONNECT_DEADLINE_MS);
      if (ok) {
        this.activeSessionPolicy = policy;
      }
      return ok;
    }
    const snapshot = await this.client.start(op, ref, policy);
    const ok = snapshot.phase === 'session' && snapshot.session.operationId === op &&
      (snapshot.session.state === 'Starting' || snapshot.session.state === 'Connected');
    if (ok) {
      this.activeSessionPolicy = policy;
    }
    return ok;
  }

  private async disconnectVpn(): Promise<boolean> {
    const self = this.self;
    if (self === undefined) {
      return false;
    }
    this.stopRequestedByUser = true;
    this.connectAttemptGen++;
    this.stopAutoLogTimer();
    this.clearNodeRuntimeState();
    this.show('service', 'Service: stopping');
    try {
      let result: StopResult;
      try {
        result = await this.client.stop(this.endpoint(), self.revision);
      } catch (firstErr) {
        const msg = (firstErr as Error)?.message ?? '';
        if (!msg.includes('server closed')) {
          throw firstErr as Error;
        }
        await new Promise<void>((resolve: () => void): void => {
          setTimeout((): void => { resolve(); }, 150);
        });
        result = await this.client.stop(this.endpoint(), self.revision);
      }
      if (result.ended) {
        this.lastSnapshot = undefined;
        this.snapshotView = result.snapshot !== undefined && result.snapshot.session.error === 'cleanup_failed' ?
          result.snapshot : undefined;
        this.connectionStatus = 'service_ended';
        this.activeSessionPolicy = undefined;
        this.runningProfileId = '';
        this.trafficAvailable = false;
        this.uptimeText = '00:00:00';
        this.rxTotalText = '—';
        this.txTotalText = '—';
        this.rxRateText = '—';
        this.txRateText = '—';
        this.show('service', `Service: ended (last ${describe(result.snapshot)})`);
        this.syncNotification();
        return result.snapshot?.session.error !== 'cleanup_failed';
      } else {
        this.show('service', `Service: ${describe(result.snapshot)}`);
      }
    } catch (error) {
      this.show('service', `Service: stop state unknown (${(error as Error)?.message ?? 'error'})`);
    }
    this.syncNotification();
    return false;
  }

  private resetLogs(): void {
    this.logCursor = 0;
    this.logLines = [];
    this.logsText = '暂无日志';
    this.appliedNodeReplayOp = '';
  }

  private async pullLogs(): Promise<void> {
    if (!this.client.connected) {
      this.show('message', '尚未连接到 VPN 服务');
      return;
    }
    const page = await this.client.pullLogs(this.logCursor, LOG_PULL_LIMIT);
    this.logCursor = page.nextSeq;
    if (page.dropped > 0) {
      this.logLines.push(`[dropped ${page.dropped} earlier entries]`);
    }
    page.entries.forEach((entry: LogEntry): void => {
      this.logLines.push(`#${entry.seq} [${entry.level}] ${entry.text}`);
    });
    if (this.logLines.length > MAX_DISPLAY_LOGS) {
      this.logLines = this.logLines.slice(this.logLines.length - MAX_DISPLAY_LOGS);
    }
    this.logsText = this.logLines.length === 0 ? '暂无日志' : this.logLines.join('\n');
  }

  private async copyDiagnosticReport(): Promise<void> {
    const report = buildDiagnosticReport({
      appVersion: this.self?.versionName ?? '1.0.0',
      core: this.coreDescriptor,
      status: this.effectiveStatus(),
      snapshot: this.snapshotView,
      routingMode: this.routingMode,
      dnsStrategy: this.dnsStrategy,
      notificationPermission: this.notificationPermission,
      profileCount: this.profiles.length,
      hasSelectedProfile: this.hasSelectedProfile,
      logs: this.logLines
    });
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, report);
      await pasteboard.getSystemPasteboard().setData(data);
      this.show('message', '已复制脱敏诊断报告');
    } catch (_error) {
      this.show('message', '复制诊断报告失败');
    }
  }

  private startAutoLogTimer(): void {
    if (this.autoLogTimer >= 0 || !this.autoPullLogs || this.currentTab !== 3) {
      return;
    }
    if (!this.client.connected || this.snapshotView?.session.state !== 'Connected') {
      return;
    }
    this.autoLogTimer = setInterval((): void => {
      if (!this.logBusy && this.client.connected && this.snapshotView?.session.state === 'Connected') {
        this.runLog(() => this.pullLogs());
      }
    }, AUTO_LOG_INTERVAL_MS);
  }

  private stopAutoLogTimer(): void {
    if (this.autoLogTimer >= 0) {
      clearInterval(this.autoLogTimer);
      this.autoLogTimer = -1;
    }
  }

  private onTabChanged(index: number): void {
    this.currentTab = index;
    if (index === 3 && this.autoPullLogs) {
      this.startAutoLogTimer();
    } else {
      this.stopAutoLogTimer();
    }
    if (index !== 1 && this.probingGroupId.length > 0) {
      this.nodesOpGen++;
      this.probingGroupId = '';
    }
    if (index === 1 && this.isSessionConnected() && isControlEnabled(this.coreDescriptor, 'groups')) {
      this.runNodes(() => this.loadNodeGroups());
    }
  }

  private isSessionConnected(): boolean {
    return this.connectionStatus === 'connected' && this.snapshotView?.phase === 'session' &&
      this.snapshotView?.session.state === 'Connected';
  }

  private clearNodeRuntimeState(): void {
    this.nodesOpGen++;
    this.nodeGroups = [];
    this.nodeDelayMap = {};
    this.nodeLatencyMap = {};
    this.probingGroupId = '';
    this.nodesStatusText = '';
  }

  private syncDefaultExpandedGroups(groups: NodeGroup[]): void {
    if (groups.length === 0) {
      this.expandedGroupIds = [];
      return;
    }
    const validIds = new Set<string>(groups.map((g: NodeGroup): string => g.id));
    const kept = this.expandedGroupIds.filter((id: string): boolean => validIds.has(id));
    if (kept.length > 0) {
      this.expandedGroupIds = kept;
    } else {
      this.expandedGroupIds = [groups[0].id];
    }
  }

  private toggleGroupExpanded(groupId: string): void {
    if (this.expandedGroupIds.indexOf(groupId) >= 0) {
      this.expandedGroupIds = this.expandedGroupIds.filter((id: string): boolean => id !== groupId);
    } else {
      this.expandedGroupIds = this.expandedGroupIds.concat([groupId]);
    }
  }

  private toggleAllGroupsExpanded(groups: NodeGroup[]): void {
    const anyExpanded = groups.some((g: NodeGroup): boolean => this.expandedGroupIds.indexOf(g.id) >= 0);
    if (anyExpanded) {
      this.expandedGroupIds = [];
    } else {
      this.expandedGroupIds = groups.map((g: NodeGroup): string => g.id);
    }
  }

  private copyDelayMap(src: Record<string, string>): Record<string, string> {
    const next: Record<string, string> = {};
    Object.keys(src).forEach((key: string): void => {
      next[key] = src[key];
    });
    return next;
  }

  private copyLatencyMap(src: Record<string, StructuredLatency>): Record<string, StructuredLatency> {
    const next: Record<string, StructuredLatency> = {};
    Object.keys(src).forEach((key: string): void => {
      next[key] = src[key];
    });
    return next;
  }

  private async loadNodeGroups(): Promise<void> {
    if (!isControlEnabled(this.coreDescriptor, 'groups') || !this.isSessionConnected()) {
      this.clearNodeRuntimeState();
      return;
    }
    const gen = ++this.nodesOpGen;
    const collected: NodeGroup[] = [];
    const internalGlobalTag = this.profileRouting?.globalSelectorInternal ?
      (this.profileRouting?.globalSelectorTag ?? '') : '';
    let offset = 0;
    for (let pageIdx = 0; pageIdx < 16; pageIdx++) {
      const page = await this.client.listGroups(offset, 16);
      if (gen !== this.nodesOpGen || !this.isSessionConnected()) {
        return;
      }
      page.groups.forEach((group: NodeGroup): void => {
        if (internalGlobalTag.length === 0 || group.id !== internalGlobalTag) {
          collected.push(group);
        }
      });
      if (!page.hasMore || page.nextOffset <= offset) {
        break;
      }
      offset = page.nextOffset;
    }
    const nextMap = this.copyDelayMap(this.nodeDelayMap);
    const nextLatMap = this.copyLatencyMap(this.nodeLatencyMap);
    collected.forEach((group: NodeGroup): void => {
      group.members.forEach((member: GroupMember): void => {
        if (member.delayMs !== null) {
          nextMap[member.id] = formatProbeDelay(member.delayMs);
          nextLatMap[member.id] = { status: 'ok', delayMs: Math.floor(member.delayMs), errorCode: '' };
        }
      });
    });
    this.nodeDelayMap = nextMap;
    this.nodeLatencyMap = nextLatMap;
    this.nodeGroups = collected;
    this.syncDefaultExpandedGroups(collected);
    this.nodesStatusText = collected.length === 0 ?
      '当前配置未定义策略组（selector / urltest）' : '';
    hilog.info(0x0000, STATUS_TAG, 'nodes: loaded %{public}d group(s)', collected.length);
  }

  private async selectGroupNode(groupId: string, nodeId: string): Promise<void> {
    if (!isControlEnabled(this.coreDescriptor, 'nodeSelection')) {
      return;
    }
    if (!this.isSessionConnected()) {
      let changed = false;
      const updated: NodeGroup[] = this.offlineNodeGroups.map((g: NodeGroup): NodeGroup => {
        if (g.id !== groupId || !g.selectable) {
          return g;
        }
        const exists = g.members.some((m: GroupMember): boolean => m.id === nodeId);
        if (!exists) {
          return g;
        }
        changed = true;
        const copy: NodeGroup = {
          id: g.id,
          type: g.type,
          selectable: g.selectable,
          selected: nodeId,
          members: g.members
        };
        return copy;
      });
      if (!changed) {
        return;
      }
      this.offlineNodeGroups = updated;
      if (this.selectedProfileId.length > 0) {
        await this.prefs?.setNodeSelection(this.selectedProfileId, groupId, nodeId).catch(() => {});
      }
      if (!this.profileRouting?.globalSelectorInternal && groupId === (this.profileRouting?.globalSelectorTag ?? '')) {
        this.globalOutbound = nodeId;
      }
      this.nodesStatusText = '已预选节点，连接后生效';
      return;
    }
    await this.client.selectNode(groupId, nodeId);
    if (this.selectedProfileId.length > 0) {
      this.prefs?.setNodeSelection(this.selectedProfileId, groupId, nodeId).catch(() => {});
    }
    if (!this.profileRouting?.globalSelectorInternal && groupId === (this.profileRouting?.globalSelectorTag ?? '')) {
      this.globalOutbound = nodeId;
      if (this.activeSessionPolicy !== undefined && this.activeSessionPolicy.routingMode === 'global') {
        this.activeSessionPolicy = {
          routingMode: this.activeSessionPolicy.routingMode,
          dnsStrategy: this.activeSessionPolicy.dnsStrategy,
          globalOutbound: nodeId
        };
      }
    }
    await this.loadNodeGroups();
    this.nodesStatusText = '已切换节点';
  }

  private async probeGroupNodes(group: NodeGroup): Promise<void> {
    if (!isControlEnabled(this.coreDescriptor, 'probe') || !this.isSessionConnected()) {
      return;
    }
    const url = this.nodeProbeUrl.trim();
    if (!validProbeUrl(url)) {
      this.nodesStatusText = '测速 URL 必须为有效的 https:// 地址（不含凭据）';
      return;
    }
    const nodeIds: string[] = [];
    const preLatMap = this.copyLatencyMap(this.nodeLatencyMap);
    for (let i = 0; i < group.members.length; i++) {
      const m = group.members[i];
      if (m.type === 'block' || m.type === 'dns') {
        preLatMap[m.id] = { status: 'unsupported', delayMs: null, errorCode: 'unsupported_outbound' };
      } else {
        nodeIds.push(m.id);
      }
    }
    this.nodeLatencyMap = preLatMap;
    if (nodeIds.length === 0) {
      this.nodesStatusText = '该策略组暂无可测节点';
      return;
    }
    const gen = ++this.nodesOpGen;
    this.probingGroupId = group.id;
    this.nodesStatusText = `正在测速（0/${nodeIds.length}）…`;
    try {
      const summary = await runBatchedProbe({
        nodeIds: nodeIds,
        url: url,
        timeoutMs: 5000,
        probeBatch: (ids: string[], targetUrl: string, timeoutMs: number) =>
          this.client.probeNodes({ nodeIds: ids, url: targetUrl, timeoutMs: timeoutMs }),
        isCancelled: (): boolean => gen !== this.nodesOpGen || !this.isSessionConnected(),
        onBatch: (batchResults: ProbeNodeResult[]): void => {
          if (gen !== this.nodesOpGen || !this.isSessionConnected()) {
            return;
          }
          const nextDelay = this.copyDelayMap(this.nodeDelayMap);
          const nextLat = this.copyLatencyMap(this.nodeLatencyMap);
          for (let i = 0; i < batchResults.length; i++) {
            const res = batchResults[i];
            nextDelay[res.id] = formatProbeDelay(res.delayMs, res.errorCode);
            nextLat[res.id] = toStructuredLatency(res);
          }
          this.nodeDelayMap = nextDelay;
          this.nodeLatencyMap = nextLat;
        }
      });
      if (summary.busy) {
        this.nodesStatusText = describeUserError('probe_busy');
        return;
      }
      if (summary.cancelled || gen !== this.nodesOpGen || !this.isSessionConnected()) {
        return;
      }
      let okCount = 0;
      for (let i = 0; i < summary.results.length; i++) {
        if (summary.results[i].ok) {
          okCount++;
        }
      }
      await this.loadNodeGroups();
      this.nodesStatusText = `测速完成：${okCount}/${summary.results.length} 可达`;
      hilog.info(0x0000, STATUS_TAG, 'nodes: probe %{public}d/%{public}d ok', okCount, summary.results.length);
    } finally {
      if (this.probingGroupId === group.id) {
        this.probingGroupId = '';
      }
    }
  }

  private async probe(): Promise<void> {
    const url = this.probeUrl.trim();
    if (!/^https?:\/\/[^\s]{1,200}$/.test(url)) {
      this.show('probe', 'Probe: enter an http(s) URL');
      return;
    }
    const request = http.createHttp();
    const started = Date.now();
    try {
      const response = await request.request(url, {
        method: http.RequestMethod.GET, connectTimeout: 8000, readTimeout: 8000,
        expectDataType: http.HttpDataType.STRING
      });
      const body = typeof response.result === 'string' ? response.result : '';
      const ip = body.split('\n').find((line: string) => line.startsWith('ip=')) ?? 'ip=?';
      const elapsed = Date.now() - started;
      this.show('probe', `Probe: ${response.responseCode} ${ip} ${body.length} bytes ${elapsed} ms`,
        `Probe: ${response.responseCode} ${ip === 'ip=?' ? 'no ip' : 'ip present'} ${body.length} bytes ${elapsed} ms`);
    } catch (error) {
      const elapsed = Date.now() - started;
      this.show('probe', `Probe: failed ${(error as Error)?.message ?? 'unknown'} ${elapsed} ms`,
        `Probe: failed ${elapsed} ms`);
    } finally {
      request.destroy();
    }
  }

  private runAttach(action: () => Promise<void>): void {
    if (this.connectBusy || this.stopBusy) {
      return;
    }
    this.connectBusy = true;
    action().catch((error: Error) => {
      this.show('message', `Attach failed: ${error?.message ?? 'unknown'}`);
    }).finally(() => {
      this.connectBusy = false;
      this.notifications?.reconcileStartup(this.currentNotificationSpec()).catch(() => {});
    });
  }

  private runConnect(action: () => Promise<boolean>): void {
    if (this.connectBusy || this.stopBusy || this.switchingPolicy) {
      return;
    }
    this.connectBusy = true;
    action().catch((error: Error) => {
      if (this.stopRequestedByUser) {
        this.show('message', 'Connection cancelled');
        return;
      }
      this.userErrorText = describeUserError(error?.message ?? 'start_failed');
      this.show('message', `Failed: ${error?.message ?? 'unknown'}`);
    }).finally(() => {
      this.connectBusy = false;
    });
  }

  private runStop(action: () => Promise<boolean>): void {
    if (this.stopBusy || this.switchingPolicy) {
      return;
    }
    this.stopBusy = true;
    action().catch((error: Error) => {
      this.show('message', `Failed: ${error?.message ?? 'unknown'}`);
    }).finally(() => {
      this.stopBusy = false;
    });
  }

  private runProfile(action: () => Promise<void>): void {
    if (this.profileBusy) {
      return;
    }
    this.profileBusy = true;
    action().catch((error: Error) => {
      this.show('message', `Failed: ${error?.message ?? 'unknown'}`);
    }).finally(() => {
      this.profileBusy = false;
    });
  }

  private runLog(action: () => Promise<void>): void {
    if (this.logBusy) {
      return;
    }
    this.logBusy = true;
    action().catch((error: Error) => {
      this.show('message', `Failed: ${error?.message ?? 'unknown'}`);
    }).finally(() => {
      this.logBusy = false;
    });
  }

  private runProbe(action: () => Promise<void>): void {
    if (this.probeBusy) {
      return;
    }
    this.probeBusy = true;
    action().catch((error: Error) => {
      this.show('probe', `Probe: failed ${(error as Error)?.message ?? 'unknown'}`);
    }).finally(() => {
      this.probeBusy = false;
    });
  }

  private runNodes(action: () => Promise<void>): void {
    if (this.nodesBusy || this.nodesProbeBusy) {
      return;
    }
    this.nodesBusy = true;
    action().catch((error: Error) => {
      const code = (error as Error)?.message ?? 'core_error';
      this.nodesStatusText = describeUserError(code);
    }).finally(() => {
      this.nodesBusy = false;
    });
  }

  private runNodeProbe(action: () => Promise<void>): void {
    if (this.nodesProbeBusy || this.nodesBusy) {
      return;
    }
    this.nodesProbeBusy = true;
    action().catch((error: Error) => {
      const code = (error as Error)?.message ?? 'core_error';
      this.nodesStatusText = describeUserError(code);
    }).finally(() => {
      this.nodesProbeBusy = false;
    });
  }

  private currentPolicy(): SessionPolicy {
    return {
      routingMode: this.routingMode,
      dnsStrategy: this.dnsStrategy,
      globalOutbound: this.routingMode === 'global' ? this.globalOutbound : ''
    };
  }

  private async validatePolicyChange(next: SessionPolicy): Promise<boolean> {
    const meta = this.profile;
    if (meta !== undefined && meta.current !== null && this.store !== undefined) {
      try {
        const body = await this.store.readBody(formatProfileRef(meta.id, meta.current.rev));
        const checked = checkProfile(body, next);
        if (!checked.ok) {
          this.userErrorText = describeUserError(checked.code);
          this.show('message', `Policy refused: ${checked.code}`);
          return false;
        }
      } catch (_error) {
        this.userErrorText = describeUserError('store_error');
        return false;
      }
    }
    return true;
  }

  private async applyPolicyChange(nextPolicy: SessionPolicy): Promise<void> {
    if (this.connectBusy || this.stopBusy || this.switchingPolicy) {
      return;
    }
    let resolvedPolicy = nextPolicy;
    if (resolvedPolicy.routingMode === 'global' && resolvedPolicy.globalOutbound.length === 0) {
      const fallbackGlobal = this.profileRouting?.defaultGlobalOutbound ?? '';
      if (fallbackGlobal.length > 0) {
        resolvedPolicy = {
          routingMode: resolvedPolicy.routingMode,
          dnsStrategy: resolvedPolicy.dnsStrategy,
          globalOutbound: fallbackGlobal
        };
      } else if ((this.profileRouting?.globalCandidates.length ?? 0) > 0) {
        this.showGlobalExitSheet = true;
        return;
      }
    }
    const active = this.activeSessionPolicy;
    const effectiveActiveGlobal: string = active !== undefined && active.globalOutbound.length > 0 ?
      active.globalOutbound : (this.profileRouting?.defaultGlobalOutbound ?? '');
    const globalTag = this.profileRouting?.globalSelectorTag ?? '';
    const routingModeChanged = resolvedPolicy.routingMode !== this.routingMode;
    const globalTargetChanged = resolvedPolicy.routingMode === 'global' &&
      resolvedPolicy.globalOutbound.length > 0 &&
      resolvedPolicy.globalOutbound !== effectiveActiveGlobal;
    const canHotSwitch = this.isSessionConnected() && this.client.connected &&
      resolvedPolicy.dnsStrategy === this.dnsStrategy &&
      (routingModeChanged || globalTargetChanged) &&
      (!globalTargetChanged || globalTag.length > 0);
    if (canHotSwitch) {
      if (!await this.validatePolicyChange(resolvedPolicy)) {
        return;
      }
      this.switchingPolicy = true;
      let fallbackToRestart = false;
      try {
        if (globalTargetChanged) {
          await this.client.selectNode(globalTag, resolvedPolicy.globalOutbound);
        }
        if (routingModeChanged) {
          await this.client.setMode(resolvedPolicy.routingMode);
        }
        this.routingMode = resolvedPolicy.routingMode;
        this.globalOutbound = resolvedPolicy.globalOutbound;
        this.activeSessionPolicy = resolvedPolicy;
        this.prefs?.updatePolicy(resolvedPolicy).catch(() => {});
        if (globalTargetChanged && !this.profileRouting?.globalSelectorInternal && this.selectedProfileId.length > 0) {
          this.prefs?.setNodeSelection(this.selectedProfileId, globalTag, resolvedPolicy.globalOutbound).catch(() => {});
          if (isControlEnabled(this.coreDescriptor, 'groups')) {
            this.runNodes(() => this.loadNodeGroups());
          }
        }
        this.syncNotification();
        this.userErrorText = '';
        this.show('message', routingModeChanged ?
          `已热切换路由模式：${formatRoutingModeLabel(resolvedPolicy.routingMode)}（未重启 VPN）` :
          `已热切换全局节点：${resolvedPolicy.globalOutbound}（未重启 VPN）`);
        return;
      } catch (error) {
        const code = (error as Error)?.message ?? 'mode_set_failed';
        if (code === 'mode_unavailable' || code === 'mode_not_found' || code === 'group_not_found') {
          hilog.info(0x0000, STATUS_TAG, 'policy: hot-switch fallback (%{public}s)', code);
          fallbackToRestart = true;
        } else {
          this.userErrorText = describeUserError(code);
          this.show('message', this.userErrorText);
          return;
        }
      } finally {
        this.switchingPolicy = false;
      }
      if (!fallbackToRestart) {
        return;
      }
    }
    const ports: PolicySwitchPorts = {
      setBusy: (busy: boolean): void => { this.switchingPolicy = busy; },
      validate: (): Promise<boolean> => this.validatePolicyChange(resolvedPolicy),
      state: (): PolicySwitchState => !this.hasExistingVpnSession() ? 'idle' :
        this.isSessionConnected() ? 'connected' : 'unstable',
      stop: (): Promise<boolean> => {
        this.userErrorText = '';
        this.show('message', `正在切换策略并重启 VPN (${resolvedPolicy.routingMode}, ${resolvedPolicy.dnsStrategy})`);
        return this.disconnectVpn();
      },
      // Allow HarmonyOS :vpn teardown to settle; the stop acknowledgement is checked separately.
      settle: (): Promise<void> => new Promise<void>((resolve: () => void): void => {
        setTimeout((): void => { resolve(); }, 400);
      }),
      start: (policy: SessionPolicy): Promise<boolean> => this.connectVpn(policy),
      select: (policy: SessionPolicy): void => {
        this.routingMode = policy.routingMode;
        this.dnsStrategy = policy.dnsStrategy;
        this.globalOutbound = policy.globalOutbound;
        this.prefs?.updatePolicy(policy).catch(() => {});
        this.syncNotification();
      }
    };
    try {
      const result = await this.policySwitch.apply(resolvedPolicy, ports);
      if (result === 'updated') {
        this.userErrorText = '';
        this.show('message', `策略已更新 (${resolvedPolicy.routingMode}, ${resolvedPolicy.dnsStrategy})`);
      } else if (result === 'unstable') {
        this.show('message', '请等待当前连接状态稳定后再切换策略');
      } else if (result === 'stop_unconfirmed') {
        this.userErrorText = describeUserError('stop_timeout');
      } else if (result === 'start_unconfirmed') {
        this.show('message', '新策略启动未确认，保留原选择；请先核对服务状态');
      }
    } catch (error) {
      this.userErrorText = describeUserError((error as Error)?.message ?? 'start_failed');
      this.show('message', this.userErrorText);
    }
  }

  private effectiveStatus(): ConnectionStatus {
    if (this.launchingService && (
      this.connectionStatus === 'disconnected' ||
      this.connectionStatus === 'service_ended' ||
      (this.connectionStatus === 'connected' &&
        (this.snapshotView === undefined || this.snapshotView.phase === 'waiting'))
    )) {
      return 'connecting';
    }
    return this.connectionStatus;
  }

  private currentNotificationSpec(): VpnNotificationSpec {
    return projectVpnNotification(this.effectiveStatus(), this.snapshotView, this.coreDescriptor.coreId, this.routingMode);
  }

  private syncNotification(): void {
    this.notifications?.sync(this.currentNotificationSpec()).catch(() => {});
  }

  private notificationPermissionLabel(): string {
    if (this.notificationPermission === 'enabled') {
      return '系统通知：已开启';
    }
    if (this.notificationPermission === 'denied') {
      return '系统通知：未授权';
    }
    if (this.notificationPermission === 'unavailable') {
      return '系统通知：不可用';
    }
    return '系统通知：待检查';
  }

  private handleNotificationAction(): void {
    const controller = this.notifications;
    if (controller === undefined || this.notificationBusy) {
      return;
    }
    this.notificationBusy = true;
    const action = this.notificationPermission === 'denied' ?
      controller.openSettings() : controller.requestEnable();
    action.catch(() => {
      this.show('message', 'Notification permission update failed');
    }).finally(() => {
      this.notificationBusy = false;
    });
  }

  private stateBadgeColor(): ResourceColor {
    const status = this.effectiveStatus();
    if (this.snapshotView?.session.error === 'cleanup_failed' || this.snapshotView?.session.state === 'Failed') {
      return $r('app.color.status_error');
    }
    if (status === 'syncing') {
      return $r('app.color.status_warn');
    }
    if (status === 'connecting') {
      return $r('app.color.accent_primary');
    }
    if (status === 'disconnected' && this.snapshotView !== undefined && this.snapshotView.phase !== 'ending' &&
      this.snapshotView.session.state !== 'Idle') {
      return $r('app.color.status_warn');
    }
    if (status === 'connected') {
      if (this.snapshotView?.session.state === 'Connected') {
        return $r('app.color.status_ok');
      }
      if (this.snapshotView?.session.state === 'Starting') {
        return $r('app.color.accent_primary');
      }
    }
    return $r('app.color.text_muted');
  }

  private capabilityColor(support: string): ResourceColor {
    if (support === 'supported') {
      return $r('app.color.status_ok');
    }
    if (support === 'unverified') {
      return $r('app.color.status_warn');
    }
    return $r('app.color.text_subtle');
  }

  private canStartUi(): boolean {
    return !this.connectBusy && !this.stopBusy && !this.switchingPolicy &&
      canStartConnection(this.effectiveStatus(), this.snapshotView, this.hasSelectedProfile, this.coreDescriptor.linked);
  }

  private canCancelUi(): boolean {
    return !this.switchingPolicy && canCancelConnection(this.effectiveStatus(), this.snapshotView);
  }

  private canStopUi(): boolean {
    return !this.stopBusy && !this.switchingPolicy && canStopConnection(this.effectiveStatus(), this.snapshotView);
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

  private activeRuleNodeName(): string {
    const groups = this.isSessionConnected() && this.nodeGroups.length > 0 ?
      this.nodeGroups : this.offlineNodeGroups;
    if (groups.length === 0) {
      return '';
    }
    const primary = groups.find((g: NodeGroup): boolean => g.selectable) ?? groups[0];
    if (primary === undefined) {
      return '';
    }
    return primary.selected.length > 0 ? primary.selected : (primary.members[0]?.id ?? '');
  }

  private activeRuleNodeDelay(): string {
    const name = this.activeRuleNodeName();
    if (name.length === 0) {
      return '';
    }
    return this.nodeDelayMap[name] ?? '';
  }

  private globalExitDelay(): string {
    if (this.globalOutbound.length === 0) {
      return '';
    }
    return this.nodeDelayMap[this.globalOutbound] ?? '';
  }

  private async reconnectSelectedProfile(): Promise<void> {
    if (this.connectBusy || this.stopBusy || this.switchingPolicy) {
      return;
    }
    const stopped = await this.disconnectVpn();
    if (!stopped) {
      return;
    }
    await new Promise<void>((resolve: () => void): void => {
      setTimeout((): void => { resolve(); }, 400);
    });
    await this.connectVpn();
  }

  private activeSheetProfile(): ProfileMeta | undefined {
    if (this.activeProfileSheetId.length === 0) {
      return undefined;
    }
    return this.profiles.find((p: ProfileMeta): boolean => p.id === this.activeProfileSheetId);
  }

  private confirmDisconnectAndRun(title: string, message: string, confirmLabel: string,
    action: () => Promise<void>, onDisconnectFailed?: (msg: string) => void): void {
    if (!this.isVpnSessionActive()) {
      this.runProfile(action);
      return;
    }
    this.getUIContext().showAlertDialog({
      title: title,
      message: message,
      primaryButton: {
        value: '取消',
        action: (): void => {}
      },
      secondaryButton: {
        value: confirmLabel,
        fontColor: ThemeColors.statusError,
        action: (): void => {
          this.runProfile(async (): Promise<void> => {
            const stopped = await this.disconnectVpn();
            if (!stopped) {
              const errMsg = '请先断开当前 VPN 连接后再试';
              if (onDisconnectFailed !== undefined) {
                onDisconnectFailed(errMsg);
              } else {
                this.userErrorText = errMsg;
              }
              return;
            }
            await action();
          });
        }
      }
    });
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

  private refreshSingleProfile(id: string): void {
    if (this.profileBusy) {
      return;
    }
    const target = this.profiles.find((p: ProfileMeta): boolean => p.id === id);
    if (target !== undefined && target.status === 'url_unreadable') {
      this.openEditProfileSheet(id);
      return;
    }
    this.confirmDisconnectAndRun(
      '断开连接并更新？',
      '更新订阅需要先断开当前 VPN 连接，是否继续？',
      '断开并更新',
      async (): Promise<void> => {
        this.refreshingProfileId = id;
        try {
          await this.refreshSubscription(id);
          if (this.userErrorText.length === 0) {
            this.profileStatusMessage = '订阅已更新';
          }
        } finally {
          this.refreshingProfileId = '';
        }
      }
    );
  }

  private refreshAllSubscriptions(): void {
    if (this.profileBusy) {
      return;
    }
    const subIds: string[] = [];
    for (let i = 0; i < this.profiles.length; i++) {
      const p = this.profiles[i];
      if (p.source === 'subscription' && p.status !== 'url_unreadable') {
        subIds.push(p.id);
      }
    }
    if (subIds.length === 0) {
      this.profileStatusMessage = '暂无可直接更新的订阅（请先修复链接）';
      return;
    }
    this.confirmDisconnectAndRun(
      '断开连接并全部更新？',
      '更新订阅需要先断开当前 VPN 连接，是否继续？',
      '断开并更新',
      async (): Promise<void> => {
        let okCount = 0;
        for (let i = 0; i < subIds.length; i++) {
          this.refreshingProfileId = subIds[i];
          await this.refreshSubscription(subIds[i]);
          if (this.userErrorText.length === 0) {
            okCount++;
          }
        }
        this.refreshingProfileId = '';
        this.profileStatusMessage = `已更新 ${okCount}/${subIds.length} 个订阅`;
      }
    );
  }

  private replaceLocalProfileAction(id: string): void {
    this.showProfileMoreSheet = false;
    this.confirmDisconnectAndRun(
      '断开连接并重新导入？',
      '覆盖重导本地配置需要先断开当前 VPN 连接，是否继续？',
      '断开并重导',
      async (): Promise<void> => {
        const manager = this.manager;
        const context = this.context;
        if (manager === undefined || context === undefined) {
          return;
        }
        const options = new picker.DocumentSelectOptions();
        options.maxSelectNumber = 1;
        options.fileSuffixFilters = ['.json'];
        const uris = await new picker.DocumentViewPicker(context).select(options);
        if (uris.length === 0) {
          return;
        }
        try {
          const outcome = await manager.replaceLocalProfile(id, readFile(uris[0]));
          this.userErrorText = '';
          this.profileStatusMessage = `已重新导入 ${outcome.meta.name}`;
          await this.refreshProfile();
        } catch (error) {
          this.show('message', this.formatActionError('Reimport refused', error as Object));
        }
      }
    );
  }

  private rollbackProfileAction(id: string): void {
    this.showProfileMoreSheet = false;
    this.confirmDisconnectAndRun(
      '断开连接并恢复历史版本？',
      '恢复上次可用配置需要先断开当前 VPN 连接，是否继续？',
      '断开并恢复',
      async (): Promise<void> => {
        await this.rollbackProfile(id);
        if (this.userErrorText.length === 0) {
          this.profileStatusMessage = '已恢复上一可用配置';
        }
      }
    );
  }

  private askDeleteProfile(id: string): void {
    const target = this.profiles.find((p: ProfileMeta): boolean => p.id === id);
    if (target === undefined) {
      return;
    }
    this.showProfileMoreSheet = false;
    const active = this.isVpnSessionActive();
    this.getUIContext().showAlertDialog({
      title: `删除「${target.name}」？`,
      message: active ?
        '删除配置将先断开当前 VPN 连接，且不可撤销。' :
        '删除后该配置及历史备份将从本机移除，且不可撤销。',
      primaryButton: {
        value: '取消',
        action: (): void => {}
      },
      secondaryButton: {
        value: active ? '断开并删除' : '删除',
        fontColor: ThemeColors.statusError,
        action: (): void => {
          this.runProfile(async (): Promise<void> => {
            if (this.isVpnSessionActive()) {
              const stopped = await this.disconnectVpn();
              if (!stopped) {
                this.userErrorText = '请先断开当前 VPN 连接后再试';
                return;
              }
            }
            await this.deleteProfile(id);
            if (this.userErrorText.length === 0) {
              this.profileStatusMessage = '配置已删除';
            }
          });
        }
      }
    });
  }

  private async saveEditProfile(): Promise<void> {
    const manager = this.manager;
    const target = this.activeSheetProfile();
    if (manager === undefined || target === undefined) {
      return;
    }
    const nextName = this.editDraftName.trim();
    const nextUrl = this.editDraftUrl.trim();
    // Clear plaintext URL from UI state immediately (ADR 0009).
    this.editDraftUrl = '';
    if (nextName.length === 0) {
      this.editSheetError = '配置名称不能为空';
      return;
    }
    if (target.source === 'subscription' && target.status === 'url_unreadable' && nextUrl.length === 0) {
      this.editSheetError = '原链接已不可读，请输入新的 https:// 订阅链接';
      return;
    }
    try {
      if (nextName !== target.name) {
        await manager.renameProfile(target.id, nextName);
      }
      if (target.source === 'subscription' && nextUrl.length > 0) {
        await manager.updateSubscriptionUrl(target.id, nextUrl);
      }
      this.userErrorText = '';
      this.editSheetError = '';
      this.showEditProfileSheet = false;
      this.profileStatusMessage = '配置已更新';
      await this.refreshProfile();
    } catch (error) {
      this.show('message', this.formatActionError('Edit failed', error as Object));
      this.editSheetError = this.userErrorText.length > 0 ? this.userErrorText : '保存失败';
    }
  }

  private async submitAddSubscriptionFromSheet(): Promise<void> {
    if (this.profileBusy) {
      return;
    }
    this.confirmDisconnectAndRun(
      '断开连接并添加？',
      '添加新订阅需要先断开当前 VPN 连接，是否继续？',
      '断开并添加',
      (): Promise<void> => this.executeAddSubscriptionFromSheet(),
      (errMsg: string): void => {
        this.addSheetError = errMsg;
      }
    );
  }

  private async executeAddSubscriptionFromSheet(): Promise<void> {
    await this.addSubscription();
    if (this.userErrorText.length > 0) {
      this.addSheetError = this.userErrorText;
    } else {
      this.addSheetError = '';
      this.showAddProfileSheet = false;
    }
  }

  @Builder
  private buildTabBarItem(index: number, label: string, icon: Resource, activeIcon: Resource) {
    Column({ space: 3 }) {
      SymbolGlyph(this.currentTab === index ? activeIcon : icon)
        .fontSize(22)
        .fontColor([this.currentTab === index ? ThemeColors.accentText : ThemeColors.textMuted])
      Text(label)
        .fontSize(ThemeFont.tabLabel)
        .fontWeight(this.currentTab === index ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.currentTab === index ? ThemeColors.accentText : ThemeColors.textMuted)
    }
    .width('100%')
    .height('100%')
    .justifyContent(FlexAlign.Center)
    .alignItems(HorizontalAlign.Center)
  }

  @Builder
  private buildAddProfileSheet() {
    AddProfileSheet({
      subName: this.subName,
      subUrl: this.subUrl,
      profileBusy: this.profileBusy,
      sessionActive: this.isVpnSessionActive(),
      errorText: this.addSheetError,
      onNameChange: (v: string): void => {
        this.subName = v;
      },
      onUrlChange: (v: string): void => {
        this.subUrl = v;
      },
      onSubmitSubscription: (): void => {
        this.submitAddSubscriptionFromSheet().catch(() => {});
      },
      onImportLocal: (): void => {
        this.showAddProfileSheet = false;
        this.runProfile(() => this.importProfile());
      },
      onError: (msg: string): void => {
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
          this.runProfile(() => this.selectProfile(id));
        }
      },
      onManageProfiles: (): void => {
        this.showSwitchProfileSheet = false;
        this.currentTab = 2;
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
          this.replaceLocalProfileAction(this.activeProfileSheetId);
        }
      },
      onShowInfo: (): void => {
        if (this.activeProfileSheetId.length > 0) {
          this.openProfileInfoSheet(this.activeProfileSheetId);
        }
      },
      onRollback: (): void => {
        if (this.activeProfileSheetId.length > 0) {
          this.rollbackProfileAction(this.activeProfileSheetId);
        }
      },
      onAskDelete: (): void => {
        if (this.activeProfileSheetId.length > 0) {
          this.askDeleteProfile(this.activeProfileSheetId);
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
      onNameChange: (v: string): void => {
        this.editDraftName = v;
      },
      onUrlChange: (v: string): void => {
        this.editDraftUrl = v;
      },
      onSave: (): void => {
        this.runProfile(() => this.saveEditProfile());
      },
      onError: (msg: string): void => {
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
      candidates: this.profileRouting?.globalCandidates ?? [],
      selectedTag: this.globalOutbound,
      nodeDelayMap: this.nodeDelayMap,
      memberTypeMap: this.memberTypeMap,
      busy: this.switchingPolicy || this.connectBusy || this.stopBusy,
      onPick: (tag: string): void => {
        this.showGlobalExitSheet = false;
        this.applyPolicyChange({
          routingMode: 'global',
          dnsStrategy: this.dnsStrategy,
          globalOutbound: tag
        }).catch(() => {});
      }
    })
  }

  build() {
    Column() {
      Tabs({ barPosition: BarPosition.End, index: this.currentTab }) {
        TabContent() {
          HomeTab({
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
            uptimeText: this.uptimeText,
            trafficAvailable: this.trafficAvailable,
            rxRateText: this.rxRateText,
            rxTotalText: this.rxTotalText,
            txRateText: this.txRateText,
            txTotalText: this.txTotalText,
            routingMode: this.routingMode,
            globalSupported: this.profileRouting?.globalSupported ?? true,
            globalOutbound: this.globalOutbound,
            globalCandidatesCount: this.profileRouting?.globalCandidates.length ?? 0,
            activeRuleNodeName: this.activeRuleNodeName(),
            activeRuleNodeDelay: this.activeRuleNodeDelay(),
            globalExitDelay: this.globalExitDelay(),
            canStart: this.canStartUi(),
            canCancel: this.canCancelUi(),
            canStop: this.canStopUi(),
            onConnect: (): void => {
              this.runConnect(() => this.connectVpn());
            },
            onDisconnect: (): void => {
              this.runStop(() => this.disconnectVpn());
            },
            onReconnectSelected: (): void => {
              this.runConnect(() => this.reconnectSelectedProfile().then((): boolean => true));
            },
            onOpenLogs: (): void => {
              this.currentTab = 3;
            },
            onOpenNodes: (): void => {
              this.currentTab = 1;
            },
            onOpenProfiles: (): void => {
              this.currentTab = 2;
            },
            onOpenAddProfile: (): void => {
              this.addSheetError = '';
              this.showAddProfileSheet = true;
            },
            onImportLocal: (): void => {
              this.runProfile(() => this.importProfile());
            },
            onOpenSwitchProfile: (): void => {
              this.showSwitchProfileSheet = true;
            },
            onOpenGlobalExit: (): void => {
              this.showGlobalExitSheet = true;
            },
            onSetRoutingMode: (mode: RoutingMode): void => {
              this.applyPolicyChange({
                routingMode: mode,
                dnsStrategy: this.dnsStrategy,
                globalOutbound: this.globalOutbound
              }).catch(() => {});
            }
          })
        }
        .tabBar(this.buildTabBarItem(0, '首页', $r('sys.symbol.house'), $r('sys.symbol.house_fill')))

        TabContent() {
          NodesTab({
            profilesCount: this.profiles.length,
            groups: this.isSessionConnected() && this.nodeGroups.length > 0 ?
              this.nodeGroups : this.offlineNodeGroups,
            isConnected: this.isSessionConnected(),
            groupsEnabled: isControlEnabled(this.coreDescriptor, 'groups'),
            nodeSelectionEnabled: isControlEnabled(this.coreDescriptor, 'nodeSelection'),
            probeEnabled: isControlEnabled(this.coreDescriptor, 'probe'),
            bridgeAbiVersion: this.coreDescriptor.bridgeAbiVersion,
            nodesBusy: this.nodesBusy,
            probingGroupId: this.probingGroupId,
            nodesStatusText: this.nodesStatusText,
            nodeLayout: this.nodeLayout,
            nodeSortMode: this.nodeSortMode,
            nodeLatencyMap: this.nodeLatencyMap,
            expandedGroupIds: this.expandedGroupIds,
            onOpenAddProfile: (): void => {
              this.addSheetError = '';
              this.showAddProfileSheet = true;
            },
            onOpenSortSheet: (): void => {
              this.showNodeSortSheet = true;
            },
            onToggleGroup: (groupId: string): void => {
              this.toggleGroupExpanded(groupId);
            },
            onToggleAllGroups: (): void => {
              const currentGroups = this.isSessionConnected() && this.nodeGroups.length > 0 ?
                this.nodeGroups : this.offlineNodeGroups;
              this.toggleAllGroupsExpanded(currentGroups);
            },
            onSelectNode: (groupId: string, nodeId: string): void => {
              this.runNodes(() => this.selectGroupNode(groupId, nodeId));
            },
            onProbeGroup: (group: NodeGroup): void => {
              this.runNodeProbe(() => this.probeGroupNodes(group));
            }
          })
        }
        .tabBar(this.buildTabBarItem(1, '节点', $r('sys.symbol.worldclock'), $r('sys.symbol.worldclock_fill')))

        TabContent() {
          ProfilesTab({
            profiles: this.profiles,
            selectedProfileId: this.selectedProfileId,
            runningProfileId: this.runningProfileId,
            sessionActive: this.isVpnSessionActive(),
            profileBusy: this.profileBusy,
            refreshingProfileId: this.refreshingProfileId,
            userErrorText: this.userErrorText,
            statusMessage: this.profileStatusMessage,
            onOpenAddProfile: (): void => {
              this.addSheetError = '';
              this.showAddProfileSheet = true;
            },
            onRefreshAll: (): void => {
              this.refreshAllSubscriptions();
            },
            onSelectProfile: (id: string): void => {
              if (id !== this.selectedProfileId) {
                this.runProfile(() => this.selectProfile(id));
              }
            },
            onRefreshProfile: (id: string): void => {
              this.refreshSingleProfile(id);
            },
            onMoreProfile: (id: string): void => {
              this.activeProfileSheetId = id;
              this.showProfileMoreSheet = true;
            }
          })
        }
        .tabBar(this.buildTabBarItem(2, '配置', $r('sys.symbol.doc_text'), $r('sys.symbol.doc_text_fill')))

        TabContent() {
          Scroll() {
            Column({ space: 12 }) {
              Text('设置、日志与关于')
                .fontSize(20)
                .fontWeight(FontWeight.Bold)
                .fontColor($r('app.color.text_primary'))
                .width('100%')

              Column({ space: 10 }) {
                Row({ space: 8 }) {
                  Text(this.notificationPermissionLabel())
                    .id('notification-status-text')
                    .fontSize(12)
                    .fontColor($r('app.color.text_muted'))
                    .layoutWeight(1)
                  if (this.notificationPermission !== 'enabled') {
                    Button(this.notificationPermission === 'denied' ? '通知设置' : '开启通知')
                      .id('notification-action-btn')
                      .fontSize(11)
                      .enabled(!this.notificationBusy)
                      .backgroundColor($r('app.color.btn_neutral'))
                      .accessibilityText(this.notificationPermission === 'denied' ? '打开系统通知设置' : '请求开启系统通知')
                      .onClick(() => this.handleNotificationAction())
                  }
                }
                .width('100%')

                if (isControlEnabled(this.coreDescriptor, 'dnsPolicy')) {
                  Text('DNS 解析策略')
                    .fontSize(13)
                    .fontWeight(FontWeight.Medium)
                    .fontColor($r('app.color.text_primary'))
                  Flex({ wrap: FlexWrap.Wrap }) {
                    Button('跟随')
                      .id('dns-profile-btn')
                      .fontSize(11)
                      .margin({ right: 6, bottom: 6 })
                      .enabled(!this.connectBusy && !this.stopBusy && !this.switchingPolicy)
                      .backgroundColor(this.dnsStrategy === 'profile' ?
                        $r('app.color.accent_teal') : $r('app.color.btn_muted'))
                      .onClick(() => {
                        this.applyPolicyChange({
                          routingMode: this.routingMode,
                          dnsStrategy: 'profile',
                          globalOutbound: this.globalOutbound
                        }).catch(() => {});
                      })
                    Button('仅IPv4')
                      .id('dns-ipv4-btn')
                      .fontSize(11)
                      .margin({ right: 6, bottom: 6 })
                      .enabled(!this.connectBusy && !this.stopBusy && !this.switchingPolicy)
                      .backgroundColor(this.dnsStrategy === 'ipv4_only' ?
                        $r('app.color.accent_teal') : $r('app.color.btn_muted'))
                      .onClick(() => {
                        this.applyPolicyChange({
                          routingMode: this.routingMode,
                          dnsStrategy: 'ipv4_only',
                          globalOutbound: this.globalOutbound
                        }).catch(() => {});
                      })
                    Button('优先4')
                      .id('dns-prefer4-btn')
                      .fontSize(11)
                      .margin({ right: 6, bottom: 6 })
                      .enabled(!this.connectBusy && !this.stopBusy && !this.switchingPolicy)
                      .backgroundColor(this.dnsStrategy === 'prefer_ipv4' ?
                        $r('app.color.accent_teal') : $r('app.color.btn_muted'))
                      .onClick(() => {
                        this.applyPolicyChange({
                          routingMode: this.routingMode,
                          dnsStrategy: 'prefer_ipv4',
                          globalOutbound: this.globalOutbound
                        }).catch(() => {});
                      })
                    Button('优先6')
                      .id('dns-prefer6-btn')
                      .fontSize(11)
                      .margin({ right: 6, bottom: 6 })
                      .enabled(!this.connectBusy && !this.stopBusy && !this.switchingPolicy)
                      .backgroundColor(this.dnsStrategy === 'prefer_ipv6' ?
                        $r('app.color.accent_teal') : $r('app.color.btn_muted'))
                      .onClick(() => {
                        this.applyPolicyChange({
                          routingMode: this.routingMode,
                          dnsStrategy: 'prefer_ipv6',
                          globalOutbound: this.globalOutbound
                        }).catch(() => {});
                      })
                    Button('仅IPv6')
                      .id('dns-ipv6-btn')
                      .fontSize(11)
                      .margin({ right: 6, bottom: 6 })
                      .enabled(!this.connectBusy && !this.stopBusy && !this.switchingPolicy)
                      .backgroundColor(this.dnsStrategy === 'ipv6_only' ?
                        $r('app.color.accent_teal') : $r('app.color.btn_muted'))
                      .onClick(() => {
                        this.applyPolicyChange({
                          routingMode: this.routingMode,
                          dnsStrategy: 'ipv6_only',
                          globalOutbound: this.globalOutbound
                        }).catch(() => {});
                      })
                  }
                  .width('100%')
                }
              }
              .width('100%')
              .padding(14)
              .backgroundColor($r('app.color.card_bg'))
              .borderRadius(16)
              .alignItems(HorizontalAlign.Start)

              Flex({ wrap: FlexWrap.Wrap }) {
                Button('拉取日志')
                  .id('logs-btn')
                  .margin({ right: 8, bottom: 6 })
                  .enabled(!this.logBusy && this.connectionStatus === 'connected')
                  .accessibilityText('拉取脱敏日志')
                  .onClick(() => this.runLog(() => this.pullLogs()))
                Button('复制诊断')
                  .id('copy-diag-btn')
                  .margin({ right: 8, bottom: 6 })
                  .backgroundColor($r('app.color.btn_neutral'))
                  .accessibilityText('复制脱敏诊断报告')
                  .onClick(() => {
                    this.copyDiagnosticReport().catch(() => {});
                  })
                Button('清空')
                  .id('clear-logs-btn')
                  .margin({ right: 8, bottom: 6 })
                  .backgroundColor($r('app.color.btn_muted'))
                  .accessibilityText('清空日志显示')
                  .onClick((): void => {
                    this.logLines = [];
                    this.logsText = '暂无日志';
                  })
                Row({ space: 6 }) {
                  Text('自动刷新')
                    .fontSize(12)
                    .fontColor($r('app.color.text_secondary'))
                  Toggle({ type: ToggleType.Switch, isOn: this.autoPullLogs })
                    .id('auto-logs-toggle')
                    .accessibilityText('自动刷新日志开关')
                    .onChange((isOn: boolean): void => {
                      this.autoPullLogs = isOn;
                      if (isOn) {
                        this.startAutoLogTimer();
                      } else {
                        this.stopAutoLogTimer();
                      }
                    })
                }
                .margin({ bottom: 6 })
              }
              .width('100%')

              Column() {
                Text(this.logsText)
                  .id('logs-text')
                  .fontSize(11)
                  .fontColor($r('app.color.text_primary'))
                  .width('100%')
              }
              .width('100%')
              .padding(12)
              .backgroundColor($r('app.color.card_bg'))
              .borderRadius(12)

              if (this.messageText.length > 0) {
                Text(this.messageText)
                  .fontSize(12)
                  .fontColor($r('app.color.text_secondary'))
                  .width('100%')
                  .padding({ left: 4, right: 4 })
              }

              Column({ space: 8 }) {
                Row() {
                  Text('高级连通性诊断')
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor($r('app.color.text_primary'))
                    .layoutWeight(1)
                  Button(this.showAdvancedProbe ? '收起' : '展开')
                    .id('toggle-probe-btn')
                    .fontSize(11)
                    .backgroundColor($r('app.color.btn_muted'))
                    .accessibilityText(this.showAdvancedProbe ? '收起高级连通性诊断' : '展开高级连通性诊断')
                    .onClick((): void => {
                      this.showAdvancedProbe = !this.showAdvancedProbe;
                    })
                }
                .width('100%')

                if (this.showAdvancedProbe) {
                  TextInput({ text: this.probeUrl })
                    .id('probe-url')
                    .width('100%')
                    .onChange((value: string): void => {
                      this.probeUrl = value;
                    })
                  Button('发起探测')
                    .id('probe-btn')
                    .width('100%')
                    .enabled(!this.probeBusy)
                    .accessibilityText('发起 HTTP 连通性探针请求')
                    .onClick(() => this.runProbe(() => this.probe()))
                  Text(this.probeText)
                    .id('probe-text')
                    .fontSize(12)
                    .fontColor($r('app.color.text_secondary'))
                    .width('100%')
                }
              }
              .width('100%')
              .padding(14)
              .backgroundColor($r('app.color.card_bg'))
              .borderRadius(16)

              Column({ space: 6 }) {
                Text(this.coreText)
                  .id('core-info')
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor($r('app.color.text_primary'))
                if (this.coreDescriptor.linked) {
                  Text(`版本：${this.coreDescriptor.coreVersion} · 方言：${this.coreDescriptor.configDialect}`)
                    .fontSize(12)
                    .fontColor($r('app.color.text_muted'))
                  Text(`提交：${this.coreDescriptor.coreRevision.slice(0, 12)}`)
                    .fontSize(12)
                    .fontColor($r('app.color.text_subtle'))
                }
              }
              .width('100%')
              .padding(14)
              .backgroundColor($r('app.color.card_bg'))
              .borderRadius(16)
              .alignItems(HorizontalAlign.Start)

              ForEach(this.coreDescriptor.capabilities, (cap: CoreCapabilityEntry): void => {
                Row() {
                  Column({ space: 2 }) {
                    Text(cap.key)
                      .fontSize(13)
                      .fontWeight(FontWeight.Medium)
                      .fontColor($r('app.color.text_primary'))
                    Text(cap.reason)
                      .fontSize(11)
                      .fontColor($r('app.color.text_subtle'))
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start)

                  Text(cap.support)
                    .fontSize(12)
                    .fontWeight(FontWeight.Medium)
                    .fontColor(this.capabilityColor(cap.support))
                }
                .width('100%')
                .padding(12)
                .backgroundColor($r('app.color.card_bg'))
                .borderRadius(12)
              }, (cap: CoreCapabilityEntry): string => cap.key)

              Column({ space: 6 }) {
                Text('关于、隐私与开源许可')
                  .fontSize(14)
                  .fontWeight(FontWeight.Medium)
                  .fontColor($r('app.color.text_primary'))
                Text(`ProxyPane v${this.self?.versionName ?? '1.0.0'} · 内核：${this.coreDescriptor.coreId} ${this.coreDescriptor.coreVersion}`)
                  .fontSize(12)
                  .fontColor($r('app.color.text_secondary'))
                Text('独立客户端，与上游内核项目无官方关联或背书。')
                  .fontSize(11)
                  .fontColor($r('app.color.text_muted'))
                Text('隐私与边界：不内置代理节点或服务端；配置与订阅地址仅存于本机加密存储；默认诊断报告已脱敏，不含凭据或个人流量。不提供系统级永久断网保护；退至后台时系统可能单独回收 VPN 扩展进程。')
                  .fontSize(11)
                  .fontColor($r('app.color.text_muted'))
                Text('开源许可：GNU GPL-3.0-or-later，随发布产物提供第三方许可清单（SPDX SBOM）与对应源码材料。')
                  .fontSize(11)
                  .fontColor($r('app.color.text_muted'))
              }
              .id('about-card')
              .width('100%')
              .padding(14)
              .backgroundColor($r('app.color.card_bg'))
              .borderRadius(16)
              .alignItems(HorizontalAlign.Start)
            }
            .width('100%')
            .padding(16)
          }
          .height('100%')
          .width('100%')
        }
        .tabBar(this.buildTabBarItem(3, '设置', $r('sys.symbol.gearshape'), $r('sys.symbol.gearshape_fill')))
      }
      .barMode(BarMode.Fixed)
      .barHeight(56)
      .barBackgroundColor(ThemeColors.tabbarBg)
      .divider({ strokeWidth: '1px', color: ThemeColors.divider })
      .onChange((index: number): void => {
        this.onTabChanged(index);
      })
      .layoutWeight(1)
      .width('100%')

      Column()
        .height(0)
        .bindSheet($$this.showAddProfileSheet, this.buildAddProfileSheet(), {
          title: { title: '添加配置' },
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas,
          onDisappear: (): void => {
            this.subUrl = '';
            this.addSheetError = '';
          }
        })

      Column()
        .height(0)
        .bindSheet($$this.showSwitchProfileSheet, this.buildSwitchProfileSheet(), {
          title: { title: '切换配置' },
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showGlobalExitSheet, this.buildGlobalExitSheet(), {
          title: { title: '选择全局节点' },
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showNodeSortSheet, this.buildNodeSortSheet(), {
          title: { title: '排序与视图' },
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showProfileMoreSheet, this.buildProfileMoreSheet(), {
          title: { title: this.activeSheetProfile()?.name ?? '更多操作' },
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })

      Column()
        .height(0)
        .bindSheet($$this.showEditProfileSheet, this.buildEditProfileSheet(), {
          title: { title: this.activeSheetProfile()?.source === 'subscription' ? '编辑名称与链接' : '重命名' },
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas,
          onDisappear: (): void => {
            this.editDraftUrl = '';
            this.editSheetError = '';
          }
        })

      Column()
        .height(0)
        .bindSheet($$this.showProfileInfoSheet, this.buildProfileInfoSheet(), {
          title: { title: '配置信息' },
          detents: [SheetSize.FIT_CONTENT],
          dragBar: true,
          showClose: true,
          backgroundColor: ThemeColors.bgCanvas
        })
    }
    .height('100%')
    .width('100%')
    .backgroundColor(ThemeColors.bgCanvas)
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM])
  }
}
