import { common, Want } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { pasteboard } from '@kit.BasicServicesKit';
import { fileIo, picker } from '@kit.CoreFileKit';
import { http, vpnExtension } from '@kit.NetworkKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import bridge from 'libproxypane.so';
import {
  buildDiagnosticReport, canCancelConnection, canStartConnection, canStopConnection, ConnectionStatus,
  CONTROL_SOCKET, ControlSessionClient, CoreCapabilityEntry, CoreDescriptor, describeUserError, DnsStrategy,
  formatByteCount, formatByteRate, formatDuration, formatProbeDelay, formatRoutingModeLabel,
  formatServiceStateLabel, GroupMember,
  isControlEnabled, LogEntry, MAX_PROBE_NODES, NodeGroup, NotificationPermission, PolicySwitch, PolicySwitchPorts,
  PolicySwitchState, ProbeNodeResult, ProfileRoutingCapabilities, projectVpnNotification, RoutingMode,
  ServiceSnapshot, SessionPolicy, SessionPreferencesStore, TrafficSnapshot, unavailableCoreDescriptor, validProbeUrl,
  VpnNotificationController, VpnNotificationSpec, VpnNotificationState
} from '@proxypane/contract';
import {
  analyzeProfileRouting, buildCoreDescriptor, CORE_DIALECT, CORE_FAMILY, CORE_ID, checkProfile, deriveProfileCheck,
  MAX_CONFIG_BYTES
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
import { HarmonyNotificationPort } from '../notification/HarmonyNotificationPort';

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
  @State rxTotalText: string = '0 B';
  @State txTotalText: string = '0 B';
  @State rxRateText: string = '0 B/s';
  @State txRateText: string = '0 B/s';
  @State messageText: string = '';
  @State userErrorText: string = '';
  @State logsText: string = '暂无日志';
  @State autoPullLogs: boolean = false;
  @State showAdvancedProbe: boolean = false;
  @State probeUrl: string = 'https://www.baidu.com';
  @State probeText: string = '';
  @State subName: string = '';
  @State subUrl: string = '';
  @State profiles: ProfileMeta[] = [];
  @State selectedProfileId: string = '';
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
  @State nodesBusy: boolean = false;
  @State nodesProbeBusy: boolean = false;
  @State nodesStatusText: string = '';
  @State nodeProbeUrl: string = 'https://www.gstatic.com/generate_204';
  @State nodeDelayMap: Record<string, string> = {};
  @State routingMode: RoutingMode = 'rule';
  private activeSessionPolicy: SessionPolicy | undefined = undefined;
  @State dnsStrategy: DnsStrategy = 'profile';
  @State globalOutbound: string = '';
  @State profileRouting: ProfileRoutingCapabilities | undefined = undefined;
  private readonly policySwitch: PolicySwitch = new PolicySwitch();
  @State switchingPolicy: boolean = false;
  @State notificationPermission: NotificationPermission = 'unknown';
  @State notificationBusy: boolean = false;
  private context: common.UIAbilityContext | undefined = undefined;
  private store: ProfileStore | undefined = undefined;
  private manager: ProfileManager | undefined = undefined;
  private profile: ProfileMeta | undefined = undefined;
  private self: SelfInfo | undefined = undefined;
  private prefs: SessionPreferencesStore | undefined = undefined;
  private appliedNodeReplayOp: string = '';
  private notifications: VpnNotificationController | undefined = undefined;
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
            return { ok: true, code: '', notes: checked.notes };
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
    this.notifications?.dispose();
    this.client.close().catch(() => {});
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
      if (this.currentTab === 2 && this.snapshotView?.session.state === 'Connected' &&
        isControlEnabled(this.coreDescriptor, 'groups')) {
        this.runNodes(() => this.loadNodeGroups());
      }
    } else {
      this.stopAutoLogTimer();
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
    } else if (snapshot.reason.length > 0) {
      this.userErrorText = describeUserError(snapshot.reason);
    } else if (snapshot.session.error !== 'none') {
      this.userErrorText = describeUserError(snapshot.session.error);
    }
    if (snapshot.session.state !== 'Connected') {
      this.stopAutoLogTimer();
      this.clearNodeRuntimeState();
    } else {
      if (this.autoPullLogs && this.currentTab === 3) {
        this.startAutoLogTimer();
      }
      if (this.currentTab === 2 && this.connectionStatus === 'connected' && this.nodeGroups.length === 0 &&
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
    if (!traffic.available) {
      this.rxTotalText = '0 B';
      this.txTotalText = '0 B';
      this.rxRateText = '0 B/s';
      this.txRateText = '0 B/s';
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
    this.trafficText = 'Traffic: idle';
    this.uptimeText = '00:00:00';
    this.rxTotalText = '0 B';
    this.txTotalText = '0 B';
    this.rxRateText = '0 B/s';
    this.txRateText = '0 B/s';
    this.logCursor = 0;
    this.logLines = [];
    this.logsText = 'Logs: none';
    if (lastSnapshot !== undefined && lastSnapshot.reason.length > 0) {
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
    let offset = 0;
    let replayed = false;
    for (let pageIdx = 0; pageIdx < 4; pageIdx++) {
      if (!this.isSessionConnected() || this.snapshotView?.session.operationId !== opId) {
        return;
      }
      const page = await this.client.listGroups(offset, 16);
      for (let i = 0; i < page.groups.length; i++) {
        const group = page.groups[i];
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
    if (replayed && this.currentTab === 2 && this.isSessionConnected()) {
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
        } catch (_readError) {
          this.profileRouting = undefined;
        }
      } else {
        this.profileRouting = undefined;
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
      // The first start shows the system authorization dialog; the Extension then waits for start.
      await vpnExtension.startVpnExtensionAbility(want);
      if (this.isConnectCancelled(attempt)) {
        this.show('message', 'Connection cancelled');
        return false;
      }
      await this.client.connectWithRetry(this.endpoint(), self.revision, CONNECT_DEADLINE_MS);
      if (this.isConnectCancelled(attempt)) {
        this.show('message', 'Connection cancelled');
        return false;
      }
      await this.client.subscribe({ state: true, traffic: true });
      if (this.isConnectCancelled(attempt)) {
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
      const result = await this.client.stop(this.endpoint(), self.revision);
      if (result.ended) {
        this.lastSnapshot = undefined;
        this.snapshotView = result.snapshot !== undefined && result.snapshot.session.error === 'cleanup_failed' ?
          result.snapshot : undefined;
        this.connectionStatus = 'service_ended';
    this.activeSessionPolicy = undefined;
        this.uptimeText = '00:00:00';
        this.rxTotalText = '0 B';
        this.txTotalText = '0 B';
        this.rxRateText = '0 B/s';
        this.txRateText = '0 B/s';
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
    if (index === 2 && this.isSessionConnected() && isControlEnabled(this.coreDescriptor, 'groups')) {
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
    this.nodesStatusText = '';
  }

  private memberDelayLabel(member: GroupMember): string {
    const cached = this.nodeDelayMap[member.id];
    if (cached !== undefined && cached.length > 0) {
      return cached;
    }
    return formatProbeDelay(member.delayMs);
  }

  private async loadNodeGroups(): Promise<void> {
    if (!isControlEnabled(this.coreDescriptor, 'groups') || !this.isSessionConnected()) {
      this.clearNodeRuntimeState();
      return;
    }
    const gen = ++this.nodesOpGen;
    const collected: NodeGroup[] = [];
    let offset = 0;
    for (let pageIdx = 0; pageIdx < 16; pageIdx++) {
      const page = await this.client.listGroups(offset, 16);
      if (gen !== this.nodesOpGen || !this.isSessionConnected()) {
        return;
      }
      page.groups.forEach((group: NodeGroup): void => { collected.push(group); });
      if (!page.hasMore || page.nextOffset <= offset) {
        break;
      }
      offset = page.nextOffset;
    }
    const nextMap: Record<string, string> = {};
    Object.keys(this.nodeDelayMap).forEach((key: string): void => {
      nextMap[key] = this.nodeDelayMap[key];
    });
    collected.forEach((group: NodeGroup): void => {
      group.members.forEach((member: GroupMember): void => {
        if (member.delayMs !== null) {
          nextMap[member.id] = formatProbeDelay(member.delayMs);
        }
      });
    });
    this.nodeDelayMap = nextMap;
    this.nodeGroups = collected;
    this.nodesStatusText = collected.length === 0 ?
      '当前配置未定义策略组（selector / urltest）' : `已加载 ${collected.length} 个策略组`;
    hilog.info(0x0000, STATUS_TAG, 'nodes: loaded %{public}d group(s)', collected.length);
  }

  private async selectGroupNode(groupId: string, nodeId: string): Promise<void> {
    if (!isControlEnabled(this.coreDescriptor, 'nodeSelection') || !this.isSessionConnected()) {
      return;
    }
    await this.client.selectNode(groupId, nodeId);
    if (this.selectedProfileId.length > 0) {
      this.prefs?.setNodeSelection(this.selectedProfileId, groupId, nodeId).catch(() => {});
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
    const nodeIds = group.members.slice(0, MAX_PROBE_NODES).map((member: GroupMember): string => member.id);
    if (nodeIds.length === 0) {
      this.nodesStatusText = '该策略组暂无可测节点';
      return;
    }
    const gen = this.nodesOpGen;
    const page = await this.client.probeNodes({ nodeIds: nodeIds, timeoutMs: 5000, url: url });
    if (gen !== this.nodesOpGen || !this.isSessionConnected()) {
      return;
    }
    const nextMap: Record<string, string> = {};
    Object.keys(this.nodeDelayMap).forEach((key: string): void => {
      nextMap[key] = this.nodeDelayMap[key];
    });
    let okCount = 0;
    page.results.forEach((res: ProbeNodeResult): void => {
      if (res.ok) {
        okCount++;
      }
      nextMap[res.id] = formatProbeDelay(res.delayMs, res.errorCode);
    });
    this.nodeDelayMap = nextMap;
    await this.loadNodeGroups();
    this.nodesStatusText = `测速完成：${okCount}/${page.results.length} 可达`;
    hilog.info(0x0000, STATUS_TAG, 'nodes: probe %{public}d/%{public}d ok', okCount, page.results.length);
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
    const active = this.activeSessionPolicy;
    const effectiveActiveGlobal: string = active !== undefined && active.globalOutbound.length > 0 ?
      active.globalOutbound : (this.profileRouting?.defaultGlobalOutbound ?? '');
    const sameGlobalTarget = nextPolicy.routingMode !== 'global' || active === undefined ||
      nextPolicy.globalOutbound === effectiveActiveGlobal;
    const canHotSwitch = this.isSessionConnected() && this.client.connected &&
      nextPolicy.routingMode !== this.routingMode &&
      nextPolicy.dnsStrategy === this.dnsStrategy &&
      sameGlobalTarget;
    if (canHotSwitch) {
      if (!await this.validatePolicyChange(nextPolicy)) {
        return;
      }
      this.switchingPolicy = true;
      let fallbackToRestart = false;
      try {
        await this.client.setMode(nextPolicy.routingMode);
        this.routingMode = nextPolicy.routingMode;
        this.globalOutbound = nextPolicy.globalOutbound;
        this.activeSessionPolicy = nextPolicy;
        this.prefs?.updatePolicy(nextPolicy).catch(() => {});
        this.syncNotification();
        this.userErrorText = '';
        this.show('message', `已热切换路由模式：${formatRoutingModeLabel(nextPolicy.routingMode)}（未重启 VPN）`);
        return;
      } catch (error) {
        const code = (error as Error)?.message ?? 'mode_set_failed';
        if (code === 'mode_unavailable' || code === 'mode_not_found') {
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
      validate: (): Promise<boolean> => this.validatePolicyChange(nextPolicy),
      state: (): PolicySwitchState => !this.hasExistingVpnSession() ? 'idle' :
        this.isSessionConnected() ? 'connected' : 'unstable',
      stop: (): Promise<boolean> => {
        this.userErrorText = '';
        this.show('message', `正在切换策略并重启 VPN (${nextPolicy.routingMode}, ${nextPolicy.dnsStrategy})`);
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
      const result = await this.policySwitch.apply(nextPolicy, ports);
      if (result === 'updated') {
        this.userErrorText = '';
        this.show('message', `策略已更新 (${nextPolicy.routingMode}, ${nextPolicy.dnsStrategy})`);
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
    if (this.launchingService && (this.connectionStatus === 'disconnected' || this.connectionStatus === 'service_ended')) {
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

  build() {
    Column() {
      Tabs({ barPosition: BarPosition.End, index: this.currentTab }) {
        TabContent() {
          Scroll() {
            Column({ space: 12 }) {
              Row() {
                Text('ProxyPane')
                  .fontSize(24)
                  .fontWeight(FontWeight.Bold)
                  .fontColor($r('app.color.text_primary'))
                Blank()
                Text(this.coreDescriptor.coreId)
                  .fontSize(12)
                  .fontColor($r('app.color.badge_info_text'))
                  .backgroundColor($r('app.color.badge_info_bg'))
                  .padding({ left: 10, right: 10, top: 4, bottom: 4 })
                  .borderRadius(12)
              }
              .width('100%')

              Column({ space: 8 }) {
                Text(formatServiceStateLabel(this.effectiveStatus(), this.snapshotView))
                  .fontSize(22)
                  .fontWeight(FontWeight.Bold)
                  .fontColor(this.stateBadgeColor())
                Text(this.serviceText)
                  .id('service-text')
                  .fontSize(13)
                  .fontColor($r('app.color.text_secondary'))
                Text(this.profileText)
                  .id('profile-text')
                  .fontSize(13)
                  .fontColor($r('app.color.text_muted'))
                Row({ space: 12 }) {
                  Column({ space: 2 }) {
                    Text('时长')
                      .fontSize(11)
                      .fontColor($r('app.color.text_subtle'))
                    Text(this.uptimeText)
                      .id('uptime-text')
                      .fontSize(15)
                      .fontWeight(FontWeight.Medium)
                      .fontColor($r('app.color.text_primary'))
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start)

                  Column({ space: 2 }) {
                    Text('下行')
                      .fontSize(11)
                      .fontColor($r('app.color.text_subtle'))
                    Text(`${this.rxTotalText} (${this.rxRateText})`)
                      .fontSize(14)
                      .fontWeight(FontWeight.Medium)
                      .fontColor($r('app.color.text_primary'))
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start)

                  Column({ space: 2 }) {
                    Text('上行')
                      .fontSize(11)
                      .fontColor($r('app.color.text_subtle'))
                    Text(`${this.txTotalText} (${this.txRateText})`)
                      .fontSize(14)
                      .fontWeight(FontWeight.Medium)
                      .fontColor($r('app.color.text_primary'))
                  }
                  .layoutWeight(1)
                  .alignItems(HorizontalAlign.Start)
                }
                .width('100%')
                .padding({ top: 6 })

                Text(this.trafficText)
                  .id('traffic-text')
                  .fontSize(11)
                  .fontColor($r('app.color.text_subtle'))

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
                .padding({ top: 4 })
              }
              .width('100%')
              .padding(16)
              .backgroundColor($r('app.color.card_bg'))
              .borderRadius(16)
              .alignItems(HorizontalAlign.Start)

              Row({ space: 10 }) {
                Button('连接')
                  .id('connect-btn')
                  .layoutWeight(1)
                  .enabled(this.canStartUi())
                  .accessibilityText('连接 VPN')
                  .onClick(() => this.runConnect(() => this.connectVpn()))
                if (this.canCancelUi()) {
                  Button('取消')
                    .id('cancel-btn')
                    .layoutWeight(1)
                    .enabled(!this.stopBusy)
                    .backgroundColor($r('app.color.status_warn'))
                    .accessibilityText('取消启动 VPN')
                    .onClick(() => this.runStop(() => this.disconnectVpn()))
                }
                Button('断开')
                  .id('disconnect-btn')
                  .layoutWeight(1)
                  .enabled(this.canStopUi())
                  .backgroundColor($r('app.color.btn_neutral'))
                  .accessibilityText('断开 VPN')
                  .onClick(() => this.runStop(() => this.disconnectVpn()))
              }
              .width('100%')

              if (isControlEnabled(this.coreDescriptor, 'routingModes') &&
                isControlEnabled(this.coreDescriptor, 'dnsPolicy')) {
                Column({ space: 10 }) {
                  Text('路由模式与 DNS 策略')
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor($r('app.color.text_primary'))

                  Row({ space: 8 }) {
                    Button('规则')
                      .id('mode-rule-btn')
                      .layoutWeight(1)
                      .fontSize(13)
                      .enabled(!this.connectBusy && !this.stopBusy && !this.switchingPolicy)
                      .backgroundColor(this.routingMode === 'rule' ?
                        $r('app.color.accent_primary') : $r('app.color.btn_muted'))
                      .accessibilityText('切换为规则路由模式')
                      .onClick(() => {
                        this.applyPolicyChange({
                          routingMode: 'rule',
                          dnsStrategy: this.dnsStrategy,
                          globalOutbound: this.globalOutbound
                        }).catch(() => {});
                      })
                    Button('全局')
                      .id('mode-global-btn')
                      .layoutWeight(1)
                      .fontSize(13)
                      .enabled(!this.connectBusy && !this.stopBusy && !this.switchingPolicy &&
                        (this.profileRouting?.globalSupported ?? true))
                      .backgroundColor(this.routingMode === 'global' ?
                        $r('app.color.accent_primary') : $r('app.color.btn_muted'))
                      .accessibilityText('切换为全局路由模式')
                      .onClick(() => {
                        this.applyPolicyChange({
                          routingMode: 'global',
                          dnsStrategy: this.dnsStrategy,
                          globalOutbound: this.globalOutbound
                        }).catch(() => {});
                      })
                    Button('直连')
                      .id('mode-direct-btn')
                      .layoutWeight(1)
                      .fontSize(13)
                      .enabled(!this.connectBusy && !this.stopBusy && !this.switchingPolicy)
                      .backgroundColor(this.routingMode === 'direct' ?
                        $r('app.color.accent_primary') : $r('app.color.btn_muted'))
                      .accessibilityText('切换为直连路由模式')
                      .onClick(() => {
                        this.applyPolicyChange({
                          routingMode: 'direct',
                          dnsStrategy: this.dnsStrategy,
                          globalOutbound: this.globalOutbound
                        }).catch(() => {});
                      })
                  }
                  .width('100%')

                  if (this.profileRouting !== undefined && !this.profileRouting.globalSupported) {
                    Text('当前配置无明确代理出站，不支持全局模式')
                      .id('global-unsupported-hint')
                      .fontSize(11)
                      .fontColor($r('app.color.banner_warn_title'))
                  }

                  if (this.profileRouting !== undefined && this.profileRouting.globalCandidates.length > 1) {
                    Flex({ wrap: FlexWrap.Wrap }) {
                      ForEach(this.profileRouting.globalCandidates, (tag: string, idx: number): void => {
                        Button(tag)
                          .id(`global-out-${idx}`)
                          .fontSize(11)
                          .margin({ right: 6, bottom: 6 })
                          .enabled(!this.connectBusy && !this.stopBusy && !this.switchingPolicy)
                          .backgroundColor(this.globalOutbound === tag ?
                            $r('app.color.accent_selected') : $r('app.color.btn_muted'))
                          .accessibilityText(`选择全局出站 ${tag}`)
                          .onClick(() => {
                            this.applyPolicyChange({
                              routingMode: 'global',
                              dnsStrategy: this.dnsStrategy,
                              globalOutbound: tag
                            }).catch(() => {});
                          })
                      }, (tag: string): string => `${tag}:${this.globalOutbound === tag}`)
                    }
                    .width('100%')
                  }

                  Flex({ wrap: FlexWrap.Wrap }) {
                    Button('跟随')
                      .id('dns-profile-btn')
                      .fontSize(11)
                      .margin({ right: 6, bottom: 6 })
                      .enabled(!this.connectBusy && !this.stopBusy && !this.switchingPolicy)
                      .backgroundColor(this.dnsStrategy === 'profile' ?
                        $r('app.color.accent_teal') : $r('app.color.btn_muted'))
                      .accessibilityText('DNS 策略跟随配置')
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
                      .accessibilityText('DNS 策略仅 IPv4')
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
                      .accessibilityText('DNS 策略优先 IPv4')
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
                      .accessibilityText('DNS 策略优先 IPv6')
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
                      .accessibilityText('DNS 策略仅 IPv6')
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
                .width('100%')
                .padding(14)
                .backgroundColor($r('app.color.card_bg'))
                .borderRadius(16)
                .alignItems(HorizontalAlign.Start)
              }

              if (this.userErrorText.length > 0) {
                Text(this.userErrorText)
                  .id('error-banner')
                  .fontSize(13)
                  .fontColor($r('app.color.banner_error_text'))
                  .backgroundColor($r('app.color.banner_error_bg'))
                  .padding(12)
                  .borderRadius(12)
                  .width('100%')
              }

              Text(this.messageText)
                .id('message-text')
                .fontSize(12)
                .fontColor($r('app.color.text_secondary'))
                .width('100%')
            }
            .width('100%')
            .padding(16)
          }
          .height('100%')
          .width('100%')
        }
        .tabBar('连接')

        TabContent() {
          Scroll() {
            Column({ space: 12 }) {
              Text('配置与订阅')
                .fontSize(20)
                .fontWeight(FontWeight.Bold)
                .fontColor($r('app.color.text_primary'))
                .width('100%')

              Column({ space: 10 }) {
                Button('导入本地配置')
                  .id('import-btn')
                  .width('100%')
                  .enabled(!this.profileBusy)
                  .accessibilityText('导入本地配置文件')
                  .onClick(() => this.runProfile(() => this.importProfile()))

                Row({ space: 8 }) {
                  TextInput({ placeholder: '订阅名称', text: this.subName })
                    .id('sub-name')
                    .width('30%')
                    .onChange((value: string): void => {
                      this.subName = value;
                    })
                  TextInput({ placeholder: 'https://...', text: this.subUrl })
                    .id('sub-url')
                    .width('44%')
                    .onChange((value: string): void => {
                      this.subUrl = value;
                    })
                  Button('添加订阅')
                    .id('sub-add-btn')
                    .layoutWeight(1)
                    .enabled(!this.profileBusy)
                    .accessibilityText('添加 HTTPS 订阅')
                    .onClick(() => this.runProfile(() => this.addSubscription()))
                }
                .width('100%')
              }
              .width('100%')
              .padding(14)
              .backgroundColor($r('app.color.card_bg'))
              .borderRadius(16)

              if (this.userErrorText.length > 0) {
                Text(this.userErrorText)
                  .fontSize(13)
                  .fontColor($r('app.color.banner_error_text'))
                  .backgroundColor($r('app.color.banner_error_bg'))
                  .padding(12)
                  .borderRadius(12)
                  .width('100%')
              }

              if (this.messageText.length > 0) {
                Text(this.messageText)
                  .fontSize(12)
                  .fontColor($r('app.color.text_secondary'))
                  .width('100%')
                  .padding({ left: 4, right: 4 })
              }

              ForEach(this.profiles, (item: ProfileMeta): void => {
                Column({ space: 8 }) {
                  Column({ space: 2 }) {
                    Text(`${item.id === this.selectedProfileId ? '* ' : ''}${item.name}`)
                      .fontSize(14)
                      .fontWeight(FontWeight.Medium)
                      .fontColor($r('app.color.text_primary'))
                    Text(`${item.source}${item.host.length > 0 ? ' ' + item.host : ''} · r${item.current?.rev ?? 0} · ${item.status}`)
                      .fontSize(11)
                      .fontColor($r('app.color.text_subtle'))
                  }
                  .width('100%')
                  .alignItems(HorizontalAlign.Start)

                  Flex({ wrap: FlexWrap.Wrap }) {
                    Button('选用')
                      .fontSize(11)
                      .margin({ right: 6, bottom: 4 })
                      .enabled(!this.profileBusy)
                      .accessibilityText(`选用配置 ${item.name}`)
                      .onClick(() => this.runProfile(() => this.selectProfile(item.id)))
                    if (item.source === 'subscription') {
                      Button('刷新')
                        .fontSize(11)
                        .margin({ right: 6, bottom: 4 })
                        .enabled(!this.profileBusy)
                        .accessibilityText(`刷新订阅 ${item.name}`)
                        .onClick(() => this.runProfile(() => this.refreshSubscription(item.id)))
                      if (item.status === 'url_unreadable') {
                        Button('修复地址')
                          .fontSize(11)
                          .margin({ right: 6, bottom: 4 })
                          .enabled(!this.profileBusy)
                          .accessibilityText(`修复订阅地址 ${item.name}`)
                          .onClick(() => this.runProfile(() => this.updateSubscriptionUrl(item.id)))
                      }
                    }
                    if (item.previous !== null) {
                      Button('回滚')
                        .fontSize(11)
                        .margin({ right: 6, bottom: 4 })
                        .enabled(!this.profileBusy)
                        .accessibilityText(`回滚配置 ${item.name}`)
                        .onClick(() => this.runProfile(() => this.rollbackProfile(item.id)))
                    }
                    Button('删除')
                      .fontSize(11)
                      .margin({ bottom: 4 })
                      .enabled(!this.profileBusy)
                      .backgroundColor($r('app.color.btn_danger'))
                      .accessibilityText(`删除配置 ${item.name}`)
                      .onClick(() => this.runProfile(() => this.deleteProfile(item.id)))
                  }
                  .width('100%')
                }
                .width('100%')
                .padding(12)
                .backgroundColor($r('app.color.card_bg'))
                .borderRadius(12)
              }, (item: ProfileMeta): string =>
                `${item.id}:${item.current?.rev ?? 0}:${item.previous?.rev ?? 0}:${item.status}:${item.host}`)
            }
            .width('100%')
            .padding(16)
          }
          .height('100%')
          .width('100%')
        }
        .tabBar('配置')

        TabContent() {
          Scroll() {
            Column({ space: 12 }) {
              Row() {
                Text('节点与能力')
                  .fontSize(20)
                  .fontWeight(FontWeight.Bold)
                  .fontColor($r('app.color.text_primary'))
                Blank()
                if (isControlEnabled(this.coreDescriptor, 'groups')) {
                  Button(this.nodesBusy ? '刷新中…' : '刷新节点')
                    .id('refresh-nodes-btn')
                    .fontSize(12)
                    .enabled(!this.nodesBusy && !this.nodesProbeBusy && this.isSessionConnected())
                    .accessibilityText('刷新策略组与节点列表')
                    .onClick(() => this.runNodes(() => this.loadNodeGroups()))
                }
              }
              .width('100%')

              if (!isControlEnabled(this.coreDescriptor, 'groups')) {
                Column({ space: 4 }) {
                  Text('节点组与延迟探测不可用')
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor($r('app.color.banner_warn_title'))
                  Text(`当前内核 ABI（${this.coreDescriptor.bridgeAbiVersion.length > 0 ? this.coreDescriptor.bridgeAbiVersion : 'unavailable'}）未提供运行时策略组、选节点与探测接口，控件已按能力矩阵禁用，不伪造节点列表。`)
                    .fontSize(12)
                    .fontColor($r('app.color.banner_warn_text'))
                }
                .width('100%')
                .padding(14)
                .backgroundColor($r('app.color.banner_warn_bg'))
                .borderRadius(14)
                .alignItems(HorizontalAlign.Start)
              } else if (!this.isSessionConnected()) {
                Column({ space: 4 }) {
                  Text('连接 VPN 后可查看并切换节点组')
                    .id('nodes-disconnected-hint')
                    .fontSize(14)
                    .fontWeight(FontWeight.Medium)
                    .fontColor($r('app.color.badge_info_text'))
                  Text('当前内核已支持策略组列表、手动选节点与受保护 socket 延迟测速；建立连接后将自动加载运行时策略组。')
                    .fontSize(12)
                    .fontColor($r('app.color.text_secondary'))
                }
                .width('100%')
                .padding(14)
                .backgroundColor($r('app.color.banner_info_bg'))
                .borderRadius(14)
                .alignItems(HorizontalAlign.Start)
              } else {
                Column({ space: 8 }) {
                  Text('测速目标 URL（仅 HTTPS）')
                    .fontSize(12)
                    .fontColor($r('app.color.text_muted'))
                  TextInput({ text: this.nodeProbeUrl })
                    .id('node-probe-url')
                    .width('100%')
                    .onChange((value: string): void => {
                      this.nodeProbeUrl = value;
                    })
                  if (this.nodesStatusText.length > 0) {
                    Text(this.nodesStatusText)
                      .id('nodes-status-text')
                      .fontSize(12)
                      .fontColor($r('app.color.text_secondary'))
                  }
                }
                .width('100%')
                .padding(12)
                .backgroundColor($r('app.color.card_bg'))
                .borderRadius(14)
                .alignItems(HorizontalAlign.Start)

                ForEach(this.nodeGroups, (group: NodeGroup, gIdx: number): void => {
                  Column({ space: 8 }) {
                    Row({ space: 8 }) {
                      Column({ space: 2 }) {
                        Text(`${group.id} (${group.type})`)
                          .fontSize(15)
                          .fontWeight(FontWeight.Bold)
                          .fontColor($r('app.color.text_primary'))
                        Text(`当前选中: ${group.selected.length > 0 ? group.selected : '—'}`)
                          .fontSize(12)
                          .fontColor($r('app.color.text_muted'))
                      }
                      .layoutWeight(1)
                      .alignItems(HorizontalAlign.Start)

                      if (isControlEnabled(this.coreDescriptor, 'probe')) {
                        Button(this.nodesProbeBusy ? '测速中…' : '测速')
                          .id(`probe-group-${gIdx}`)
                          .fontSize(12)
                          .enabled(!this.nodesProbeBusy && !this.nodesBusy)
                          .accessibilityText(`测速策略组 ${group.id}`)
                          .onClick(() => this.runNodeProbe(() => this.probeGroupNodes(group)))
                      }
                    }
                    .width('100%')

                    ForEach(group.members, (member: GroupMember, mIdx: number): void => {
                      Row() {
                        Column({ space: 2 }) {
                          Text(`${group.selected === member.id ? '* ' : ''}${member.id}`)
                            .fontSize(13)
                            .fontWeight(group.selected === member.id ? FontWeight.Bold : FontWeight.Normal)
                            .fontColor(group.selected === member.id ?
                              $r('app.color.accent_selected') : $r('app.color.text_primary'))
                          Text(member.type)
                            .fontSize(11)
                            .fontColor($r('app.color.text_subtle'))
                        }
                        .layoutWeight(1)
                        .alignItems(HorizontalAlign.Start)

                        Text(this.memberDelayLabel(member))
                          .fontSize(12)
                          .fontColor($r('app.color.text_secondary'))
                          .margin({ right: 8 })

                        if (group.selectable && isControlEnabled(this.coreDescriptor, 'nodeSelection')) {
                          Button(group.selected === member.id ? '已选' : '选择')
                            .id(`node-${gIdx}-${mIdx}`)
                            .fontSize(11)
                            .enabled(!this.nodesBusy && !this.nodesProbeBusy && group.selected !== member.id)
                            .accessibilityText(`选择节点 ${member.id}`)
                            .onClick(() => this.runNodes(() => this.selectGroupNode(group.id, member.id)))
                        }
                      }
                      .width('100%')
                      .padding(10)
                      .backgroundColor(group.selected === member.id ?
                        $r('app.color.selected_bg') : $r('app.color.subtle_bg'))
                      .borderRadius(10)
                    }, (member: GroupMember): string =>
                      `${group.id}:${member.id}:${group.selected === member.id}:${this.memberDelayLabel(member)}`)
                  }
                  .width('100%')
                  .padding(12)
                  .backgroundColor($r('app.color.card_bg'))
                  .borderRadius(14)
                  .alignItems(HorizontalAlign.Start)
                }, (group: NodeGroup): string =>
                  `${group.id}:${group.selected}:${group.members.length}:${this.nodesStatusText}`)
              }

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
            }
            .width('100%')
            .padding(16)
          }
          .height('100%')
          .width('100%')
        }
        .tabBar('节点')

        TabContent() {
          Scroll() {
            Column({ space: 12 }) {
              Text('日志与关于')
                .fontSize(20)
                .fontWeight(FontWeight.Bold)
                .fontColor($r('app.color.text_primary'))
                .width('100%')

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
        .tabBar('日志与关于')
      }
      .barMode(BarMode.Fixed)
      .onChange((index: number): void => {
        this.onTabChanged(index);
      })
      .layoutWeight(1)
      .width('100%')
    }
    .height('100%')
    .width('100%')
    .backgroundColor($r('app.color.page_bg'))
  }
}
