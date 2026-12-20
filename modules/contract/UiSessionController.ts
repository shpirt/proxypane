import { tr } from './Localization';
/** Single-owner session operation guards and online/selected profile identity separation. */

import { ProcessEventKind } from './ProcessHistory';
import { SESSION_START_TIMEOUT_MS } from './Session';
import { ServiceSnapshot, SubscribeArgs, TrafficSnapshot } from './ControlProtocol';
import { ConnectionStatus, StopResult } from './ControlSessionClient';
import { CoreDescriptor } from './CoreDescriptor';
import { PolicySwitch, PolicySwitchPorts, PolicySwitchResult, PolicySwitchState } from './PolicySwitch';
import {
  AppProxyMode, DnsStrategy, ProfileRoutingCapabilities, RoutingMode, sameAppProxyPolicy, SessionPolicy
} from './RoutingPolicy';
import {
  canCancelConnection, canStartConnection, canStopConnection, userErrorKey, formatByteCount, formatByteRate,
  formatDuration
} from './UiFormat';

export interface SessionBusyFlags {
  connectBusy: boolean;
  stopBusy: boolean;
  switchingPolicy: boolean;
}

export interface OnlineSelectionIdentity {
  profileId: string;
  operationId: string;
}

export interface OnlineNodeSelectionOptions {
  groupId: string;
  nodeId: string;
  captured: OnlineSelectionIdentity;
  getCurrent: () => OnlineSelectionIdentity;
  selectNode: (groupId: string, nodeId: string) => Promise<void>;
  persist: (profileId: string, groupId: string, nodeId: string) => Promise<boolean | void>;
  onApplied?: (captured: OnlineSelectionIdentity, persistedOk: boolean) => Promise<void>;
}

export class SessionOperationExecutor {
  private readonly getFlags: () => SessionBusyFlags;
  private readonly setConnectBusy: (busy: boolean) => void;
  private readonly setStopBusy: (busy: boolean) => void;

  constructor(
    getFlags: () => SessionBusyFlags,
    setConnectBusy: (busy: boolean) => void,
    setStopBusy: (busy: boolean) => void
  ) {
    this.getFlags = getFlags;
    this.setConnectBusy = setConnectBusy;
    this.setStopBusy = setStopBusy;
  }

  async runConnect(action: () => Promise<boolean>): Promise<boolean> {
    const flags = this.getFlags();
    if (flags.connectBusy || flags.stopBusy || flags.switchingPolicy) {
      return false;
    }
    this.setConnectBusy(true);
    try {
      return await action();
    } finally {
      this.setConnectBusy(false);
    }
  }

  async runDisconnect(action: () => Promise<boolean>): Promise<boolean> {
    const flags = this.getFlags();
    if (flags.stopBusy || flags.switchingPolicy) {
      return false;
    }
    this.setStopBusy(true);
    try {
      return await action();
    } finally {
      this.setStopBusy(false);
    }
  }

  /** Owns the single busy guard across disconnect -> settle -> connect so reconnect never blocks itself. */
  async runReconnect(
    disconnect: () => Promise<boolean>,
    settle: () => Promise<void>,
    connect: () => Promise<boolean>
  ): Promise<boolean> {
    const flags = this.getFlags();
    if (flags.connectBusy || flags.stopBusy || flags.switchingPolicy) {
      return false;
    }
    this.setConnectBusy(true);
    try {
      const stopped = await disconnect();
      if (!stopped) {
        return false;
      }
      await settle();
      return await connect();
    } finally {
      this.setConnectBusy(false);
    }
  }
}

export function canPersistOnlineSelection(
  captured: OnlineSelectionIdentity,
  current: OnlineSelectionIdentity
): boolean {
  return captured.profileId.length > 0 &&
    captured.profileId === current.profileId &&
    captured.operationId.length > 0 &&
    captured.operationId === current.operationId;
}

export function resolveOnlineProfileId(runningProfileId: string): string {
  return runningProfileId;
}

export async function executeOnlineNodeSelection(options: OnlineNodeSelectionOptions): Promise<boolean> {
  await options.selectNode(options.groupId, options.nodeId);
  if (!canPersistOnlineSelection(options.captured, options.getCurrent())) {
    return false;
  }
  let persistedOk = true;
  try {
    const res = await options.persist(options.captured.profileId, options.groupId, options.nodeId);
    if (res === false) {
      persistedOk = false;
    }
  } catch (_error) {
    persistedOk = false;
  }
  if (options.onApplied !== undefined) {
    await options.onApplied(options.captured, persistedOk);
  }
  return true;
}

export interface UiSessionState {
  connectionStatus: ConnectionStatus;
  snapshotView: ServiceSnapshot | undefined;
  connectBusy: boolean;
  stopBusy: boolean;
  launchingService: boolean;
  switchingPolicy: boolean;
  policyRestarting: boolean;
  runningProfileId: string;
  runningProfileRef: string;
  runningProfileRouting: ProfileRoutingCapabilities | undefined;
  selectedProfileId: string;
  selectedProfileRouting: ProfileRoutingCapabilities | undefined;
  routingMode: RoutingMode;
  dnsStrategy: DnsStrategy;
  globalOutbound: string;
  appProxyMode: AppProxyMode;
  appProxyBundles: string[];
  userErrorText: string;
  homeErrorKind: string;
  serviceEndedAbnormal: boolean;
  uptimeText: string;
  trafficAvailable: boolean;
  rxTotalText: string;
  txTotalText: string;
  rxRateText: string;
  txRateText: string;
  trafficText: string;
  serviceText: string;
}

function usesProfileSelector(routing: ProfileRoutingCapabilities | undefined): boolean {
  return routing !== undefined && !routing.globalSelectorInternal && routing.globalSelectorTag.length > 0;
}

export function resolvePolicyForRouting(
  base: SessionPolicy,
  routing: ProfileRoutingCapabilities | undefined
): SessionPolicy {
  if (routing === undefined) {
    return base;
  }
  let routingMode: RoutingMode = base.routingMode;
  let globalOutbound: string = base.globalOutbound;
  if (routingMode === 'global') {
    if (!routing.globalSupported) {
      routingMode = 'rule';
      globalOutbound = '';
    } else if (globalOutbound.length === 0 || routing.globalCandidates.indexOf(globalOutbound) < 0) {
      if (usesProfileSelector(routing) && routing.defaultGlobalOutbound.length > 0) {
        // Let the native selector restore its own cache before its static default.
        globalOutbound = '';
      } else if (routing.defaultGlobalOutbound.length > 0) {
        globalOutbound = routing.defaultGlobalOutbound;
      } else {
        routingMode = 'rule';
        globalOutbound = '';
      }
    }
  } else if (routingMode === 'direct') {
    globalOutbound = '';
    if (!routing.directSupported) {
      routingMode = 'rule';
    }
  } else {
    globalOutbound = '';
  }
  return {
    routingMode: routingMode,
    dnsStrategy: base.dnsStrategy,
    globalOutbound: globalOutbound,
    appProxyMode: base.appProxyMode ?? 'profile',
    appProxyBundles: (base.appProxyBundles ?? []).slice()
  };
}

export interface UiSessionClientLike {
  isConnected(): boolean;
  getConnectionStatus(): ConnectionStatus;
  getCurrentEpoch?(): string;
  attach(endpoint: string, revision: string): Promise<ServiceSnapshot | undefined>;
  verifyConnection?(): Promise<ServiceSnapshot | undefined>;
  cancelConnectRetry(): void;
  connectWithRetry(endpoint: string, revision: string, deadlineMs: number): Promise<void>;
  subscribe(args: SubscribeArgs): Promise<void>;
  start(operationId: string, profileRef: string, policy: SessionPolicy): Promise<ServiceSnapshot>;
  reload?(operationId: string, profileRef: string, policy: SessionPolicy): Promise<ServiceSnapshot>;
  stop(endpoint: string, revision: string): Promise<StopResult>;
  selectNode(groupId: string, nodeId: string): Promise<ServiceSnapshot>;
  setMode(mode: RoutingMode): Promise<void>;
}

export interface UiSessionStartError {
  code?: number;
  message?: string;
}

export interface UiSessionPorts {
  coreDescriptor: CoreDescriptor;
  client: UiSessionClientLike;
  getEndpoint: () => string;
  getRevision: () => string;
  getSelectedProfileRef: () => string;
  startVpnExtension: (attempt: number) => Promise<void>;
  validateProfilePolicy: (policy: SessionPolicy, ref: string) => Promise<string>;
  persistPolicy: (policy: SessionPolicy) => Promise<boolean | void>;
  persistNodeSelection: (profileId: string, groupId: string, nodeId: string) => Promise<boolean | void>;
  generateOperationId: () => string;
  delay: (ms: number) => Promise<void>;
  onStateChange: (state: UiSessionState) => void;
  onShow: (kind: string, text: string) => void;
  onNotificationSync: () => void;
  onNotificationReconcileStartup: () => void;
  onResetLogs: () => void;
  onProcessEvent: (attempt: number, kind: ProcessEventKind, epoch?: string) => void;
  onAutoLogSync: (shouldRun: boolean) => void;
  onRoutingRead?: (state: 'loading' | 'error') => void;
  onNodesRefresh: (ifEmptyOnly: boolean) => void;
  reflectOfflineSelection: (groupId: string, nodeId: string) => void;
  takeOverSelection: (groupId: string) => Promise<boolean> | undefined;
  onNodesClear: () => void;
  onReplaySavedNodes: (opId: string, profileId: string, profileRef: string, epoch: string,
    policySelector: string) => void;
  onRequestGlobalExitSheet: () => void;
  loadProfileRouting?: (ref: string) => Promise<ProfileRoutingCapabilities | undefined>;
  resolveProfileRouting?: (profileId: string, profileRef: string) => ProfileRoutingCapabilities | undefined;
  isProfileOperationBusy?: () => boolean;
  connectDeadlineMs?: number;
  reconnectSettleMs?: number;
  stopRetryDelayMs?: number;
  foregroundSilentMs?: number;
}

