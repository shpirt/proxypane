import {
  restartSession, SessionBusyFlags, sessionCommandBusy, SessionOperationExecutor, sessionStopBlocked, sessionVisiblyBusy
} from './SessionOperations';
import { SessionLifecycle, SessionLifecyclePorts } from './SessionLifecycle';
import { ForegroundProbe } from './ForegroundProbe';
import { decidePolicyChange, PolicyContext } from './PolicyDecision';
import { confirmReload, executeHotChange, PolicyOwner } from './PolicyExecution';
import { canPersistOnlineSelection } from './NodeSelection';
import { offlineChoice, policyForTarget, previewOutbound, savedOutbound } from './OutboundPolicy';
import { tr } from './Localization';
import { ProcessEventKind } from './ProcessHistory';
import { SESSION_START_TIMEOUT_MS, SessionIdentity } from './Session';
import { ServiceSnapshot, TrafficSnapshot } from './ControlProtocol';
import { ConnectionStatus } from './ControlSessionClient';
import { CoreDescriptor } from './CoreDescriptor';
import { PolicySwitch, PolicySwitchPorts, PolicySwitchResult, PolicySwitchState } from './PolicySwitch';
import {
  AppProxyMode, DnsStrategy, ProfileRoutingCapabilities, RoutingMode, SessionPolicy, validSessionPolicy
} from './RoutingPolicy';
import { canCancelConnection, canStartConnection, canStopConnection, userErrorKey } from './UiFormat';
import { emptyTraffic, presentTraffic, SessionTraffic } from './SessionTraffic';

export interface ProfileSwitchState {
  readonly id: string;
  readonly phase: 'switching' | 'reconnecting' | 'failed';
}

export interface UiSessionState extends SessionTraffic, SessionBusyFlags {
  connectionStatus: ConnectionStatus;
  snapshotView: ServiceSnapshot | undefined;
  launchingService: boolean;
  profileSwitch?: ProfileSwitchState;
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
  serviceText: string;
}

// A restart can return Starting before the service confirms the running profile.
export function sessionBlocksProfileChanges(state: UiSessionState): boolean {
  return sessionCommandBusy(state) || state.launchingService ||
    state.snapshotView?.session.state === 'Starting' || state.profileSwitch?.phase === 'reconnecting';
}

export { UiSessionClientLike, UiSessionStartError } from './SessionLifecycle';

export interface UiSessionPorts extends SessionLifecyclePorts {
  coreDescriptor: CoreDescriptor;
  getSelectedProfileRef: () => string;
  validateProfilePolicy: (policy: SessionPolicy, ref: string) => Promise<string>;
  persistPolicy: (policy: SessionPolicy) => Promise<boolean | void>;
  persistNodeSelection: (profileId: string, groupId: string, nodeId: string) => Promise<boolean | void>;
  generateOperationId: () => string;
  onStateChange: (state: UiSessionState) => void;
  onNotificationSync: () => void;
  onNotificationReconcileStartup: () => void;
  onAutoLogSync: (shouldRun: boolean) => void;
  onRoutingRead?: (state: 'loading' | 'error') => void;
  onNodesRefresh: (ifEmptyOnly: boolean) => void;
  reflectOfflineSelection: (groupId: string, nodeId: string) => void;
  takeOverSelection: (groupId: string, preservePending: boolean) => Promise<boolean> | undefined;
  onNodesClear: () => void;
  onReplaySavedNodes: (opId: string, profileId: string, profileRef: string, epoch: string,
    policySelector: string) => void;
  onRequestGlobalExitSheet: () => void;
  loadProfileRouting?: (ref: string) => Promise<ProfileRoutingCapabilities | undefined>;
  resolveProfileRouting?: (profileId: string, profileRef: string) => ProfileRoutingCapabilities | undefined;
  isProfileOperationBusy?: () => boolean;
  launchReadiness: () => string;
  foregroundSilentMs?: number;
}

export function describeServiceSnapshot(snapshot: ServiceSnapshot | undefined): string {
  if (snapshot === undefined) {
    return 'no snapshot';
  }
  const reason = snapshot.reason.length > 0 ? ` reason=${snapshot.reason}` : '';
  return `${snapshot.phase} ${snapshot.session.state} error=${snapshot.session.error}${reason}`;
}

interface ReplayOwner {
  operation: string;
  profileRef: string;
  epoch: string;
}

interface RestartSteps {
  stop: () => Promise<boolean>;
  settle: () => Promise<void>;
  start: () => Promise<boolean>;
}

export class UiSessionCoordinator {
  private readonly ports: UiSessionPorts;
  private readonly policySwitch: PolicySwitch = new PolicySwitch();
  private readonly executor: SessionOperationExecutor;
  private readonly lifecycle: SessionLifecycle;
  private readonly foreground: ForegroundProbe;

  private connectionStatus: ConnectionStatus = 'disconnected';
  private snapshotView: ServiceSnapshot | undefined = undefined;
  private lastSnapshot: ServiceSnapshot | undefined = undefined;
  private connectBusy: boolean = false;
  private settlingRestart: boolean = false;
  private stopBusy: boolean = false;
  private launchingService: boolean = false;
  private policyRestarting: boolean = false;
  private reservedSelector: string = '';
  private policyOpInFlight: boolean = false;
  private profileSwitch?: ProfileSwitchState;
  private profileSwitchRef: string = '';
  private policyReloadInFlight: boolean = false;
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
  private traffic: SessionTraffic = emptyTraffic();
  private serviceText: string = 'Service: disconnected';
  private replayOwner: ReplayOwner | undefined = undefined;
  private appliedNodeReplayOp: string = '';
  // Operation identifiers stay in memory. Attempt 0 means there is no proven association.
  private historyAttempt: number = 0;
  private historyOperation: string = '';
  private discoveringSession: boolean = false;
  private attachedEpoch: string = '';
  private historyConnected: boolean = false;

  private disposed: boolean = false;

