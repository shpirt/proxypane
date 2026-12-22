import {
  ConnectionStatus, DnsStrategy, ProfileSwitchState, ProfileRoutingCapabilities, RoutingMode, ServiceSnapshot,
  SessionBusyFlags, sessionCommandBusy, sessionVisiblyBusy, UiSessionCoordinator, UiSessionState
} from '@proxypane/contract';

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
  @Trace runningProfileId: string = '';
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

  globalSupported(): boolean {
    return this.activeRouting?.globalSupported ?? true;
  }

  directSupported(): boolean {
    return this.activeRouting?.directSupported ?? true;
  }

  showBusy(): boolean {
    return sessionVisiblyBusy(this);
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
    this.profileSwitch = state.profileSwitch;
    this.runningProfileId = state.runningProfileId;
    this.routingMode = state.routingMode;
    this.dnsStrategy = state.dnsStrategy;
    this.globalOutbound = state.globalOutbound;
    this.userErrorText = state.userErrorText;
    this.homeErrorKind = state.homeErrorKind;
    this.serviceEndedAbnormal = state.serviceEndedAbnormal;
    this.displayStatus = coordinator.effectiveStatus();
    this.activeRouting = coordinator.activeProfileRouting();
    this.active = coordinator.isVpnSessionActive();
    this.canCancel = coordinator.canCancelUi();
    this.canStop = coordinator.canStopUi();
  }
}