export function describeServiceSnapshot(snapshot: ServiceSnapshot | undefined): string {
  if (snapshot === undefined) {
    return 'no snapshot';
  }
  const reason = snapshot.reason.length > 0 ? ` reason=${snapshot.reason}` : '';
  return `${snapshot.phase} ${snapshot.session.state} error=${snapshot.session.error}${reason}`;
}

export class UiSessionCoordinator {
  private readonly ports: UiSessionPorts;
  private readonly policySwitch: PolicySwitch = new PolicySwitch();
  private readonly executor: SessionOperationExecutor;
  private readonly connectDeadlineMs: number;
  private readonly reconnectSettleMs: number;
  private readonly stopRetryDelayMs: number;
  private readonly foregroundSilentMs: number;

  private connectionStatus: ConnectionStatus = 'disconnected';
  private foregroundVisible: boolean = false;
  private silentTimer: number | undefined = undefined;
  private snapshotView: ServiceSnapshot | undefined = undefined;
  private lastSnapshot: ServiceSnapshot | undefined = undefined;
  private connectBusy: boolean = false;
  private stopBusy: boolean = false;
  private launchingService: boolean = false;
  private switchingPolicy: boolean = false;
  private reservedSelector: string = '';
  private policyOpInFlight: boolean = false;
  private profileReloadInFlight: boolean = false;
  private runningProfileId: string = '';
  private runningProfileRef: string = '';
  private pendingRouting: Promise<ProfileRoutingCapabilities | undefined> | undefined = undefined;
  private runningProfileRouting: ProfileRoutingCapabilities | undefined = undefined;
  private selectedProfileId: string = '';
  private selectedSavedMember: string = '';
  private selectedProfileRouting: ProfileRoutingCapabilities | undefined = undefined;
  private routingMode: RoutingMode = 'rule';
  private dnsStrategy: DnsStrategy = 'profile';
  private globalOutbound: string = '';
  private appProxyMode: AppProxyMode = 'profile';
  private appProxyBundles: string[] = [];
  private activeSessionPolicy: SessionPolicy | undefined = undefined;
  private errorKey: string = '';

  private get userErrorText(): string {
    return this.errorKey ? tr(this.errorKey) : '';
  }
  private homeErrorKind: string = '';
  private serviceEndedAbnormal: boolean = false;
  private uptimeText: string = '00:00:00';
  private trafficAvailable: boolean = false;
  private rxTotalText: string = '—';
  private txTotalText: string = '—';
  private rxRateText: string = '—';
  private txRateText: string = '—';
  private trafficText: string = 'Traffic: idle';
  private serviceText: string = 'Service: disconnected';
  private appliedNodeReplayOp: string = '';
  private pendingStop: Promise<boolean> | undefined = undefined;
  private stopRequestedByUser: boolean = false;
  private connectAttemptGen: number = 0;
  private lastAuthDeniedAttempt: number = 0;
  // Operation identifiers stay in memory. Attempt 0 means there is no proven association.
  private historyAttempt: number = 0;
  private historyOperation: string = '';
  private attachedEpoch: string = '';
  private historyConnected: boolean = false;
  private needsSubscribeOnConnect: boolean = false;
  private disposed: boolean = false;

  constructor(ports: UiSessionPorts) {
    this.ports = ports;
    this.connectDeadlineMs = ports.connectDeadlineMs ?? 15000;
    this.reconnectSettleMs = ports.reconnectSettleMs ?? 400;
    this.stopRetryDelayMs = ports.stopRetryDelayMs ?? 150;
    this.foregroundSilentMs = ports.foregroundSilentMs ?? 4000;
    this.executor = new SessionOperationExecutor(
      (): SessionBusyFlags => ({
        // A policy write excludes start/reconnect. Stop may preempt it until
        // the controlled restart owns the session. Late replies check sameSession.
        connectBusy: this.connectBusy || this.profileReloadInFlight || this.policyOpInFlight,
        stopBusy: this.stopBusy,
        switchingPolicy: this.switchingPolicy
      }),
      (busy: boolean): void => {
        this.connectBusy = busy;
        if (!busy) this.armSilentTimer();
        this.emit();
      },
      (busy: boolean): void => {
        this.stopBusy = busy;
        if (!busy) this.armSilentTimer();
        this.emit();
      }
    );
  }

  snapshot(): UiSessionState {
    return {
      connectionStatus: this.connectionStatus,
      snapshotView: this.snapshotView,
      connectBusy: this.connectBusy || this.profileReloadInFlight,
      stopBusy: this.stopBusy,
      launchingService: this.launchingService,
      switchingPolicy: this.switchingPolicy || this.policyOpInFlight,
      policyRestarting: this.switchingPolicy,
      runningProfileId: this.runningProfileId,
      runningProfileRef: this.runningProfileRef,
      runningProfileRouting: this.runningProfileRouting,
      selectedProfileId: this.selectedProfileId,
      selectedProfileRouting: this.selectedProfileRouting,
      routingMode: this.routingMode,
      dnsStrategy: this.dnsStrategy,
      // A profile default is a preview, not an instruction to overwrite the core cache.
      globalOutbound: this.globalOutbound || (!this.isVpnSessionActive() && usesProfileSelector(this.selectedProfileRouting)
        ? this.selectedProfileRouting?.defaultGlobalOutbound ?? '' : ''),
      appProxyMode: this.appProxyMode,
      appProxyBundles: this.appProxyBundles.slice(),
      userErrorText: this.userErrorText,
      homeErrorKind: this.homeErrorKind,
      serviceEndedAbnormal: this.serviceEndedAbnormal,
      uptimeText: this.uptimeText,
      trafficAvailable: this.trafficAvailable,
      rxTotalText: this.rxTotalText,
      txTotalText: this.txTotalText,
      rxRateText: this.rxRateText,
      txRateText: this.txRateText,
      trafficText: this.trafficText,
      serviceText: this.serviceText
    };
  }

  private emit(): void {
    if (this.disposed) {
      return;
    }
    this.ports.onStateChange(this.snapshot());
  }

  private setServiceShow(text: string): void {
    if (this.disposed) {
      return;
    }
    this.serviceText = text;
    this.ports.onShow('service', text);
    this.emit();
  }

  private clearTrafficCounters(trafficText?: string): void {
    this.trafficAvailable = false;
    this.rxTotalText = '—';
    this.txTotalText = '—';
    this.rxRateText = '—';
    this.txRateText = '—';
    if (trafficText !== undefined) {
      this.trafficText = trafficText;
    }
  }

  getOperationId(): string {
    return this.snapshotView?.session.operationId ?? '';
  }

  getLastSnapshot(): ServiceSnapshot | undefined {
    return this.lastSnapshot;
  }

  getSelectedProfileId(): string {
    return this.selectedProfileId;
  }

  getRunningProfileId(): string {
    return this.runningProfileId;
  }

  getRunningProfileRef(): string {
    return this.runningProfileRef;
  }

  getEpoch(): string {
    return this.ports.client.getCurrentEpoch !== undefined ? this.ports.client.getCurrentEpoch() : '';
  }

  getSelectedRouting(): ProfileRoutingCapabilities | undefined {
    return this.selectedProfileRouting;
  }

  activeProfileRouting(): ProfileRoutingCapabilities | undefined {
    if (this.isVpnSessionActive() && this.runningProfileRef.length > 0) {
      return this.runningProfileRouting;
    }
    return this.selectedProfileRouting;
  }

  isSessionConnected(): boolean {
    return this.connectionStatus === 'connected' && this.snapshotView?.phase === 'session' &&
      this.snapshotView?.session.state === 'Connected';
  }

  hasExistingVpnSession(): boolean {
    if (this.connectBusy || this.stopBusy || this.launchingService) {
      return true;
    }
    const status = this.ports.client.getConnectionStatus();
    if (status === 'service_ended') {
      return false;
    }
    if (this.ports.client.isConnected() || status === 'connecting' || status === 'syncing') {
      return true;
    }
    const snap = this.lastSnapshot;
    return snap !== undefined && snap.phase !== 'ending' && snap.session.state !== 'Idle';
  }

  isVpnSessionActive(): boolean {
    return this.switchingPolicy || this.hasExistingVpnSession();
  }