  constructor(ports: UiSessionPorts) {
    this.ports = ports;
    this.lifecycle = new SessionLifecycle(ports, (): boolean => this.disposed);
    this.foreground = new ForegroundProbe(ports.foregroundSilentMs ?? 4000,
      (): boolean => this.isSessionConnected() && this.canProbe(),
      (): void => this.probeActiveConnection());
    this.executor = new SessionOperationExecutor(
      (): SessionBusyFlags => this.operationFlags(),
      (busy: boolean): void => {
        this.connectBusy = busy;
        if (!busy) this.foreground.arm();
        this.emit();
      },
      (busy: boolean): void => {
        this.stopBusy = busy;
        if (!busy) this.foreground.arm();
        this.emit();
      }
    );
  }

  private operationFlags(): SessionBusyFlags {
    return {
      connectBusy: this.connectBusy || this.profileReloadInFlight,
      stopBusy: this.stopBusy,
      switchingPolicy: this.policyRestarting || this.policyOpInFlight,
      policyRestarting: this.policyRestarting
    };
  }

  snapshot(): UiSessionState {
    const flags = this.operationFlags();
    return {
      connectionStatus: this.connectionStatus,
      snapshotView: this.snapshotView,
      connectBusy: flags.connectBusy,
      stopBusy: flags.stopBusy,
      launchingService: this.launchingService,
      switchingPolicy: flags.switchingPolicy,
      policyRestarting: flags.policyRestarting,
      profileSwitch: this.profileSwitch,
      runningProfileId: this.runningProfileId,
      runningProfileRef: this.runningProfileRef,
      runningProfileRouting: this.runningProfileRouting,
      selectedProfileId: this.selectedProfileId,
      selectedProfileRouting: this.selectedProfileRouting,
      routingMode: this.routingMode,
      dnsStrategy: this.dnsStrategy,
      globalOutbound: previewOutbound(this.globalOutbound, this.isVpnSessionActive(), this.selectedProfileRouting),
      appProxyMode: this.appProxyMode,
      appProxyBundles: this.appProxyBundles.slice(),
      userErrorText: this.userErrorText,
      homeErrorKind: this.homeErrorKind,
      serviceEndedAbnormal: this.serviceEndedAbnormal,
      uptimeText: this.traffic.uptimeText,
      trafficAvailable: this.traffic.trafficAvailable,
      rxTotalText: this.traffic.rxTotalText,
      txTotalText: this.traffic.txTotalText,
      rxRateText: this.traffic.rxRateText,
      txRateText: this.traffic.txRateText,
      trafficText: this.traffic.trafficText,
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
    return this.policyRestarting || this.hasExistingVpnSession();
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

  profileWriteBlocksPolicyChange(): boolean {
    return this.isProfileBusy() && this.hasExistingVpnSession();
  }

  canStartUi(hasSelectedProfile: boolean, coreLinked: boolean): boolean {
    return !this.policyOpInFlight && this.showStartEnabled(hasSelectedProfile, coreLinked);
  }

  // A short policy write blocks commands without changing the visible VPN state.
  showStartEnabled(hasSelectedProfile: boolean, coreLinked: boolean): boolean {
    return !sessionVisiblyBusy(this.operationFlags()) && !this.isProfileBusy() &&
      canStartConnection(this.effectiveStatus(), this.snapshotView, hasSelectedProfile, coreLinked);
  }

  canCancelUi(): boolean {
    if (this.settlingRestart) return !this.disposed && !sessionStopBlocked(this.operationFlags());
    return !this.operationFlags().switchingPolicy &&
      canCancelConnection(this.effectiveStatus(), this.snapshotView);
  }

  canStopUi(): boolean {
    return !sessionStopBlocked(this.operationFlags()) &&
      canStopConnection(this.effectiveStatus(), this.snapshotView);
  }

  applyLoadedPolicy(policy: SessionPolicy): void {
    if (!this.policyRestarting && !this.policyOpInFlight && !this.profileReloadInFlight &&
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
    this.selectedSavedMember = savedOutbound(routing, savedMember);
    // Refreshing a subscription may replace the selected revision during Starting.
    if (this.profileSwitch && (profileId !== this.profileSwitch.id ||
      this.ports.getSelectedProfileRef() !== this.profileSwitchRef)) {
      this.profileSwitch = undefined;
    }
    this.selectedProfileId = profileId;
    this.selectedProfileRouting = routing;
    // Discovery can retry after the first attach promise settles. Until a session owns
    // the policy, project the same offline choice as when preferences load last.
    const discovering = this.discoveringSession && !this.ports.client.isConnected() && !this.lastSnapshot;
    if (!this.isVpnSessionActive() || discovering) {
      const choice = offlineChoice(this.routingMode, this.globalOutbound, routing, changedProfile, this.selectedSavedMember);
      this.globalOutbound = choice.globalOutbound;
      this.routingMode = choice.routingMode;
    } else if (routing && this.runningProfileId === profileId &&
      this.runningProfileRef === this.ports.getSelectedProfileRef() && this.runningProfileRouting === undefined) {
      this.runningProfileRouting = routing;
      this.syncConnectedNodes(false);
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
    // Passive attachment must not change the history owner.
    if (this.historyAttempt === 0 && snapshot.phase === 'session' && snapshot.session.state === 'Connected') {
      const epoch = this.getEpoch();
      if (epoch && epoch !== this.attachedEpoch) {
        this.attachedEpoch = epoch;
        this.ports.onProcessEvent(0, 'attached', epoch);
      }
    }
    if (this.historyOperation.length === 0 || snapshot.session.operationId !== this.historyOperation ||
      this.lifecycle.stopRequested || this.historyConnected) {
      return;
    }
    if (this.profileSwitch?.phase === 'reconnecting') {
      if (snapshot.session.state === 'Failed' || snapshot.session.error !== 'none') {
        this.profileSwitch = { id: this.profileSwitch.id, phase: 'failed' };
      } else if (snapshot.phase === 'session' && snapshot.session.state === 'Connected' &&
        (!snapshot.profileRef || snapshot.profileRef === this.profileSwitchRef)) {
        this.profileSwitch = undefined;
      }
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
    if (attempt !== this.historyAttempt || attempt === 0 || this.historyConnected) return;
    if (this.lifecycle.authorize(attempt, granted)) {
      this.homeErrorKind = 'auth_denied';
      this.errorKey = userErrorKey('auth_denied');
      this.launchingService = false;
      this.setServiceShow('Service: authorization denied');
      this.ports.onNotificationSync();
    }
  }

  observeStatus(status: ConnectionStatus, detail?: string): void {
    if (this.disposed) {
      return;
    }
    if ((this.historyConnected || this.attachedEpoch) && !this.lifecycle.stopRequested) {
      if (status === 'syncing' && this.connectionStatus === 'connected') {
        this.ports.onProcessEvent(this.historyAttempt, 'lost', this.attachedEpoch);
      } else if (status === 'connected' && this.connectionStatus === 'syncing') {
        this.ports.onProcessEvent(this.historyAttempt, 'restored', this.attachedEpoch);
      }
    }
    this.connectionStatus = status;
    if (status === 'connected' || (!this.connectBusy && (status === 'service_ended' || status === 'disconnected'))) {
      this.discoveringSession = false;
    }
    if (status === 'syncing' || status === 'disconnected' || status === 'service_ended') {
      this.policySwitch.interrupt();
    }
    if (status === 'connected') {
      this.lifecycle.onConnected();
      if (this.snapshotView?.session.state === 'Connected') {
        this.ports.onAutoLogSync(true);
        this.syncConnectedNodes(false);
        this.foreground.arm();
      }
    } else {
      this.foreground.clear();
      this.ports.onAutoLogSync(false);
      this.traffic = emptyTraffic(this.traffic.trafficText, this.traffic.uptimeText);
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
    if (snapshot.phase === 'session' && snapshot.session.state === 'Connected' && snapshot.session.error === 'none') {
      this.lifecycle.observeRunning(this.getEpoch(), snapshot.session.operationId);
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
        // In-flight reconnects finish in trackSnapshot, which also checks the operation ID.
        if (this.profileSwitch?.phase === 'failed' && nextRef === this.profileSwitchRef) {
          this.profileSwitch = undefined;
        }
        // A catalog refresh may re-analyze the same immutable revision. Keep
        // its live capabilities stable while a selector write is settling.
        if (profileChanged || this.runningProfileRouting === undefined) {
          const selected = nextProfileId === this.selectedProfileId && nextRef === this.ports.getSelectedProfileRef();
          this.runningProfileRouting = selected && this.selectedProfileRouting !== undefined ?
            this.selectedProfileRouting : this.ports.resolveProfileRouting?.(nextProfileId, nextRef);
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
        if (!sameOperation || this.runningProfileRouting?.globalSelection !== 'shared' ||
          (snapshot.policy.globalOutbound.length > 0 && snapshot.policy.globalOutbound !== previousTarget)) {
          this.globalOutbound = snapshot.policy.globalOutbound;
        }
        this.appProxyMode = snapshot.policy.appProxyMode ?? 'profile';
        this.appProxyBundles = (snapshot.policy.appProxyBundles ?? []).slice();
      }
    } else {
      this.applySnapshotError(snapshot);
    }
    if (snapshot.session.state !== 'Connected') {
      this.foreground.clear();
      this.ports.onAutoLogSync(false);
      this.traffic = emptyTraffic(this.traffic.trafficText, this.traffic.uptimeText);
      this.ports.onNodesClear();
    } else {
      this.ports.onAutoLogSync(true);
      this.syncConnectedNodes(sameOperation);
      if (this.connectionStatus === 'connected') this.foreground.arm();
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
    // A fixed route has no selector RPC. A mode-only snapshot still identifies its single exit.
    const routing = this.runningProfileRouting;
    if (this.routingMode === 'global' && !this.globalOutbound && routing?.globalSelection === 'none' &&
      routing.globalCandidates.length === 1) {
      this.globalOutbound = routing.globalCandidates[0];
    }
    this.ports.onNodesRefresh(ifEmptyOnly);
    // A first snapshot may lack the running profile. Wait for the authoritative
    // revision before consuming the single replay for this operation.
    if (ref && snapshot.profileRef === ref && this.runningProfileId && snapshot.session.operationId.length > 0 &&
      snapshot.session.operationId !== this.appliedNodeReplayOp) {
      this.appliedNodeReplayOp = snapshot.session.operationId;
      // The client can publish a snapshot before the command promise resolves.
      // A locally requested reload owns replay even after passive attachment.
      const owner = this.replayOwner;
      const local = owner?.operation === snapshot.session.operationId &&
        owner.profileRef === ref && owner.epoch === this.getEpoch();
      const attachingSelector = this.runningProfileRouting?.globalSelection === 'shared' && !local;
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
    this.foreground.arm();
    this.traffic = presentTraffic(traffic);
    this.emit();
  }

  private selectedProfilePolicy(policy: SessionPolicy = this.currentPolicy()): SessionPolicy {
    return policyForTarget(policy, this.runningProfileId === this.selectedProfileId,
      this.runningProfileRouting, this.selectedProfileRouting, this.selectedSavedMember);
  }

  private clearRunningProfile(): void {
    this.replayOwner = undefined;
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

  private applySnapshotError(snapshot: ServiceSnapshot): void {
    if (snapshot.reason === 'vpn_conflict') {
      this.homeErrorKind = 'vpn_conflict';
      this.errorKey = userErrorKey('vpn_conflict');
    } else if (snapshot.reason.length > 0) {
      this.errorKey = userErrorKey(snapshot.reason);
    } else if (snapshot.session.error !== 'none') {
      this.errorKey = userErrorKey(snapshot.session.error);
    }
  }

  private clearEndedSession(last: ServiceSnapshot | undefined): void {
    this.lastSnapshot = undefined;
    this.snapshotView = last?.session.error === 'cleanup_failed' ? last : undefined;
    this.connectionStatus = 'service_ended';
    this.lifecycle.clearSubscription();
    this.clearRunningProfile();
  }

  observeServiceEnded(abnormal: boolean, lastSnapshot: ServiceSnapshot | undefined): void {
    if (this.disposed) {
      return;
    }
    this.foreground.clear();
    this.ports.onAutoLogSync(false);
    this.ports.onNodesClear();
    this.clearEndedSession(lastSnapshot);
    this.traffic = emptyTraffic();
    // Only the controlled stop of the old service is expected during a restart.
    if (!this.lifecycle.stopRequested && this.profileSwitch?.phase === 'reconnecting') {
      this.profileSwitch = { id: this.profileSwitch.id, phase: 'failed' };
    }
    const endedUnexpectedly = abnormal && !this.lifecycle.stopRequested;
    this.serviceEndedAbnormal = endedUnexpectedly;
    if (!this.lifecycle.stopRequested) {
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
    if (lastSnapshot) this.applySnapshotError(lastSnapshot);
    if (abnormal) {
      this.setServiceShow(`Service: ended unexpectedly (last ${describeServiceSnapshot(lastSnapshot)})`);
    } else {
      this.setServiceShow(`Service: ended (last ${describeServiceSnapshot(lastSnapshot)})`);
    }
    this.ports.onNotificationSync();
  }

  runAttach(): void {
    if (this.disposed || this.connectBusy || this.stopBusy) {
      return;
    }
    this.discoveringSession = true;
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
      if (this.ports.client.getConnectionStatus() !== 'syncing') this.discoveringSession = false;
      this.foreground.arm();
      this.emit();
      this.ports.onNotificationReconcileStartup();
    });
  }

  attachExisting(): Promise<void> {
    return this.disposed ? Promise.resolve() : this.lifecycle.attachExisting();
  }

  private canProbe(): boolean {
    return !this.disposed && !sessionCommandBusy(this.operationFlags()) && !this.launchingService;
  }

  private probeActiveConnection(): void {
    if (!this.canProbe()) return;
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
    this.foreground.resume();
  }

  /** Pauses foreground silent-disconnect detection when leaving foreground so background incurs zero wakeups. */
  pauseForegroundSync(): void {
    this.foreground.pause();
  }

  dispose(): void {
    this.disposed = true;
    this.reservedSelector = '';
    this.pauseForegroundSync();
    this.policySwitch.interrupt();
  }

  private showCommandFailure(error: Error, message: string, fallback: string): void {
    if (this.disposed) return;
    if (this.lifecycle.stopRequested) {
      this.ports.onShow('message', 'Connection cancelled');
      return;
    }
    this.errorKey = userErrorKey(error?.message ?? fallback);
    this.emit();
    this.ports.onShow('message', message);
  }

  runConnect(policy: SessionPolicy = this.currentPolicy()): void {
    if (this.disposed || !this.canStartUi(this.ports.getSelectedProfileRef().length > 0, this.ports.coreDescriptor.linked)) {
      return;
    }
    this.executor.runConnect((): Promise<boolean> => this.connectVpn(policy))
      .catch((error: Error): void => this.showCommandFailure(error, 'session.connect_failed', 'start_failed'));
  }

  runReconnect(): void {
    // Refuse manual restarts before stopping the old tunnel. A completed write
    // can still trigger its own automatic reload before profileBusy is cleared.
    if (this.disposed || this.isProfileBusy()) return;
    if (this.isSessionConnected() && this.ports.client.isConnected() &&
      typeof this.ports.client.reload === 'function') {
      this.runReloadSelectedProfile();
      return;
    }
    const steps = this.restartSteps(this.ports.getSelectedProfileRef());
    this.executor.runReconnect(steps.stop, steps.settle, steps.start)
      .catch((error: Error): void => this.showCommandFailure(error, 'session.reconnect_failed', 'start_failed'));
  }

  runReloadSelectedProfile(): void {
    if (this.disposed) return;
    this.executor.runConnect((): Promise<boolean> => this.reloadSelectedProfile())
      .catch((error: Error): void => this.showCommandFailure(error, 'session.reload_failed', 'reload_failed'));
  }

  private policyOwner(): PolicyOwner {
    return {
      attempt: this.historyAttempt, epoch: this.getEpoch(), runningRef: this.runningProfileRef,
      profileId: this.runningProfileId, operationId: this.getOperationId()
    };
  }

  private sameConnection(owner: PolicyOwner): boolean {
    return !this.disposed && !this.lifecycle.stopRequested && owner.attempt === this.historyAttempt &&
      this.getEpoch() === owner.epoch && this.isSessionConnected() && this.ports.client.isConnected();
  }

  private sameSession(owner: PolicyOwner): boolean {
    return this.sameConnection(owner) && this.runningProfileRef === owner.runningRef &&
      this.runningProfileId === owner.profileId && this.getOperationId() === owner.operationId;
  }

  // Only an explicit Home choice supersedes a tap. For a reload the running
  // selector must finish first, even when the target binds a different group.
  private reservePendingSelection(routing: ProfileRoutingCapabilities | undefined): Promise<boolean> | undefined {
    if (routing?.globalSelection !== 'shared') return undefined;
    const pending = this.ports.takeOverSelection(routing.globalSelectorTag, true);
    if (pending) this.reservedSelector = routing.globalSelectorTag;
    return pending;
  }

  private policyContext(): PolicyContext {
    return {
      existing: this.hasExistingVpnSession(),
      connected: this.isSessionConnected() && this.ports.client.isConnected(),
      selectedRef: this.ports.getSelectedProfileRef()
    };
  }

  // A successful reload can publish its new operation before the RPC returns.
  // Only the original owner may handle a rejection or initiate a restart.
  private async reloadTarget(
    source: 'profile' | 'policy', policy: SessionPolicy, ref: string, owner: PolicyOwner
  ): Promise<'reloaded' | 'restart' | 'failed'> {
    if (!this.sameSession(owner) || !this.ports.client.reload) return 'failed';
    const targetId = this.selectedProfileId;
    const routing = this.selectedProfileRouting;
    const attempt = owner.attempt;
    const attached = this.attachedEpoch;
    const op = this.ports.generateOperationId();
    this.ports.onProcessEvent(attempt, 'reload', attached);
    if (source === 'profile') {
      this.errorKey = '';
      this.homeErrorKind = '';
      this.emit();
    }
    let snapshot: ServiceSnapshot;
    const replay: ReplayOwner = { operation: op, profileRef: ref, epoch: owner.epoch };
    this.replayOwner = replay;
    try {
      const reply = await this.ports.client.reload(op, ref, policy, owner.operationId);
      if (reply === 'rebuild' || reply === 'unchanged') {
        if (this.replayOwner === replay) this.replayOwner = undefined;
        if (!this.sameSession(owner) || this.selectedProfileId !== targetId ||
          this.ports.getSelectedProfileRef() !== ref) return 'failed';
        if (reply === 'rebuild') {
          this.ports.onProcessEvent(attempt, 'reconnect', attached);
          return 'restart';
        }
        if (ref !== owner.runningRef) return 'failed';
        this.activeSessionPolicy = policy;
        this.dnsStrategy = policy.dnsStrategy;
        this.appProxyMode = policy.appProxyMode ?? 'profile';
        this.appProxyBundles = (policy.appProxyBundles ?? []).slice();
        this.errorKey = '';
        this.ports.persistPolicy(policy).catch((): void => {});
        this.emit();
        return 'reloaded';
      }
      snapshot = reply;
    } catch (error) {
      if (this.replayOwner === replay) this.replayOwner = undefined;
      if (this.selectedProfileId !== targetId || this.ports.getSelectedProfileRef() !== ref || !this.sameSession(owner)) return 'failed';
      const code = (error as Error)?.message ?? 'reload_failed';
      this.ports.onProcessEvent(attempt, 'reload_failed', attached);
      this.errorKey = userErrorKey(code);
      this.emit();
      this.ports.onShow('message', this.userErrorText);
      return 'failed';
    }
    if (!this.sameConnection(owner)) {
      if (this.replayOwner === replay) this.replayOwner = undefined;
      return 'failed';
    }
    const result = confirmReload(snapshot, op, ref, this.getOperationId(), this.snapshotView?.profileRef,
      this.sameSession(owner));
    if (result !== 'accepted' && this.replayOwner === replay) this.replayOwner = undefined;
    if (result === 'stale') return 'failed';
    if (result === 'invalid') {
      this.ports.onProcessEvent(attempt, 'reload_failed', attached);
      return 'failed';
    }
    if (attempt > 0) {
      this.historyOperation = op;
      this.historyConnected = true;
    }
    this.ports.onProcessEvent(attempt, 'reloaded', attached);
    this.setRunningProfile(targetId, ref, routing, policy);
    this.routingMode = policy.routingMode;
    this.dnsStrategy = policy.dnsStrategy;
    this.globalOutbound = policy.globalOutbound;
    if (source === 'policy') {
      this.appProxyMode = policy.appProxyMode ?? 'profile';
      this.appProxyBundles = (policy.appProxyBundles ?? []).slice();
    }
    this.errorKey = '';
    this.ports.persistPolicy(policy).catch((): void => {});
    this.ports.onNodesRefresh(false);
    this.emit();
    this.ports.onNotificationSync();
    this.ports.onShow('message', source === 'profile' ? tr('profile_reloaded') :
      `policy.reloaded mode=${policy.routingMode} dns=${policy.dnsStrategy}`);
    return 'reloaded';
  }

  // Only manual reconnect reads the policy after settling. A reload fallback
  // retains its prepared target. A second stop invalidates either path.
  private restartSteps(ref: string, policy?: SessionPolicy, owner?: PolicyOwner): RestartSteps {
    const id = this.selectedProfileId;
    let generation = this.lifecycle.generation;
    let ready = false;
    const invalidated = (): boolean => this.disposed || this.stopBusy || generation !== this.lifecycle.generation ||
      ref !== this.ports.getSelectedProfileRef() || id !== this.selectedProfileId;
    return {
      stop: (): Promise<boolean> => {
        if (owner && !this.sameSession(owner)) return Promise.resolve(false);
        const stop = this.requestDisconnect(owner);
        // requestStop increments synchronously, even when joining a pending stop.
        generation = this.lifecycle.generation;
        return stop;
      },
      settle: async (): Promise<void> => {
        this.settlingRestart = true;
        try {
          this.emit();
          // An Idle reply precedes endpoint drain and process exit. Allow up to
          // 2.5 s for drain and the platform stop retry, without holding a lease.
          for (let i = 0; i < 50; i++) {
            if (invalidated()) return;
            await this.ports.delay(50);
            if (invalidated()) return;
            const state = this.ports.launchReadiness();
            if (state === 'waiting' || state === 'busy') continue;
            ready = state === 'ok';
            return;
          }
        } finally {
          this.settlingRestart = false;
          if (!this.disposed) this.emit();
        }
      },
      start: (): Promise<boolean> => {
        if (!ready || invalidated()) return Promise.resolve(false);
        // Ordinary reconnect owns connectBusy itself. Only the controlled
        // policy restart can use the broader existing-session check.
        if (this.policyRestarting && this.hasExistingVpnSession()) return Promise.resolve(false);
        return this.connectVpn(policy ?? this.currentPolicy(), ref);
      }
    };
  }

  // The catalog has committed a specific target. Only its confirmed running
  // revision can complete the change. Never interpret lost IPC as a stop.
  async applyProfileRevision(ref: string): Promise<'applied' | 'disconnected' | 'unconfirmed' | 'offline'> {
    if (this.disposed || !ref || ref !== this.ports.getSelectedProfileRef()) return 'unconfirmed';
    if (!this.hasExistingVpnSession()) return 'offline';
    if (!this.isSessionConnected() || !this.ports.client.isConnected() ||
      sessionCommandBusy(this.operationFlags())) return 'unconfirmed';
    if (this.runningProfileRef === ref) {
      // The user can reselect the still-running revision after a failed handoff.
      if (this.errorKey) {
        this.errorKey = '';
        this.emit();
      }
      return 'applied';
    }
    const applied = await this.executor.runConnect((): Promise<boolean> => this.reloadSelectedProfile());
    if (this.disposed || ref !== this.ports.getSelectedProfileRef()) return 'unconfirmed';
    if (applied && this.isSessionConnected() && this.runningProfileRef === ref) return 'applied';
    return this.ports.client.getConnectionStatus() === 'service_ended' &&
      this.snapshotView?.session.error !== 'cleanup_failed' ? 'disconnected' : 'unconfirmed';
  }

  async reloadSelectedProfile(): Promise<boolean> {
    if (this.disposed || this.policyRestarting || this.policyOpInFlight || this.profileReloadInFlight) {
      return false;
    }
    const profileRef = this.ports.getSelectedProfileRef();
    if (profileRef.length === 0 || !this.isSessionConnected() || !this.ports.client.isConnected()) {
      return false;
    }
    // A new revision on the same card also needs activation feedback.
    const id = this.selectedProfileId;
    this.profileSwitchRef = profileRef;
    this.profileSwitch = id.length > 0 && profileRef !== this.runningProfileRef ? { id, phase: 'switching' } : undefined;
    let applied = false;
    this.profileReloadInFlight = true;
    this.emit();
    try {
      const owner = this.policyOwner();
      const routing = this.activeProfileRouting();
      const generation = this.lifecycle.generation;
      const pending = this.reservePendingSelection(routing);
      if (pending) {
        if (!await pending || !this.sameSession(owner) || this.lifecycle.generation !== generation ||
          this.activeProfileRouting() !== routing || this.selectedProfileId !== id ||
          this.ports.getSelectedProfileRef() !== profileRef) return false;
        this.reservedSelector = '';
      }
      const nextPolicy = this.selectedProfilePolicy();
      if (!validSessionPolicy(nextPolicy)) {
        if (owner.runningRef !== profileRef) await this.requestDisconnect(owner);
        this.errorKey = userErrorKey('invalid_policy');
        return false;
      }
      const result = await this.reloadTarget('profile', nextPolicy, profileRef, owner);
      if (result !== 'restart') {
        applied = result === 'reloaded';
        return applied;
      }
      if (!this.sameSession(owner) || profileRef !== this.ports.getSelectedProfileRef()) return false;
      if (this.profileSwitch) {
        this.profileSwitch = { id, phase: 'reconnecting' };
        this.emit();
      }
      const steps = this.restartSteps(profileRef, nextPolicy, owner);
      applied = await restartSession(steps.stop, steps.settle, steps.start);
      if (applied && this.isSessionConnected() && this.runningProfileRef === profileRef && !this.disposed) {
        this.ports.persistPolicy(nextPolicy).catch((): void => {});
      }
      return applied;
    } finally {
      if (this.profileSwitch) {
        if (profileRef !== this.ports.getSelectedProfileRef() || applied) {
          this.profileSwitch = undefined;
        } else if (!applied) {
          this.profileSwitch = { id, phase: 'failed' };
        }
      }
      this.reservedSelector = '';
      this.profileReloadInFlight = false;
      if (!this.disposed) {
        this.foreground.arm();
        this.emit();
      }
    }
  }

  runDisconnect(): void {
    if (this.disposed) {
      return;
    }
    this.disconnectVpn().catch((_error: Error): void => {
      if (this.disposed) {
        return;
      }
      this.ports.onShow('message', 'session.disconnect_failed');
    });
  }

  async connectVpn(policy: SessionPolicy = this.currentPolicy(), restartRef?: string): Promise<boolean> {
    const handoff = this.profileReloadInFlight && restartRef === this.ports.getSelectedProfileRef();
    if (this.disposed || (this.isProfileBusy() && !handoff)) {
      return false;
    }
    if (this.profileSwitch?.phase === 'failed') this.profileSwitch = undefined;
    const profileRef = this.ports.getSelectedProfileRef();
    const rev = this.ports.getRevision();
    if (profileRef.length === 0 || rev.length === 0) {
      this.ports.onShow('message', 'Import a profile first');
      return false;
    }
    const targetProfileId = this.selectedProfileId;
    const targetRouting = this.selectedProfileRouting;
    const attempt = this.lifecycle.beginConnect();
    this.attachedEpoch = '';
    this.historyAttempt = attempt;
    this.historyOperation = '';
    this.historyConnected = false;
    this.ports.onProcessEvent(attempt, 'requested');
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
      const result = await this.lifecycle.openChannel(attempt, rev, this.lastSnapshot, (): void => {
        this.setServiceShow('Service: starting (authorization may be requested)');
      });
      if (this.disposed || this.lifecycle.cancelled(attempt)) return false;
      if (result === 'unknown') {
        this.setServiceShow('Service: previous session status unknown; use Disconnect to stop');
      } else if (result === 'conflict') {
        this.homeErrorKind = 'vpn_conflict';
        this.errorKey = userErrorKey(this.homeErrorKind);
        this.emit();
      }
      if (result !== 'ready') return false;
      return await this.startPolicy(this.ports.generateOperationId(), profileRef, policy,
        targetProfileId, targetRouting);
    } catch (error) {
      if (this.lifecycle.denied(attempt)) {
        return false;
      }
      if (!this.disposed && !this.lifecycle.cancelled(attempt) && !this.historyConnected) {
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

  private setRunningProfile(
    id: string, ref: string, routing: ProfileRoutingCapabilities | undefined, policy: SessionPolicy
  ): void {
    this.runningProfileId = id;
    this.runningProfileRef = ref;
    this.runningProfileRouting = routing;
    this.activeSessionPolicy = policy;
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
    const epoch = this.getEpoch();
    this.replayOwner = { operation: op, profileRef: ref, epoch: epoch };
    this.ports.onProcessEvent(attempt, 'channel');
    this.ports.onProcessEvent(attempt, 'starting', this.getEpoch());
    if (this.policyRestarting || this.profileReloadInFlight) {
      const ok = await this.policySwitch.confirmStart(op,
        (): Promise<ServiceSnapshot> => this.ports.client.start(op, ref, policy), SESSION_START_TIMEOUT_MS + 5000, ref);
      if (this.disposed || this.lifecycle.cancelled(attempt)) {
        return false;
      }
      if (ok && (epoch !== this.getEpoch() || !this.isSessionConnected() ||
        this.getOperationId() !== op || this.snapshotView?.profileRef !== ref)) return false;
      if (attempt === this.historyAttempt && this.historyOperation === op && !this.historyConnected) {
        this.historyConnected = ok;
        this.ports.onProcessEvent(attempt, ok ? 'connected' : 'unavailable');
      }
      if (!ok) return false;
    } else {
      const snapshot = await this.ports.client.start(op, ref, policy);
      if (this.disposed || this.lifecycle.cancelled(attempt)) {
        return false;
      }
      this.trackSnapshot(snapshot);
      if (snapshot.phase !== 'session' || snapshot.session.operationId !== op ||
        (snapshot.session.state !== 'Starting' && snapshot.session.state !== 'Connected')) return false;
    }
    // An end event for this operation can arrive before its Starting reply.
    // Do not restore the ended profile or keep waiting for a Connected event.
    if (this.historyOperation !== op) return false;
    this.setRunningProfile(targetProfileId, ref, targetRouting, policy);
    this.emit();
    return true;
  }

  disconnectVpn(): Promise<boolean> {
    if (this.disposed || this.policyRestarting) return Promise.resolve(false);
    this.policySwitch.interrupt();
    this.profileSwitch = undefined;
    if (this.settlingRestart) {
      // The stop was confirmed. Invalidate the pending start without a second RPC.
      this.lifecycle.cancelRestart();
      this.settlingRestart = false;
      this.emit();
      return Promise.resolve(true);
    }
    if (this.stopBusy) return this.requestDisconnect();
    return this.executor.runDisconnect((): Promise<boolean> => this.requestDisconnect());
  }

  // Directory operations may only stop the running revision they have just verified.
  async disconnectCurrentVpn(): Promise<boolean> {
    const owner = this.policyOwner();
    if (!this.sameSession(owner)) return false;
    return this.executor.runDisconnect((): Promise<boolean> => this.requestDisconnect(owner));
  }

  private requestDisconnect(owner?: PolicyOwner): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (owner && (!owner.operationId || !owner.epoch || !this.sameSession(owner))) return Promise.resolve(false);
    const expected: SessionIdentity | undefined = owner ?
      { epoch: owner.epoch, operationId: owner.operationId } : undefined;
    return this.lifecycle.requestStop((): Promise<boolean> => this.performStop(expected));
  }

  private async performStop(expected?: SessionIdentity): Promise<boolean> {
    const rev = this.ports.getRevision();
    if (rev.length === 0) {
      return false;
    }
    const endpoint = this.ports.getEndpoint();
    const attempt = this.historyAttempt;
    const cancelling = !this.historyConnected && (this.launchingService || this.snapshotView?.session.state === 'Starting');
    const attached = this.attachedEpoch;
    this.ports.onProcessEvent(attempt, cancelling ? 'cancel' : 'stop', attached);
    this.lifecycle.beginStop(expected);
    this.ports.onAutoLogSync(false);
    this.ports.onNodesClear();
    this.setServiceShow('Service: stopping');
    try {
      const result = await this.lifecycle.stopChannel(endpoint, rev, expected);
      if (!result || this.disposed || (expected && !this.lifecycle.stopRequested)) return false;
      if (result.ended) {
        this.ports.onProcessEvent(attempt, result.snapshot?.session.error === 'cleanup_failed' ? 'cleanup_failed' :
          (cancelling ? 'cancelled' : 'stopped'), attached);
        if (this.attachedEpoch === attached) this.attachedEpoch = '';
        if (this.historyAttempt === attempt) {
          this.historyConnected = false;
          this.historyOperation = '';
        }
        this.clearEndedSession(result.snapshot);
        this.traffic = emptyTraffic(this.traffic.trafficText);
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

  canSelectNode(): boolean {
    if (this.disposed || this.connectBusy || this.stopBusy || this.policyRestarting ||
      this.launchingService || this.profileReloadInFlight || this.policyReloadInFlight) return false;
    if (this.isSessionConnected()) return this.ports.client.isConnected();
    return !this.hasExistingVpnSession();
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

  async changeRoutingMode(mode: RoutingMode): Promise<void> {
    const policy = this.currentPolicy();
    policy.routingMode = mode;
    policy.globalOutbound = this.activeProfileRouting()?.globalSelection === 'dedicated' ? this.globalOutbound : '';
    await this.applyPolicyChange(policy);
  }

  async changeDnsStrategy(strategy: DnsStrategy): Promise<void> {
    const policy = this.currentPolicy();
    policy.dnsStrategy = strategy;
    await this.applyPolicyChange(policy);
  }

  async applyPolicyChange(nextPolicy: SessionPolicy, explicitExit: boolean = false): Promise<void> {
    if (this.disposed || sessionCommandBusy(this.operationFlags())) {
      return;
    }
    if (this.profileWriteBlocksPolicyChange()) {
      this.ports.onShow('message', 'session.profile_busy');
      return;
    }
    this.policyOpInFlight = true;
    this.emit();
    try {
      const activeRouting = this.activeProfileRouting();
      if (explicitExit) {
        if (activeRouting?.globalSelection === 'shared') {
          this.reservedSelector = activeRouting.globalSelectorTag;
          const previous = this.policyOwner();
          const existing = this.hasExistingVpnSession();
          const ref = this.ports.getSelectedProfileRef();
          const generation = this.lifecycle.generation;
          const pending = this.ports.takeOverSelection(activeRouting.globalSelectorTag, false);
          if (pending && (!await pending || this.disposed || this.stopBusy || this.connectBusy ||
            this.lifecycle.generation !== generation || this.activeProfileRouting() !== activeRouting ||
            (existing ? !this.sameSession(previous) :
              this.hasExistingVpnSession() || ref !== this.ports.getSelectedProfileRef()))) return;
        }
        // Compare the committed choice after any in-flight selection, not the offline preview.
        if (this.routingMode === 'global' && this.globalOutbound === nextPolicy.globalOutbound) return;
      }
      const context = this.policyContext();
      const decision = decidePolicyChange(context, this.currentPolicy(), nextPolicy, activeRouting,
        this.globalOutbound, this.activeSessionPolicy);
      if (decision.action === 'unchanged') return;
      if (decision.action === 'refused') {
        this.errorKey = userErrorKey(decision.reason ?? 'mode_unavailable');
        this.emit();
        this.ports.onShow('message', this.userErrorText);
        return;
      }
      if (decision.action === 'choose') {
        this.ports.onRequestGlobalExitSheet();
        return;
      }
      let resolvedPolicy = decision.policy;
      const profileSelector = activeRouting?.globalSelection === 'shared';
      const globalTag = activeRouting?.globalSelectorTag ?? '';
      const routingModeChanged = decision.changeMode;
      const globalTargetChanged = decision.selectMember;
      const selectedRef = context.selectedRef;
      const selectedId = this.selectedProfileId;
      const generation = this.lifecycle.generation;
      const sameTarget = (): boolean => !this.disposed && this.selectedProfileId === selectedId &&
        this.ports.getSelectedProfileRef() === selectedRef;
      const captured = this.policyOwner();
      const runningRef = captured.runningRef;
      const sameSession = (): boolean => this.sameSession(captured);
      if (decision.action === 'hot') {
        if (!runningRef) {
          this.errorKey = userErrorKey('store_error');
          this.emit();
          return;
        }
        if (!sameSession() || !captured.operationId) return;
        const hot = await executeHotChange(this.ports.client, decision, globalTag, captured.operationId, sameSession);
        if (!hot || !sameSession()) return;
        if (hot.outcome === 'applied') {
          this.routingMode = resolvedPolicy.routingMode;
          if (!profileSelector || globalTargetChanged) {
            this.globalOutbound = resolvedPolicy.globalOutbound;
          }
          this.activeSessionPolicy = resolvedPolicy;
          this.ports.persistPolicy(resolvedPolicy).catch((): void => {});
          if (globalTargetChanged && profileSelector &&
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
        }
        // Selecting the member and writing the mode are distinct native operations.
        if (hot.memberApplied && profileSelector) {
          this.ports.persistNodeSelection(captured.profileId, globalTag, resolvedPolicy.globalOutbound)
            .catch((): void => {});
          this.ports.onNodesRefresh(false);
        }
        this.errorKey = userErrorKey(hot.code);
        this.emit();
        this.ports.onShow('message', this.userErrorText);
        return;
      }
      const willRestartVpn = decision.action === 'apply';
      if (willRestartVpn) {
        // A settings edit cannot implicitly activate a different catalog revision.
        if (runningRef && runningRef !== selectedRef) {
          this.errorKey = userErrorKey('profile_apply_required');
          this.emit();
          if (resolvedPolicy.dnsStrategy !== this.dnsStrategy) {
            this.ports.onShow('message', 'session.profile_apply_required');
          }
          return;
        }
        const canReload = (): boolean => sameSession() && sameTarget() && runningRef === selectedRef;
        if (!runningRef || !canReload() || !this.ports.client.reload) {
          this.errorKey = userErrorKey('not_running');
          this.emit();
          this.ports.onShow('message', tr('policy_wait'));
          return;
        }
        const pending = this.reservePendingSelection(activeRouting);
        if (pending) {
          if (!await pending || !canReload() || this.lifecycle.generation !== generation ||
            this.activeProfileRouting() !== activeRouting) return;
          this.reservedSelector = '';
          resolvedPolicy = { ...resolvedPolicy, globalOutbound: this.currentPolicy().globalOutbound };
        }
        this.policyReloadInFlight = true;
        try {
          const result = await this.reloadTarget('policy', resolvedPolicy, selectedRef, captured);
          if (result !== 'restart' || !canReload()) return;
        } finally {
          this.policyReloadInFlight = false;
        }
      }
      // The Extension already prepared an online change before requesting a rebuild.
      const canSwitch = (): boolean => sameTarget() && generation === this.lifecycle.generation &&
        (willRestartVpn ? sameSession() : !this.hasExistingVpnSession());
      const steps = this.restartSteps(selectedRef, resolvedPolicy, captured);
      const ports: PolicySwitchPorts = {
        setBusy: (busy: boolean): void => {
          if (willRestartVpn || !busy) {
            this.policyRestarting = busy;
            this.emit();
          }
        },
        validate: (): Promise<boolean> => willRestartVpn ? Promise.resolve(canSwitch()) :
          this.validatePolicyChange(resolvedPolicy, selectedRef, canSwitch),
        state: (): PolicySwitchState => !canSwitch() ? 'unstable' : willRestartVpn ? 'connected' : 'idle',
        stop: (): Promise<boolean> => {
          this.errorKey = '';
          this.emit();
          this.ports.onShow('message',
            `policy.restarting mode=${resolvedPolicy.routingMode} dns=${resolvedPolicy.dnsStrategy}`);
          return steps.stop();
        },
        settle: steps.settle,
        start: steps.start,
        select: (policy: SessionPolicy): void => {
          this.routingMode = policy.routingMode;
          this.dnsStrategy = policy.dnsStrategy;
          if (this.selectedProfileRouting?.globalSelection !== 'shared' || policy.globalOutbound.length > 0) {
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
        this.foreground.arm();
        this.emit();
      }
    }
  }
}
