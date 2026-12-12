import { ConnectionView } from '@proxypane/contract';

interface EntryPorts {
  syncConnections: () => void;
  resumeSession: () => void;
  pauseSession: () => void;
  refreshPermission: () => void;
  refreshProcessHistory: () => void;
  resumeLogs: () => void;
  stopLogs: () => void;
  disposeLogs: () => void;
}

// The entry page and EntryAbility can report the same transition in either order.
// Navigation visibility is separate: a foreground app may still have a hidden log page.
export class EntryLifecycle {
  private phase: 'initial' | 'foreground' | 'background' | 'disposed' = 'initial';
  private rootVisible: boolean = true;
  private connectionsVisible: boolean = false;
  private logsVisible: boolean = false;

  constructor(private readonly ports: EntryPorts) {}

  get disposed(): boolean {
    return this.phase === 'disposed';
  }

  get foreground(): boolean {
    return this.phase === 'foreground' || this.phase === 'initial';
  }

  get logsActive(): boolean {
    return this.foreground && this.logsVisible;
  }

  show(): void {
    if (this.disposed || this.phase === 'foreground') return;
    this.phase = 'foreground';
    this.ports.syncConnections();
    this.ports.refreshPermission();
    this.ports.resumeSession();
    if (this.logsVisible) this.ports.resumeLogs();
  }

  readonly onAbilityForeground = (): void => {
    if (this.disposed) return;
    this.show();
    // Only this signal follows the lifecycle log append, even when onPageShow ran first.
    this.ports.refreshProcessHistory();
  };

  readonly hide = (): void => {
    if (!this.foreground) return;
    this.phase = 'background';
    if (this.logsVisible) this.ports.stopLogs();
    this.ports.syncConnections();
    this.ports.pauseSession();
  };

  setLogsVisible(visible: boolean): void {
    if (this.disposed || this.logsVisible === visible) return;
    this.logsVisible = visible;
    if (!this.foreground) return;
    if (visible) this.ports.resumeLogs();
    else this.ports.stopLogs();
  }

  setRootVisible(visible: boolean): void {
    if (this.disposed || this.rootVisible === visible) return;
    this.rootVisible = visible;
    this.ports.syncConnections();
  }

  setConnectionsVisible(visible: boolean): void {
    if (this.disposed || this.connectionsVisible === visible) return;
    this.connectionsVisible = visible;
    this.ports.syncConnections();
  }

  connectionView(tab: number, paused: boolean): ConnectionView {
    if (!this.foreground) return 'hidden';
    if (this.connectionsVisible) return paused ? 'paused' : 'list';
    return this.rootVisible && (tab === 0 || tab === 3) ? 'summary' : 'hidden';
  }

  dispose(): void {
    if (this.disposed) return;
    this.phase = 'disposed';
    this.ports.disposeLogs();
  }
}
