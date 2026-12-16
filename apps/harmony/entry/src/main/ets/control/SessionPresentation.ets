import {
  ConnectionStatus, DnsStrategy, ProfileRoutingCapabilities, RoutingMode, ServiceSnapshot,
  UiSessionCoordinator, UiSessionState
} from '@proxypane/contract';

// Traffic and time are read only by the home view. Do not invalidate the navigation
// destinations by replacing a whole session object on each tick.
@Observed
export class HomeTraffic {
  uptimeText: string = '00:00:00';
  available: boolean = false;
  rxRateText: string = '—';
  rxTotalText: string = '—';
  txRateText: string = '—';
  txTotalText: string = '—';

  update(state: UiSessionState): void {
    this.uptimeText = state.uptimeText;
    this.available = state.trafficAvailable;
    this.rxRateText = state.rxRateText;
    this.rxTotalText = state.rxTotalText;
    this.txRateText = state.txRateText;
    this.txTotalText = state.txTotalText;
  }
}

@Observed
export class SessionPresentation {
  connectionStatus: ConnectionStatus = 'disconnected';
  snapshotView: ServiceSnapshot | undefined = undefined;
  connectBusy: boolean = false;
  stopBusy: boolean = false;
  switchingPolicy: boolean = false;
  policyRestarting: boolean = false;
  runningProfileId: string = '';
  routingMode: RoutingMode = 'rule';
  dnsStrategy: DnsStrategy = 'profile';
  globalOutbound: string = '';
  userErrorText: string = '';
  homeErrorKind: string = '';
  serviceEndedAbnormal: boolean = false;
  displayStatus: ConnectionStatus = 'disconnected';
  activeRouting: ProfileRoutingCapabilities | undefined = undefined;
  active: boolean = false;
  canStart: boolean = false;
  canCancel: boolean = false;
  canStop: boolean = false;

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
    return this.connectBusy || this.stopBusy || this.policyRestarting;
  }

  busy(): boolean {
    return this.connectBusy || this.stopBusy || this.switchingPolicy;
  }

  update(state: UiSessionState, coordinator: UiSessionCoordinator): void {
    this.connectionStatus = state.connectionStatus;
    this.snapshotView = state.snapshotView;
    this.connectBusy = state.connectBusy;
    this.stopBusy = state.stopBusy;
    this.switchingPolicy = state.switchingPolicy;
    this.policyRestarting = state.policyRestarting;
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
    this.canStop = coordinator.showStopEnabled();
  }
}