  effectiveStatus(): ConnectionStatus {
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

  currentPolicy(): SessionPolicy {
    return {
      routingMode: this.routingMode,
      dnsStrategy: this.dnsStrategy,
      globalOutbound: this.routingMode === 'global' ? this.globalOutbound : '',
      appProxyMode: this.appProxyMode,
      appProxyBundles: this.appProxyBundles.slice()
    };
  }

  private isProfileBusy(): boolean {
    return this.ports.isProfileOperationBusy !== undefined && this.ports.isProfileOperationBusy();
  }

  canStartUi(hasSelectedProfile: boolean, coreLinked: boolean): boolean {
    return !this.policyOpInFlight && this.showStartEnabled(hasSelectedProfile, coreLinked);
  }

  // A short policy write blocks commands without changing the visible VPN state.
  showStartEnabled(hasSelectedProfile: boolean, coreLinked: boolean): boolean {
    return !this.connectBusy && !this.stopBusy && !this.switchingPolicy &&
      !this.profileReloadInFlight && !this.isProfileBusy() &&
      canStartConnection(this.effectiveStatus(), this.snapshotView, hasSelectedProfile, coreLinked);
  }

  canCancelUi(): boolean {
    return !this.switchingPolicy && !this.policyOpInFlight &&
      canCancelConnection(this.effectiveStatus(), this.snapshotView);
  }

  canStopUi(): boolean {
    return !this.stopBusy && !this.switchingPolicy &&
      canStopConnection(this.effectiveStatus(), this.snapshotView);
  }

  applyLoadedPolicy(policy: SessionPolicy): void {
    if (!this.switchingPolicy && !this.policyOpInFlight && !this.profileReloadInFlight &&
      !this.launchingService && !this.ports.client.isConnected() &&
      this.lastSnapshot === undefined) {
      this.routingMode = policy.routingMode;
      this.dnsStrategy = policy.dnsStrategy;
      this.globalOutbound = policy.globalOutbound;
      this.appProxyMode = policy.appProxyMode ?? 'profile';
      this.appProxyBundles = (policy.appProxyBundles ?? []).slice();
      this.emit();
    }
  }

  setSelectedProfile(profileId: string, routing: ProfileRoutingCapabilities | undefined, savedMember: string = ''): void {
    const changedProfile = this.selectedProfileId.length > 0 && this.selectedProfileId !== profileId;
    this.selectedSavedMember = routing && usesProfileSelector(routing) &&
      routing.globalCandidates.indexOf(savedMember) >= 0 ? savedMember : '';
    this.selectedProfileId = profileId;
    this.selectedProfileRouting = routing;
    if (routing !== undefined) {
      if (this.isVpnSessionActive() && this.runningProfileId === profileId &&
        this.runningProfileRef === this.ports.getSelectedProfileRef() && this.runningProfileRouting === undefined) {
        this.runningProfileRouting = routing;
        this.syncConnectedNodes(false);
      }
      if (!this.isVpnSessionActive()) {
        if (usesProfileSelector(routing)) {
          this.globalOutbound = this.selectedSavedMember;
        } else if (changedProfile || this.globalOutbound.length === 0 ||
          routing.globalCandidates.indexOf(this.globalOutbound) < 0) {
          this.globalOutbound = routing.defaultGlobalOutbound;
        }
        if (this.routingMode === 'global' && (!routing.globalSupported ||
          (!this.globalOutbound && !routing.defaultGlobalOutbound))) {
          this.routingMode = 'rule';
        }
        if (this.routingMode === 'direct' && !routing.directSupported) {
          this.routingMode = 'rule';
        }
      }
    } else if (!this.isVpnSessionActive()) {
      this.globalOutbound = '';
      if (this.routingMode === 'global') {
        this.routingMode = 'rule';
      }
    }
    this.emit();
  }

  onGlobalOutboundSelected(nodeId: string, online: boolean): void {
    this.globalOutbound = nodeId;
    if (online && this.activeSessionPolicy !== undefined && this.activeSessionPolicy.routingMode === 'global') {
      this.activeSessionPolicy = {
        routingMode: this.activeSessionPolicy.routingMode,
        dnsStrategy: this.activeSessionPolicy.dnsStrategy,
        globalOutbound: nodeId,
        appProxyMode: this.activeSessionPolicy.appProxyMode ?? 'profile',
        appProxyBundles: (this.activeSessionPolicy.appProxyBundles ?? []).slice()
      };
    }
    this.emit();
  }

  resetReplayOp(): void {
    this.appliedNodeReplayOp = '';
  }

  private trackSnapshot(snapshot: ServiceSnapshot): void {
    // Passive attachment must not change historyOperation, which also gates node replay.
    if (this.historyAttempt === 0 && snapshot.phase === 'session' && snapshot.session.state === 'Connected') {
      const epoch = this.getEpoch();
      if (epoch && epoch !== this.attachedEpoch) {
        this.attachedEpoch = epoch;
        this.ports.onProcessEvent(0, 'attached', epoch);
      }
    }
    if (this.historyOperation.length === 0 || snapshot.session.operationId !== this.historyOperation ||
      this.stopRequestedByUser || this.historyConnected) {
      return;
    }
    if (snapshot.phase === 'session' && snapshot.session.state === 'Connected' && snapshot.session.error === 'none') {
      this.historyConnected = true;
      this.ports.onProcessEvent(this.historyAttempt, 'connected');
    } else if (snapshot.session.error !== 'none') {
      this.ports.onProcessEvent(this.historyAttempt, snapshot.reason === 'vpn_conflict' ? 'conflict' : 'failed');
      this.historyOperation = '';
    }
  }

  handleAuthResult(attempt: number, granted: boolean): void {
    if (this.disposed) {
      return;
    }
    if (attempt !== this.historyAttempt || attempt === 0 || this.historyConnected ||
      this.lastAuthDeniedAttempt === attempt) {
      return;
    }
    // A late grant still requires cleanup, but neither callback can supersede the stop outcome.
    if (!this.stopRequestedByUser) {
      this.ports.onProcessEvent(attempt, granted ? 'granted' : 'denied');
    }
    if (!granted) {
      this.lastAuthDeniedAttempt = attempt;
      if (!this.stopRequestedByUser && attempt === this.connectAttemptGen) {
        this.homeErrorKind = 'auth_denied';
        this.errorKey = userErrorKey('auth_denied');
        this.connectAttemptGen++;
        this.launchingService = false;
        this.ports.client.cancelConnectRetry();
        this.setServiceShow('Service: authorization denied');
        this.ports.onNotificationSync();
      }
      return;
    }
    if (this.isConnectCancelled(attempt)) {
      const rev = this.ports.getRevision();
      if (rev.length > 0) {
        this.ports.client.stop(this.ports.getEndpoint(), rev).catch((): void => {});
      }
    }
  }

  observeStatus(status: ConnectionStatus, detail?: string): void {
    if (this.disposed) {
      return;
    }
    if ((this.historyConnected || this.attachedEpoch) && !this.stopRequestedByUser) {
      if (status === 'syncing' && this.connectionStatus === 'connected') {
        this.ports.onProcessEvent(this.historyAttempt, 'lost', this.attachedEpoch);
      } else if (status === 'connected' && this.connectionStatus === 'syncing') {
        this.ports.onProcessEvent(this.historyAttempt, 'restored', this.attachedEpoch);
      }
    }
    this.connectionStatus = status;
    if (status === 'syncing' || status === 'disconnected' || status === 'service_ended') {
      this.policySwitch.interrupt();
    }
    if (status === 'connected') {
      if (this.needsSubscribeOnConnect && !this.stopRequestedByUser) {
        this.needsSubscribeOnConnect = false;
        this.ports.client.subscribe({ state: true, traffic: true }).catch((): void => {});
      }
      if (this.snapshotView?.session.state === 'Connected') {
        this.ports.onAutoLogSync(true);
        this.syncConnectedNodes(false);
        this.armSilentTimer();
      }
    } else {
      this.clearSilentTimer();
      this.ports.onAutoLogSync(false);
      this.clearTrafficCounters();
      if (status !== 'syncing') {
        this.ports.onNodesClear();
      }
    }
    if (status === 'syncing') {
      this.setServiceShow(
        `Service: syncing (${detail ?? 'reconnecting'}); last ${describeServiceSnapshot(this.lastSnapshot)}`
      );
    } else {
      this.emit();
    }
    this.ports.onNotificationSync();
  }

  observeSnapshot(snapshot: ServiceSnapshot): void {
    if (this.disposed) {
      return;
    }
    this.trackSnapshot(snapshot);
    this.policySwitch.observe(snapshot);
    const previousTarget = this.lastSnapshot?.policy?.globalOutbound;
    const sameOperation = this.lastSnapshot?.session.operationId === snapshot.session.operationId &&
      this.lastSnapshot?.profileRef === snapshot.profileRef;
    if (!sameOperation) this.pendingRouting = undefined;
    if (!sameOperation && this.lastSnapshot?.session.state === 'Connected' && snapshot.session.state === 'Connected') {
      this.ports.onNodesClear();
    }
    const prev = describeServiceSnapshot(this.lastSnapshot);
    this.lastSnapshot = snapshot;
    this.snapshotView = snapshot;
    if (snapshot.session.state === 'Connected' && snapshot.session.error === 'none') {
      this.errorKey = '';
      this.homeErrorKind = '';
      this.serviceEndedAbnormal = false;
      if (snapshot.profileRef !== undefined && snapshot.profileRef.length > 0) {
        const nextRef = snapshot.profileRef;
        const colonIdx = nextRef.indexOf(':');
        const nextProfileId = colonIdx > 0 ? nextRef.slice(0, colonIdx) : nextRef;
        const profileChanged = nextProfileId !== this.runningProfileId || nextRef !== this.runningProfileRef;
        this.runningProfileRef = nextRef;
        this.runningProfileId = nextProfileId;
        if (nextProfileId === this.selectedProfileId && nextRef === this.ports.getSelectedProfileRef() &&
          this.selectedProfileRouting !== undefined) {
          this.runningProfileRouting = this.selectedProfileRouting;
        } else if (profileChanged || this.runningProfileRouting === undefined) {
          this.runningProfileRouting = this.ports.resolveProfileRouting?.(nextProfileId, nextRef);
        }
      }
      if (snapshot.policy !== undefined) {
        this.activeSessionPolicy = {
          routingMode: snapshot.policy.routingMode,
          dnsStrategy: snapshot.policy.dnsStrategy,
          globalOutbound: snapshot.policy.globalOutbound,
          appProxyMode: snapshot.policy.appProxyMode ?? 'profile',
          appProxyBundles: (snapshot.policy.appProxyBundles ?? []).slice()
        };
        this.routingMode = snapshot.policy.routingMode;
        this.dnsStrategy = snapshot.policy.dnsStrategy;
        // A mode-only snapshot may have no outbound. The running selector still has a member.
        if (!sameOperation || !usesProfileSelector(this.runningProfileRouting) ||
          (snapshot.policy.globalOutbound.length > 0 && snapshot.policy.globalOutbound !== previousTarget)) {
          this.globalOutbound = snapshot.policy.globalOutbound;
        }
        this.appProxyMode = snapshot.policy.appProxyMode ?? 'profile';
        this.appProxyBundles = (snapshot.policy.appProxyBundles ?? []).slice();
      }
    } else if (snapshot.reason === 'vpn_conflict') {
      this.homeErrorKind = 'vpn_conflict';
      this.errorKey = userErrorKey('vpn_conflict');
    } else if (snapshot.reason.length > 0) {
      this.errorKey = userErrorKey(snapshot.reason);
    } else if (snapshot.session.error !== 'none') {
      this.errorKey = userErrorKey(snapshot.session.error);
    }
    if (snapshot.session.state !== 'Connected') {
      this.clearSilentTimer();
      this.ports.onAutoLogSync(false);
      this.clearTrafficCounters();
      this.ports.onNodesClear();
    } else {
      this.ports.onAutoLogSync(true);
      this.syncConnectedNodes(sameOperation);
      if (this.connectionStatus === 'connected') this.armSilentTimer();
    }
    const next = describeServiceSnapshot(snapshot);
    if (next !== prev) {
      this.setServiceShow(`Service: ${next}`);
    } else {
      this.emit();
    }
    this.ports.onNotificationSync();
  }

  retryRunningRouting(): void {
    if (!this.disposed && this.ports.loadProfileRouting && this.runningProfileRef && !this.runningProfileRouting) {
      this.syncConnectedNodes(false);
    }
  }

  private syncConnectedNodes(ifEmptyOnly: boolean): void {
    const snapshot = this.snapshotView;
    if (!snapshot || !this.isSessionConnected()) return;
    const ref = this.runningProfileRef;
    if (ref && !this.runningProfileRouting && this.ports.loadProfileRouting) {
      // The extension can still own a revision absent from the current selection cache.
      if (this.pendingRouting) return;
      const request = this.ports.loadProfileRouting(ref);
      this.pendingRouting = request;
      this.ports.onRoutingRead?.('loading');
      const finish = (routing: ProfileRoutingCapabilities | undefined): void => {
        if (this.pendingRouting !== request) return;
        this.pendingRouting = undefined;
        if (this.disposed || this.runningProfileRef !== ref || this.runningProfileRouting ||
          !this.isSessionConnected()) return;
        if (routing) {
          this.runningProfileRouting = routing;
          if (this.errorKey === userErrorKey('store_error')) this.errorKey = '';
          this.syncConnectedNodes(false);
        } else {
          this.errorKey = userErrorKey('store_error');
          this.ports.onRoutingRead?.('error');
        }
        this.emit();
      };
      request.then(finish, (): void => finish(undefined));
      return;
    }
    this.ports.onNodesRefresh(ifEmptyOnly);
    if (snapshot.session.operationId.length > 0 && snapshot.session.operationId !== this.appliedNodeReplayOp) {
      this.appliedNodeReplayOp = snapshot.session.operationId;
      // An attached selector already owns its selection. Replay offline choices
      // only for a new Rule/Direct session started by this controller.
      const attachingSelector = usesProfileSelector(this.runningProfileRouting) &&
        this.historyOperation !== snapshot.session.operationId;
      const policySelector = snapshot.policy?.routingMode === 'global' || attachingSelector ?
        (this.runningProfileRouting?.globalSelectorTag ?? '') : '';
      this.ports.onReplaySavedNodes(
        snapshot.session.operationId,
        this.runningProfileId,
        this.runningProfileRef,
        this.getEpoch(),
        policySelector
      );
    }
  }

  observeTraffic(traffic: TrafficSnapshot): void {
    if (this.disposed) {
      return;
    }
    this.armSilentTimer();
    this.uptimeText = formatDuration(traffic.uptimeMs);
    this.trafficAvailable = traffic.available;
    if (!traffic.available) {
      this.clearTrafficCounters(`Traffic: unavailable (uptime ${Math.floor(traffic.uptimeMs / 1000)}s)`);
      this.emit();
      return;
    }
    this.rxTotalText = formatByteCount(traffic.rxBytes);
    this.txTotalText = formatByteCount(traffic.txBytes);
    this.rxRateText = formatByteRate(traffic.rxRateBps);
    this.txRateText = formatByteRate(traffic.txRateBps);
    this.trafficText = `Traffic: rx=${traffic.rxBytes}B (${traffic.rxRateBps} B/s) ` +
      `tx=${traffic.txBytes}B (${traffic.txRateBps} B/s) uptime=${Math.floor(traffic.uptimeMs / 1000)}s`;
    this.emit();
  }

  private selectedProfilePolicy(policy: SessionPolicy = this.currentPolicy()): SessionPolicy {
    const target = this.selectedProfileRouting;
    // Tags are local to a profile. Keep live choices only for the same selector.
    if (this.runningProfileId !== this.selectedProfileId ||
      this.runningProfileRouting?.globalSelectorTag !== target?.globalSelectorTag ||
      this.runningProfileRouting?.globalSelectorInternal !== target?.globalSelectorInternal ||
      (target !== undefined && !target.globalCandidates.includes(policy.globalOutbound))) {
      policy = {
        routingMode: policy.routingMode,
        dnsStrategy: policy.dnsStrategy,
        globalOutbound: this.selectedSavedMember,
        appProxyMode: policy.appProxyMode,
        appProxyBundles: policy.appProxyBundles
      };
    }
    return resolvePolicyForRouting(policy, target);
  }

  private clearRunningProfile(): void {
    if (this.runningProfileRef.length > 0 && this.runningProfileRef !== this.ports.getSelectedProfileRef()) {
      const next = this.selectedProfilePolicy();
      this.routingMode = next.routingMode;
      this.globalOutbound = next.globalOutbound || this.selectedSavedMember;
    }
    this.activeSessionPolicy = undefined;
    this.runningProfileId = '';
    this.runningProfileRef = '';
    this.pendingRouting = undefined;
    this.runningProfileRouting = undefined;
  }

  observeServiceEnded(abnormal: boolean, lastSnapshot: ServiceSnapshot | undefined): void {
    if (this.disposed) {
      return;
    }
    this.clearSilentTimer();
    this.ports.onAutoLogSync(false);
    this.ports.onNodesClear();
    this.lastSnapshot = undefined;
    this.snapshotView = lastSnapshot !== undefined && lastSnapshot.session.error === 'cleanup_failed' ?
      lastSnapshot : undefined;
    this.connectionStatus = 'service_ended';
    this.needsSubscribeOnConnect = false;
    this.clearRunningProfile();
    this.clearTrafficCounters('Traffic: idle');
    this.uptimeText = '00:00:00';
    const endedUnexpectedly = abnormal && !this.stopRequestedByUser;
    this.serviceEndedAbnormal = endedUnexpectedly;
    if (!this.stopRequestedByUser) {
      const matched = this.historyOperation.length > 0 && this.historyOperation === lastSnapshot?.session.operationId;
      const kind: ProcessEventKind = lastSnapshot?.session.error === 'cleanup_failed' ? 'cleanup_failed' :
        (lastSnapshot?.reason === 'vpn_conflict' ? 'conflict' : (endedUnexpectedly ? 'interrupted' : 'ended'));
      this.ports.onProcessEvent(matched ? this.historyAttempt : 0, kind, this.attachedEpoch);
      this.attachedEpoch = '';
      if (matched) {
        this.historyOperation = '';
        this.historyConnected = false;
        this.historyAttempt = 0;
      }
    }
    if (lastSnapshot !== undefined && lastSnapshot.reason === 'vpn_conflict') {
      this.homeErrorKind = 'vpn_conflict';
      this.errorKey = userErrorKey('vpn_conflict');
    } else if (lastSnapshot !== undefined && lastSnapshot.reason.length > 0) {
      this.errorKey = userErrorKey(lastSnapshot.reason);
    } else if (lastSnapshot !== undefined && lastSnapshot.session.error !== 'none') {
      this.errorKey = userErrorKey(lastSnapshot.session.error);
    }
    if (abnormal) {
      this.setServiceShow(`Service: ended unexpectedly (last ${describeServiceSnapshot(lastSnapshot)})`);
    } else {
      this.setServiceShow(`Service: ended (last ${describeServiceSnapshot(lastSnapshot)})`);
    }
    this.ports.onNotificationSync();
  }

  private isConnectCancelled(attempt: number): boolean {
    return this.stopRequestedByUser || attempt !== this.connectAttemptGen;
  }

  runAttach(): void {
    if (this.disposed || this.connectBusy || this.stopBusy) {
      return;
    }
    this.connectBusy = true;
    this.emit();
    this.attachExisting().catch((): void => {
      if (this.disposed) {
        return;
      }
      this.ports.onShow('message', 'session.attach_failed');
    }).finally((): void => {
      this.connectBusy = false;
      if (this.disposed) {
        return;
      }
      this.armSilentTimer();
      this.emit();
      this.ports.onNotificationReconcileStartup();
    });
  }

  async attachExisting(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const rev = this.ports.getRevision();
    if (rev.length === 0) {
      return;
    }
    try {
      const existing = await this.ports.client.attach(this.ports.getEndpoint(), rev);
      if (this.disposed) {
        return;
      }
      if (existing !== undefined && existing.phase !== 'ending') {
        this.needsSubscribeOnConnect = false;
        await this.ports.client.subscribe({ state: true, traffic: true });
        if (this.disposed) {
          return;
        }
      } else {
        this.needsSubscribeOnConnect = false;
      }
    } catch (error) {
      if (this.disposed) {
        return;
      }
      if (this.ports.client.getConnectionStatus() === 'syncing') {
        this.needsSubscribeOnConnect = true;
      }
      throw error as Error;
    }
  }

  private clearSilentTimer(): void {
    if (this.silentTimer !== undefined) {
      clearTimeout(this.silentTimer);
      this.silentTimer = undefined;
    }
  }

  private armSilentTimer(): void {
    this.clearSilentTimer();
    if (this.disposed || !this.foregroundVisible || this.foregroundSilentMs <= 0 ||
      this.connectionStatus !== 'connected' ||
      this.snapshotView?.phase !== 'session' || this.snapshotView?.session.state !== 'Connected' ||
      this.connectBusy || this.stopBusy || this.switchingPolicy ||
      this.policyOpInFlight || this.profileReloadInFlight || this.launchingService) {
      return;
    }
    this.silentTimer = setTimeout((): void => {
      this.silentTimer = undefined;
      if (this.foregroundVisible && this.connectionStatus === 'connected' &&
        this.snapshotView?.phase === 'session' && this.snapshotView?.session.state === 'Connected') {
        this.probeActiveConnection();
      }
    }, this.foregroundSilentMs);
  }

  private probeActiveConnection(): void {
    if (this.disposed || this.connectBusy || this.stopBusy || this.switchingPolicy ||
      this.policyOpInFlight || this.profileReloadInFlight || this.launchingService) {
      return;
    }
    if (!this.ports.client.isConnected() && this.connectionStatus !== 'syncing' && !this.hasExistingVpnSession()) {
      return;
    }
    const rev = this.ports.getRevision();
    if (rev.length === 0) {
      return;
    }
    if (typeof this.ports.client.verifyConnection === 'function' &&
      (this.ports.client.isConnected() || this.connectionStatus === 'syncing')) {
      this.ports.client.verifyConnection().catch((): void => {});
      return;
    }
    this.attachExisting().catch((): void => {});
  }

  /** Re-verifies an active or syncing session when returning to foreground and arms silent-disconnect detection. */
  syncOnForeground(): void {
    if (this.disposed) {
      return;
    }
    this.foregroundVisible = true;
    this.probeActiveConnection();
    this.armSilentTimer();
  }

  /** Pauses foreground silent-disconnect detection when leaving foreground so background incurs zero wakeups. */
  pauseForegroundSync(): void {
    this.foregroundVisible = false;
    this.clearSilentTimer();
  }

  dispose(): void {
    this.disposed = true;
    this.pauseForegroundSync();
    this.policySwitch.interrupt();
  }

  runConnect(policy: SessionPolicy = this.currentPolicy()): void {
    if (this.disposed) {
      return;
    }
    this.executor.runConnect((): Promise<boolean> => this.connectVpn(policy)).catch((error: Error): void => {
      if (this.disposed) {
        return;
      }
      if (this.stopRequestedByUser) {
        this.ports.onShow('message', 'Connection cancelled');
        return;
      }
      this.errorKey = userErrorKey(error?.message ?? 'start_failed');
      this.emit();
      this.ports.onShow('message', 'session.connect_failed');
    });
  }

  runReconnect(): void {
    if (this.disposed) {
      return;
    }
    if (this.isSessionConnected() && this.ports.client.isConnected() &&
      typeof this.ports.client.reload === 'function') {
      this.runReloadSelectedProfile();
      return;
    }
    const profileRef = this.ports.getSelectedProfileRef();
    let generation = this.connectAttemptGen;
    this.executor.runReconnect(
      (): Promise<boolean> => {
        const stop = this.disconnectVpn();
        generation = this.connectAttemptGen;
        return stop;
      },
      (): Promise<void> => this.ports.delay(this.reconnectSettleMs),
      (): Promise<boolean> => this.resumeAfterStop(generation, profileRef, this.currentPolicy())
    ).catch((error: Error): void => {
      if (this.disposed) {
        return;
      }
      if (this.stopRequestedByUser) {
        this.ports.onShow('message', 'Connection cancelled');
        return;
      }
      this.errorKey = userErrorKey(error?.message ?? 'start_failed');
      this.emit();
      this.ports.onShow('message', 'session.reconnect_failed');
    });
  }

  runReloadSelectedProfile(): void {
    if (this.disposed) {
      return;
    }
    this.executor.runConnect((): Promise<boolean> => this.reloadSelectedProfile()).catch((error: Error): void => {
      if (this.disposed) {
        return;
      }
      if (this.stopRequestedByUser) {
        this.ports.onShow('message', 'Connection cancelled');
        return;
      }
      this.errorKey = userErrorKey(error?.message ?? 'reload_failed');
      this.emit();
      this.ports.onShow('message', 'session.reload_failed');
    });
  }

  private isReloadCurrent(attempt: number): boolean {
    return !this.disposed && !this.stopRequestedByUser && attempt === this.historyAttempt &&
      this.connectionStatus !== 'service_ended';
  }

  private confirmReload(attempt: number, attached: string, op: string, snapshot: ServiceSnapshot): boolean {
    if (snapshot.phase !== 'session' || snapshot.session.operationId !== op ||
      snapshot.session.state !== 'Connected' || snapshot.session.error !== 'none') {
      return false;
    }
    // The service changes operation ID on a successful reload, but keeps the same VPN session.
    if (attempt > 0) {
      this.historyOperation = op;
      this.historyConnected = true;
    }
    this.ports.onProcessEvent(attempt, 'reloaded', attached);
    return true;
  }

  private resumeAfterStop(generation: number, ref: string, policy: SessionPolicy): Promise<boolean> {
    if (this.disposed || this.stopBusy || generation !== this.connectAttemptGen ||
      ref !== this.ports.getSelectedProfileRef()) {
      return Promise.resolve(false);
    }
    return this.connectVpn(policy);
  }

  private async restartSelectedProfile(ref: string, policy: SessionPolicy): Promise<boolean> {
    const stop = this.disconnectVpn();
    const generation = this.connectAttemptGen;
    if (!await stop || this.disposed || generation !== this.connectAttemptGen) {
      return false;
    }
    await this.ports.delay(this.reconnectSettleMs);
    return this.resumeAfterStop(generation, ref, policy);
  }

  async reloadSelectedProfile(): Promise<boolean> {
    if (this.disposed || this.switchingPolicy || this.policyOpInFlight || this.profileReloadInFlight) {
      return false;
    }
    const profileRef = this.ports.getSelectedProfileRef();
    if (profileRef.length === 0 || !this.isSessionConnected() || !this.ports.client.isConnected()) {
      return false;
    }
    this.profileReloadInFlight = true;
    this.emit();
    try {
      const targetProfileId = this.selectedProfileId;
      const targetRouting = this.selectedProfileRouting;
      const nextPolicy = this.selectedProfilePolicy();
      if (typeof this.ports.client.reload !== 'function') {
        return await this.restartSelectedProfile(profileRef, nextPolicy);
      }
      const op = this.ports.generateOperationId();
      const attempt = this.historyAttempt;
      const attached = this.attachedEpoch;
      this.ports.onProcessEvent(attempt, 'reload', attached);
      this.errorKey = '';
      this.homeErrorKind = '';
      this.emit();
      try {
        const snapshot = await this.ports.client.reload(op, profileRef, nextPolicy);
        if (!this.isReloadCurrent(attempt)) {
          return false;
        }
        if (!this.confirmReload(attempt, attached, op, snapshot)) {
          this.ports.onProcessEvent(attempt, 'reload_failed', attached);
          return false;
        }
        this.activeSessionPolicy = nextPolicy;
        this.runningProfileId = targetProfileId;
        this.runningProfileRef = profileRef;
        this.runningProfileRouting = targetRouting;
        this.routingMode = nextPolicy.routingMode;
        this.dnsStrategy = nextPolicy.dnsStrategy;
        this.globalOutbound = nextPolicy.globalOutbound;
        this.ports.persistPolicy(nextPolicy).catch((): void => {});
        this.ports.onNodesRefresh(false);
        this.emit();
        this.ports.onNotificationSync();
        this.ports.onShow('message', tr('profile_reloaded'));
        return true;
      } catch (error) {
        if (!this.isReloadCurrent(attempt)) {
          return false;
        }
        const code = (error as Error)?.message ?? 'reload_failed';
        if (code === 'tunnel_plan_changed' || code === 'reload_unsupported') {
          this.ports.onProcessEvent(attempt, 'reconnect', attached);
          this.ports.onShow('message', `reload fallback (${code})`);
          return await this.restartSelectedProfile(profileRef, nextPolicy);
        }
        this.ports.onProcessEvent(attempt, 'reload_failed', attached);
        this.errorKey = userErrorKey(code);
        this.emit();
        this.ports.onShow('message', this.userErrorText);
        return false;
      }
    } finally {
      this.profileReloadInFlight = false;
      if (!this.disposed) {
        this.armSilentTimer();
        this.emit();
      }
    }
  }

  runDisconnect(): void {
    if (this.disposed) {
      return;
    }
    this.executor.runDisconnect((): Promise<boolean> => this.disconnectVpn()).catch((_error: Error): void => {
      if (this.disposed) {
        return;
      }
      this.ports.onShow('message', 'session.disconnect_failed');
    });
  }

  async connectVpn(policy: SessionPolicy = this.currentPolicy()): Promise<boolean> {
    if (this.disposed || this.isProfileBusy()) {
      return false;
    }
    const profileRef = this.ports.getSelectedProfileRef();
    const rev = this.ports.getRevision();
    if (profileRef.length === 0 || rev.length === 0) {
      this.ports.onShow('message', 'Import a profile first');
      return false;
    }
    const targetProfileId = this.selectedProfileId;
    const targetRouting = this.selectedProfileRouting;
    const attempt = ++this.connectAttemptGen;
    this.attachedEpoch = '';
    this.historyAttempt = attempt;
    this.historyOperation = '';
    this.historyConnected = false;
    this.ports.onProcessEvent(attempt, 'requested');
    this.stopRequestedByUser = false;
    this.errorKey = '';
    this.homeErrorKind = '';
    this.serviceEndedAbnormal = false;
    if (this.connectionStatus === 'service_ended') {
      this.snapshotView = undefined;
    }
    this.launchingService = true;
    this.emit();
    this.ports.onNotificationSync();
    try {
      const endpoint = this.ports.getEndpoint();
      if (!this.ports.client.isConnected()) {
        let existing: ServiceSnapshot | undefined;
        try {
          existing = await this.ports.client.attach(endpoint, rev);
          if (this.disposed) {
            return false;
          }
          this.needsSubscribeOnConnect = false;
        } catch (_error) {
          if (this.disposed) {
            return false;
          }
          if (this.ports.client.getConnectionStatus() === 'syncing') {
            this.needsSubscribeOnConnect = true;
          }
          this.ports.onProcessEvent(attempt, 'unavailable');
          this.setServiceShow('Service: previous session status unknown; use Disconnect to stop');
          return false;
        }
        if (this.disposed) {
          return false;
        }
        if (this.isConnectCancelled(attempt)) {
          this.ports.onShow('message', 'Connection cancelled');
          return false;
        }
        if (existing !== undefined) {
          if (existing.phase === 'session') {
            await this.ports.client.subscribe({ state: true, traffic: true });
            if (this.disposed) {
              return false;
            }
            this.ports.onProcessEvent(attempt, 'attached');
            this.ports.onShow('message', 'Attached to running session');
            return false;
          }
          if (existing.phase === 'ending') {
            this.ports.onProcessEvent(attempt, 'ending');
            this.ports.onShow('message', 'Previous session is still ending; wait and retry');
            return false;
          }
          this.ports.onResetLogs();
          await this.ports.client.subscribe({ state: true, traffic: true });
          if (this.disposed) {
            return false;
          }
          if (this.isConnectCancelled(attempt)) {
            this.ports.onShow('message', 'Connection cancelled');
            return false;
          }
          return await this.startPolicy(this.ports.generateOperationId(), profileRef, policy,
            targetProfileId, targetRouting);
        }
      } else if (this.lastSnapshot !== undefined) {
        if (this.lastSnapshot.phase === 'session') {
          this.ports.onProcessEvent(attempt, 'attached');
          this.ports.onShow('message', 'Session already active');
          return false;
        }
        if (this.lastSnapshot.phase === 'ending') {
          this.ports.onProcessEvent(attempt, 'ending');
          this.ports.onShow('message', 'Previous session is still ending; wait and retry');
          return false;
        }
        this.ports.onResetLogs();
        await this.ports.client.subscribe({ state: true, traffic: true });
        if (this.disposed) {
          return false;
        }
        if (this.isConnectCancelled(attempt)) {
          this.ports.onShow('message', 'Connection cancelled');
          return false;
        }
        return await this.startPolicy(this.ports.generateOperationId(), profileRef, policy,
          targetProfileId, targetRouting);
      }
      this.ports.onResetLogs();
      this.setServiceShow('Service: starting (authorization may be requested)');
      try {
        this.ports.onProcessEvent(attempt, 'extension_requested');
        await this.ports.startVpnExtension(attempt);
      } catch (startErr) {
        if (this.disposed) {
          return false;
        }
        const errObj = startErr as UiSessionStartError;
        if (errObj?.code === 2203002) {
          this.ports.onProcessEvent(attempt, 'conflict');
          this.homeErrorKind = 'vpn_conflict';
          this.errorKey = userErrorKey('vpn_conflict');
          this.emit();
          return false;
        }
        if (this.lastAuthDeniedAttempt === attempt) {
          this.homeErrorKind = 'auth_denied';
          this.errorKey = userErrorKey('auth_denied');
          this.emit();
          return false;
        }
        throw startErr as Error;
      }
      if (this.disposed) {
        return false;
      }
      if (this.lastAuthDeniedAttempt === attempt) return false;
      if (this.isConnectCancelled(attempt)) {
        this.ports.client.stop(endpoint, rev).catch((): void => {});
        this.ports.onShow('message', 'Connection cancelled');
        return false;
      }
      await this.ports.client.connectWithRetry(endpoint, rev, this.connectDeadlineMs);
      if (this.disposed) {
        return false;
      }
      if (this.lastAuthDeniedAttempt === attempt) return false;
      if (this.isConnectCancelled(attempt)) {
        this.ports.client.stop(endpoint, rev).catch((): void => {});
        this.ports.onShow('message', 'Connection cancelled');
        return false;
      }
      this.needsSubscribeOnConnect = false;
      await this.ports.client.subscribe({ state: true, traffic: true });
      if (this.disposed) {
        return false;
      }
      if (this.lastAuthDeniedAttempt === attempt) return false;
      if (this.isConnectCancelled(attempt)) {
        this.ports.client.stop(endpoint, rev).catch((): void => {});
        this.ports.onShow('message', 'Connection cancelled');
        return false;
      }
      return await this.startPolicy(this.ports.generateOperationId(), profileRef, policy,
        targetProfileId, targetRouting);
    } catch (error) {
      if (this.lastAuthDeniedAttempt === attempt) {
        return false;
      }
      if (!this.disposed && !this.isConnectCancelled(attempt) && !this.historyConnected) {
        this.ports.onProcessEvent(attempt, 'failed');
      }
      throw error as Error;
    } finally {
      this.launchingService = false;
      if (!this.disposed) {
        this.emit();
        this.ports.onNotificationSync();
      }
    }
  }

  private async startPolicy(
    op: string,
    ref: string,
    policy: SessionPolicy,
    targetProfileId: string,
    targetRouting: ProfileRoutingCapabilities | undefined
  ): Promise<boolean> {
    if (this.disposed) {
      return false;
    }
    const attempt = this.historyAttempt;
    this.historyOperation = op;
    this.ports.onProcessEvent(attempt, 'channel');
    this.ports.onProcessEvent(attempt, 'starting', this.getEpoch());
    if (this.switchingPolicy) {
      const ok = await this.policySwitch.confirmStart(op,
        (): Promise<ServiceSnapshot> => this.ports.client.start(op, ref, policy), SESSION_START_TIMEOUT_MS + 5000);
      if (this.disposed) {
        return false;
      }
      if (attempt === this.historyAttempt && this.historyOperation === op && !this.historyConnected &&
        !this.isConnectCancelled(attempt)) {
        this.historyConnected = ok;
        this.ports.onProcessEvent(attempt, ok ? 'connected' : 'unavailable');
      }
      if (ok) {
        this.activeSessionPolicy = policy;
        this.runningProfileId = targetProfileId;
        this.runningProfileRef = ref;
        this.runningProfileRouting = targetRouting;
        this.emit();
      }
      return ok;
    }
    const snapshot = await this.ports.client.start(op, ref, policy);
    if (this.disposed) {
      return false;
    }
    this.trackSnapshot(snapshot);
    const ok = snapshot.phase === 'session' && snapshot.session.operationId === op &&
      (snapshot.session.state === 'Starting' || snapshot.session.state === 'Connected');
    if (ok) {
      this.activeSessionPolicy = policy;
      this.runningProfileId = targetProfileId;
      this.runningProfileRef = ref;
      this.runningProfileRouting = targetRouting;
      this.emit();
    }
    return ok;
  }

  async disconnectVpn(): Promise<boolean> {
    if (this.disposed) {
      return false;
    }
    // Each new stop intent invalidates pending restarts, even when sharing the same RPC.
    this.connectAttemptGen++;
    if (this.pendingStop !== undefined) {
      return this.pendingStop;
    }
    this.pendingStop = this.performStop();
    try {
      return await this.pendingStop;
    } finally {
      this.pendingStop = undefined;
    }
  }

  private async performStop(): Promise<boolean> {
    const rev = this.ports.getRevision();
    if (rev.length === 0) {
      return false;
    }
    const endpoint = this.ports.getEndpoint();
    const attempt = this.historyAttempt;
    const cancelling = !this.historyConnected && (this.launchingService || this.snapshotView?.session.state === 'Starting');
    const attached = this.attachedEpoch;
    this.ports.onProcessEvent(attempt, cancelling ? 'cancel' : 'stop', attached);
    this.stopRequestedByUser = true;
    this.needsSubscribeOnConnect = false;
    this.connectAttemptGen++;
    this.ports.onAutoLogSync(false);
    this.ports.onNodesClear();
    this.setServiceShow('Service: stopping');
    try {
      let result: StopResult;
      try {
        result = await this.ports.client.stop(endpoint, rev);
      } catch (firstErr) {
        if (this.disposed) {
          return false;
        }
        const msg = (firstErr as Error)?.message ?? '';
        if (!msg.includes('server closed')) {
          throw firstErr as Error;
        }
        await this.ports.delay(this.stopRetryDelayMs);
        if (this.disposed) {
          return false;
        }
        result = await this.ports.client.stop(endpoint, rev);
      }
      if (this.disposed) {
        return false;
      }
      if (result.ended) {
        this.ports.onProcessEvent(attempt, result.snapshot?.session.error === 'cleanup_failed' ? 'cleanup_failed' :
          (cancelling ? 'cancelled' : 'stopped'), attached);
        if (this.attachedEpoch === attached) this.attachedEpoch = '';
        if (this.historyAttempt === attempt) {
          this.historyConnected = false;
          this.historyOperation = '';
        }
        this.lastSnapshot = undefined;
        this.snapshotView = result.snapshot !== undefined && result.snapshot.session.error === 'cleanup_failed' ?
          result.snapshot : undefined;
        this.connectionStatus = 'service_ended';
        this.needsSubscribeOnConnect = false;
        this.clearRunningProfile();
        this.clearTrafficCounters();
        this.uptimeText = '00:00:00';
        this.setServiceShow(`Service: ended (last ${describeServiceSnapshot(result.snapshot)})`);
        this.ports.onNotificationSync();
        return result.snapshot?.session.error !== 'cleanup_failed';
      } else {
        this.setServiceShow(`Service: ${describeServiceSnapshot(result.snapshot)}`);
      }
    } catch (error) {
      if (this.disposed) {
        return false;
      }
      this.setServiceShow('Service: stop state unknown');
    }
    if (!this.disposed) {
      this.ports.onProcessEvent(attempt, 'unconfirmed', attached);
      this.ports.onNotificationSync();
    }
    return false;
  }

  private async validatePolicyChange(next: SessionPolicy, ref: string, isCurrent: () => boolean): Promise<boolean> {
    const refusedCode = await this.ports.validateProfilePolicy(next, ref);
    if (this.disposed || !isCurrent()) {
      return false;
    }
    if (refusedCode.length === 0) {
      return true;
    }
    this.errorKey = userErrorKey(refusedCode);
    this.emit();
    this.ports.onShow('message', `Policy refused: ${refusedCode}`);
    return false;
  }

  isGlobalSelectionBusy(groupId: string): boolean {
    return this.reservedSelector.length > 0 && this.reservedSelector === groupId;
  }

  async selectGlobalOutbound(tag: string): Promise<void> {
    const policy = this.currentPolicy();
    policy.routingMode = 'global';
    policy.globalOutbound = tag;
    await this.applyPolicyChange(policy, true);
  }

  async changeDnsStrategy(strategy: DnsStrategy): Promise<void> {
    const policy = this.currentPolicy();
    policy.dnsStrategy = strategy;
    await this.applyPolicyChange(policy);
  }

  async applyPolicyChange(nextPolicy: SessionPolicy, explicitExit: boolean = false): Promise<void> {
    if (this.disposed || this.connectBusy || this.stopBusy || this.switchingPolicy ||
      this.policyOpInFlight || this.profileReloadInFlight) {
      return;
    }
    this.policyOpInFlight = true;
    this.emit();
    try {
      const activeRouting = this.activeProfileRouting();
      if (explicitExit) {
        if (activeRouting && usesProfileSelector(activeRouting)) {
          this.reservedSelector = activeRouting.globalSelectorTag;
          const pending = this.ports.takeOverSelection(activeRouting.globalSelectorTag);
          if (pending && (!await pending || this.disposed || this.stopBusy || this.connectBusy ||
            this.activeProfileRouting() !== activeRouting)) return;
        }
        // Compare the committed choice after any in-flight selection, not the offline preview.
        if (this.routingMode === 'global' && this.globalOutbound === nextPolicy.globalOutbound) return;
      }
      let resolvedPolicy = nextPolicy;
      if (resolvedPolicy.routingMode === 'direct' && activeRouting !== undefined && !activeRouting.directSupported) {
        this.errorKey = userErrorKey('policy_direct_unsupported');
        this.emit();
        this.ports.onShow('message', this.userErrorText);
        return;
      }
      const profileSelector = usesProfileSelector(activeRouting);
      if (resolvedPolicy.routingMode === 'global' && resolvedPolicy.globalOutbound.length === 0) {
        const fallbackGlobal = profileSelector ?
          this.globalOutbound : (activeRouting?.defaultGlobalOutbound ?? '');
        if (fallbackGlobal.length > 0) {
          resolvedPolicy = {
            routingMode: resolvedPolicy.routingMode,
            dnsStrategy: resolvedPolicy.dnsStrategy,
            globalOutbound: fallbackGlobal,
            appProxyMode: resolvedPolicy.appProxyMode ?? 'profile',
            appProxyBundles: (resolvedPolicy.appProxyBundles ?? []).slice()
          };
        } else if (!profileSelector && (activeRouting?.globalCandidates.length ?? 0) > 0) {
          this.ports.onRequestGlobalExitSheet();
          return;
        }
      }
      const globalTag = activeRouting?.globalSelectorTag ?? '';
      const routingModeChanged = resolvedPolicy.routingMode !== this.routingMode;
      const activeTarget = profileSelector ? this.globalOutbound :
        (this.activeSessionPolicy?.globalOutbound || activeRouting?.defaultGlobalOutbound || '');
      const globalTargetChanged = resolvedPolicy.routingMode === 'global' &&
        resolvedPolicy.globalOutbound.length > 0 &&
        (resolvedPolicy.globalOutbound !== activeTarget || (routingModeChanged && activeRouting?.globalSelectorInternal === true));
      const appProxyChanged = !sameAppProxyPolicy(resolvedPolicy, this.currentPolicy());
      const selectedRef = this.ports.getSelectedProfileRef();
      const selectedId = this.selectedProfileId;
      const generation = this.connectAttemptGen;
      const sameTarget = (): boolean => !this.disposed && this.selectedProfileId === selectedId &&
        this.ports.getSelectedProfileRef() === selectedRef;
      const canHotSwitch = this.isSessionConnected() && this.ports.client.isConnected() &&
        !appProxyChanged &&
        resolvedPolicy.dnsStrategy === this.dnsStrategy &&
        (routingModeChanged || globalTargetChanged) &&
        (!globalTargetChanged || globalTag.length > 0);
      const attempt = this.historyAttempt;
      const attached = this.attachedEpoch;
      const epoch = this.getEpoch();
      const captured: OnlineSelectionIdentity = {
        profileId: this.runningProfileId,
        operationId: this.getOperationId()
      };
      const runningRef = this.runningProfileRef;
      const sameSession = (): boolean => this.runningProfileRef === runningRef &&
        this.isReloadCurrent(attempt) && this.getEpoch() === epoch &&
        this.isSessionConnected() && this.ports.client.isConnected() &&
        this.runningProfileId === captured.profileId && this.getOperationId() === captured.operationId;
      if (canHotSwitch) {
        if (!runningRef) {
          this.errorKey = userErrorKey('store_error');
          this.emit();
          return;
        }
        if (!await this.validatePolicyChange(resolvedPolicy, runningRef, sameSession) || !sameSession()) {
          return;
        }
        let fallbackToRestart = false;
        try {
          if (globalTargetChanged) {
            await this.ports.client.selectNode(globalTag, resolvedPolicy.globalOutbound);
            if (!sameSession()) {
              return;
            }
          }
          if (routingModeChanged) {
            await this.ports.client.setMode(resolvedPolicy.routingMode);
            if (!sameSession()) {
              return;
            }
          }
          this.routingMode = resolvedPolicy.routingMode;
          if (!profileSelector || globalTargetChanged) {
            this.globalOutbound = resolvedPolicy.globalOutbound;
          }
          this.activeSessionPolicy = resolvedPolicy;
          this.ports.persistPolicy(resolvedPolicy).catch((): void => {});
          if (globalTargetChanged && !activeRouting?.globalSelectorInternal &&
            canPersistOnlineSelection(captured, {
              profileId: this.runningProfileId,
              operationId: this.getOperationId()
            })) {
            this.ports.persistNodeSelection(captured.profileId, globalTag, resolvedPolicy.globalOutbound)
              .catch((): void => {});
            this.ports.onNodesRefresh(false);
          }
          this.errorKey = '';
          this.emit();
          this.ports.onNotificationSync();
          this.ports.onShow('message', routingModeChanged ?
            `policy.hot_switched mode=${resolvedPolicy.routingMode}` :
            'policy.hot_switched_outbound');
          return;
        } catch (error) {
          if (!sameSession()) {
            return;
          }
          const code = (error as Error)?.message ?? 'mode_set_failed';
          if (code === 'mode_unavailable' || code === 'mode_not_found' || code === 'group_not_found') {
            this.ports.onShow('message', `policy: hot-switch fallback (${code})`);
            fallbackToRestart = true;
          } else {
            this.errorKey = userErrorKey(code);
            this.emit();
            this.ports.onShow('message', this.userErrorText);
            return;
          }
        }
        if (!fallbackToRestart) {
          return;
        }
      }
      const willRestartVpn = this.hasExistingVpnSession();
      if (willRestartVpn && (this.runningProfileId !== selectedId || this.runningProfileRef !== selectedRef)) {
        resolvedPolicy = this.selectedProfilePolicy(resolvedPolicy);
      }
      if (willRestartVpn && !appProxyChanged && this.isSessionConnected() && this.ports.client.isConnected() &&
        typeof this.ports.client.reload === 'function') {
        if (selectedRef.length > 0) {
          const targetRouting = this.selectedProfileRouting;
          const canReload = (): boolean => sameSession() && sameTarget();
          if (!await this.validatePolicyChange(resolvedPolicy, selectedRef, canReload) || !canReload()) {
            return;
          }
          const reloadOp = this.ports.generateOperationId();
          this.ports.onProcessEvent(attempt, 'reload', attached);
          try {
            const snapshot = await this.ports.client.reload(reloadOp, selectedRef, resolvedPolicy);
            if (!this.isReloadCurrent(attempt) || this.getEpoch() !== epoch) {
              return;
            }
            if (this.confirmReload(attempt, attached, reloadOp, snapshot)) {
              this.routingMode = resolvedPolicy.routingMode;
              this.dnsStrategy = resolvedPolicy.dnsStrategy;
              this.globalOutbound = resolvedPolicy.globalOutbound;
              this.appProxyMode = resolvedPolicy.appProxyMode ?? 'profile';
              this.appProxyBundles = (resolvedPolicy.appProxyBundles ?? []).slice();
              this.runningProfileId = selectedId;
              this.runningProfileRef = selectedRef;
              this.runningProfileRouting = targetRouting;
              this.activeSessionPolicy = resolvedPolicy;
              this.errorKey = '';
              this.emit();
              this.ports.persistPolicy(resolvedPolicy).catch((): void => {});
              this.ports.onNodesRefresh(false);
              this.ports.onNotificationSync();
              this.ports.onShow('message',
                `policy.reloaded mode=${resolvedPolicy.routingMode} dns=${resolvedPolicy.dnsStrategy}`);
              return;
            }
          } catch (reloadErr) {
            if (!this.isReloadCurrent(attempt) || this.getEpoch() !== epoch) {
              return;
            }
            const reloadCode = (reloadErr as Error)?.message ?? 'reload_failed';
            if (reloadCode !== 'tunnel_plan_changed' && reloadCode !== 'reload_unsupported') {
              this.ports.onProcessEvent(attempt, 'reload_failed', attached);
              this.errorKey = userErrorKey(reloadCode);
              this.emit();
              this.ports.onShow('message', this.userErrorText);
              return;
            }
          }
          if (!canReload()) {
            return;
          }
          this.ports.onProcessEvent(attempt, 'reconnect', attached);
        }
      }
      // The restart path also crosses asynchronous validation. A newer session is never
      // the target of a previous edit, even when both sessions use the same profile.
      const canSwitch = (): boolean => sameTarget() && generation === this.connectAttemptGen &&
        (willRestartVpn ? sameSession() : !this.hasExistingVpnSession());
      let stopGeneration = generation;
      const ports: PolicySwitchPorts = {
        setBusy: (busy: boolean): void => {
          if (willRestartVpn || !busy) {
            this.switchingPolicy = busy;
            this.emit();
          }
        },
        validate: (): Promise<boolean> => this.validatePolicyChange(resolvedPolicy, selectedRef, canSwitch),
        state: (): PolicySwitchState => !canSwitch() ? 'unstable' : willRestartVpn ? 'connected' : 'idle',
        stop: (): Promise<boolean> => {
          this.errorKey = '';
          this.emit();
          this.ports.onShow('message',
            `policy.restarting mode=${resolvedPolicy.routingMode} dns=${resolvedPolicy.dnsStrategy}`);
          const stopped = this.disconnectVpn();
          stopGeneration = this.connectAttemptGen;
          return stopped;
        },
        settle: (): Promise<void> => this.ports.delay(this.reconnectSettleMs),
        start: (policy: SessionPolicy): Promise<boolean> => {
          if (!sameTarget() || this.connectAttemptGen !== stopGeneration || this.hasExistingVpnSession()) {
            return Promise.resolve(false);
          }
          return this.connectVpn(policy);
        },
        select: (policy: SessionPolicy): void => {
          this.routingMode = policy.routingMode;
          this.dnsStrategy = policy.dnsStrategy;
          if (!usesProfileSelector(this.selectedProfileRouting) || policy.globalOutbound.length > 0) {
            this.globalOutbound = policy.globalOutbound;
          }
          if (!willRestartVpn && profileSelector && globalTargetChanged) {
            this.ports.reflectOfflineSelection(globalTag, policy.globalOutbound);
            this.ports.persistNodeSelection(selectedId, globalTag, policy.globalOutbound).then((saved): void => {
              if (saved === false && sameTarget()) this.ports.onShow('message', tr('preselection_not_saved'));
            }).catch((): void => {
              if (sameTarget()) this.ports.onShow('message', tr('preselection_not_saved'));
            });
          }
          this.appProxyMode = policy.appProxyMode ?? 'profile';
          this.appProxyBundles = (policy.appProxyBundles ?? []).slice();
          this.emit();
          this.ports.persistPolicy(policy).catch((): void => {});
          this.ports.onNotificationSync();
        }
      };
      try {
        const result: PolicySwitchResult = await this.policySwitch.apply(resolvedPolicy, ports);
        if (this.disposed) {
          return;
        }
        if (result === 'updated') {
          this.errorKey = '';
          this.emit();
          this.ports.onShow('message', `policy.updated mode=${resolvedPolicy.routingMode} dns=${resolvedPolicy.dnsStrategy}`);
        } else if (result === 'unstable') {
          this.ports.onShow('message', tr('policy_wait'));
        } else if (result === 'stop_unconfirmed') {
          this.errorKey = userErrorKey('stop_timeout');
          this.emit();
          this.ports.onShow('message', tr('policy_stopping'));
        } else if (result === 'start_unconfirmed') {
          this.ports.onShow('message', tr('policy_unconfirmed'));
        }
      } catch (error) {
        if (this.disposed) {
          return;
        }
        const msg = (error as Error)?.message ?? 'start_failed';
        this.errorKey = userErrorKey(msg);
        this.emit();
        this.ports.onShow('message', 'policy.apply_failed');
      }
    } finally {
      this.reservedSelector = '';
      this.policyOpInFlight = false;
      if (!this.disposed) {
        this.armSilentTimer();
        this.emit();
      }
    }
  }
}
