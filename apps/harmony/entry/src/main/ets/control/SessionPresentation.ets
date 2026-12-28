import {
  ConnectionStatus, DnsStrategy, ProfileSwitchState, ProfileRoutingCapabilities, RoutingMode, ServiceSnapshot,
  SessionBusyFlags, sessionCommandBusy, sessionVisiblyBusy, UiSessionCoordinator, UiSessionState
} from '@proxypane/contract';
import { ProfileSnapshot } from './ProfileCatalog';
import { ProfileMeta } from '@proxypane/profile-store';

export type ProfileNotice = '' | 'in_use' | 'profile_switching' | 'profile_reconnecting' |
  'profile_not_applied' | 'profile_update_not_applied';

// Traffic and time are read only by the home view. Do not invalidate the navigation
// destinations by replacing a whole session object on each tick.
@ObservedV2
export class HomeTraffic {
  @Trace uptimeText: string = '00:00:00';
  @Trace available: boolean = false;
  @Trace rxRateText: string = '—';
  @Trace rxTotalText: string = '—';
  @Trace txRateText: string = '—';
  @Trace txTotalText: string = '—';

  update(state: UiSessionState): void {
    this.uptimeText = state.uptimeText;
    this.available = state.trafficAvailable;
    this.rxRateText = state.rxRateText;
    this.rxTotalText = state.rxTotalText;
    this.txRateText = state.txRateText;
    this.txTotalText = state.txTotalText;
  }
}

@ObservedV2
export class SessionPresentation implements SessionBusyFlags {
  @Trace connectionStatus: ConnectionStatus = 'disconnected';
  @Trace snapshotView: ServiceSnapshot | undefined = undefined;
  @Trace connectBusy: boolean = false;
  @Trace stopBusy: boolean = false;
  @Trace switchingPolicy: boolean = false;
  @Trace policyRestarting: boolean = false;
  @Trace profileSwitch: ProfileSwitchState | undefined = undefined;
  @Trace homeProfileId: string = '';
  @Trace runningProfileRef: string = '';
  @Trace routingMode: RoutingMode = 'rule';
  @Trace dnsStrategy: DnsStrategy = 'profile';
  @Trace globalOutbound: string = '';
  @Trace userErrorText: string = '';
  @Trace homeErrorKind: string = '';
  @Trace serviceEndedAbnormal: boolean = false;
  @Trace displayStatus: ConnectionStatus = 'disconnected';
  @Trace activeRouting: ProfileRoutingCapabilities | undefined = undefined;
  @Trace active: boolean = false;
  @Trace canStart: boolean = false;
  @Trace canCancel: boolean = false;
  @Trace canStop: boolean = false;

  online(): boolean {
    return this.connectionStatus === 'connected' && this.snapshotView?.phase === 'session' &&
      this.snapshotView.session.state === 'Connected';
  }

  // Stopping can still identify the card, but no longer confirms an active profile for the pickers.
  get runningProfileId(): string {
    return this.online() ? this.homeProfileId : '';
  }

  showSelection(): boolean {
    if (this.connectionStatus === 'syncing') return false;
    if (this.connectionStatus !== 'connected' || this.displayStatus === 'connecting') return true;
    const snap = this.snapshotView;
    return snap?.session.error === 'none' && (snap.session.state === 'Starting' ||
      (snap.phase === 'ending' && snap.session.state === 'Idle'));
  }

  homeProfile(catalog: ProfileSnapshot): ProfileMeta | undefined {
    return this.showSelection() ? catalog.selected : catalog.find(this.homeProfileId);
  }

  profileMismatch(catalog: ProfileSnapshot): boolean {
    if (!this.runningProfileId || !catalog.selectedRef) return false;
    return this.runningProfileId !== catalog.selectedProfileId ||
      (this.runningProfileRef.length > 0 && this.runningProfileRef !== catalog.selectedRef);
  }

  // A failed handoff alone cannot tell us whether another revision is still running.
  profileNotice(id: string, catalog: ProfileSnapshot): ProfileNotice {
    const selected = id === catalog.selectedProfileId;
    if (this.profileSwitch?.id === catalog.selectedProfileId) {
      if (this.profileSwitch.phase === 'switching') return selected ? 'profile_switching' : '';
      if (this.profileSwitch.phase === 'reconnecting') return selected ? 'profile_reconnecting' : '';
    }
    if (!this.profileMismatch(catalog)) return '';
    if (!selected) return id === this.runningProfileId ? 'in_use' : '';
    if (catalog.selected?.status === 'unreadable') return '';
    return id === this.runningProfileId ? 'profile_update_not_applied' : 'profile_not_applied';
  }

  canSelectProfile(id: string, catalog: ProfileSnapshot): boolean {
    return !catalog.writeBlocked && (id !== catalog.selectedProfileId || this.profileMismatch(catalog));
  }

  globalSupported(): boolean {
    return this.activeRouting?.globalSupported ?? true;
  }

  directSupported(): boolean {
    return this.activeRouting?.directSupported ?? true;
  }

  showBusy(): boolean {
    return sessionVisiblyBusy(this);
  }

  // A live profile reload locks writes while the existing tunnel keeps serving traffic.
  dimHomeControls(): boolean {
    return this.stopBusy || this.policyRestarting ||
      (this.connectBusy && (!this.online() || this.profileSwitch?.phase === 'reconnecting'));
  }

  busy(): boolean {
    return sessionCommandBusy(this);
  }

  // Keep the enabled state and click route consistent, including during cancellation.
  powerAction(coreLinked: boolean): 'start' | 'stop' | 'disabled' {
    if (this.stopBusy) return 'disabled';
    if (this.online()) return this.canStop ? 'stop' : 'disabled';
    if (this.canCancel || (this.canStop && !this.canStart)) return 'stop';
    return this.canStart && coreLinked ? 'start' : 'disabled';
  }

  update(state: UiSessionState, coordinator: UiSessionCoordinator): void {
    this.connectionStatus = state.connectionStatus;
    this.snapshotView = state.snapshotView;
    this.connectBusy = state.connectBusy;
    this.stopBusy = state.stopBusy;
    this.switchingPolicy = state.switchingPolicy;
    this.policyRestarting = state.policyRestarting;
    // The coordinator retains the last known revision while IPC recovers.
    const snap = state.snapshotView;
    const identified = state.connectionStatus === 'connected' && snap?.phase === 'session' &&
      (snap.session.state === 'Connected' || snap.session.state === 'Stopping') &&
      snap.session.error === 'none' && state.runningProfileRef.length > 0 && snap.profileRef === state.runningProfileRef;
    this.homeProfileId = identified ? state.runningProfileId : '';
    this.runningProfileRef = this.runningProfileId ? state.runningProfileRef : '';
    this.active = coordinator.isVpnSessionActive();
    this.profileSwitch = state.profileSwitch?.phase === 'failed' && this.active && !this.runningProfileRef ?
      undefined : state.profileSwitch;
    this.routingMode = state.routingMode;
    this.dnsStrategy = state.dnsStrategy;
    this.globalOutbound = state.globalOutbound;
    this.userErrorText = state.userErrorText;
    this.homeErrorKind = state.homeErrorKind;
    this.serviceEndedAbnormal = state.serviceEndedAbnormal;
    this.displayStatus = coordinator.effectiveStatus();
    this.activeRouting = coordinator.activeProfileRouting();
    this.canCancel = coordinator.canCancelUi();
    this.canStop = coordinator.canStopUi();
  }
}
