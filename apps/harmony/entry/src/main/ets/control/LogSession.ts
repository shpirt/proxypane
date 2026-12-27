import {
  formatClockTime, formatLogLevel, LogPage, LogRow, ProcessGroup, UiLogReader, UiLogState
} from '@proxypane/contract';

interface LogSessionPorts {
  now?: () => number;
  activeEpoch: () => string;
  pull: (afterSeq: number, limit: number) => Promise<LogPage>;
  clearThrough?: (cursor: number) => Promise<LogPage>;
  foreground: () => boolean;
  readHistory: () => ProcessGroup[];
  clearHistory: () => void;
  onPublishError?: (error: unknown) => void;
}

export interface HistoryView {
  groups: ProcessGroup[];
  failed: boolean;
  liveKey: string;
}

type LogListener = (view: UiLogState) => void;
type HistoryListener = (view: HistoryView) => void;

// A single reader survives navigation. Destinations own only their subscriptions and filters.
export class LogSession {
  readonly reader: UiLogReader;
  automatic: boolean = false;
  private window: UiLogState = { entries: [], missed: 0, failed: false, cleared: false };
  private readonly windows: Set<LogListener> = new Set<LogListener>();
  private readonly panels: Set<HistoryListener> = new Set<HistoryListener>();
  private liveKey: string = '';
  private groups: ProcessGroup[] = [];
  private disposed: boolean = false;
  private readonly ports: LogSessionPorts;

  constructor(ports: LogSessionPorts) {
    this.ports = ports;
    this.reader = new UiLogReader({
      activeEpoch: (): string => this.disposed ? '' : ports.activeEpoch(),
      now: ports.now,
      pull: ports.pull,
      clearThrough: ports.clearThrough,
      publish: (view: UiLogState): void => {
        this.window = view;
        this.windows.forEach((listener: LogListener): void => { listener(view); });
      },
      onPublishError: ports.onPublishError
    });
  }

  get snapshot(): UiLogState {
    return this.window;
  }

  watchWindow(listener: LogListener): () => void {
    if (!this.disposed) {
      this.windows.add(listener);
      listener(this.window);
    }
    return (): void => { this.windows.delete(listener); };
  }

  resume(): void {
    if (!this.automatic && !this.window.cleared && this.window.entries.length === 0) {
      this.reader.refresh();
    } else {
      this.reader.resume(this.automatic);
    }
  }

  setAutomatic(enabled: boolean): void {
    this.automatic = enabled;
    if (enabled) this.reader.resume(true);
    else this.reader.pause();
  }

  watchHistory(listener: HistoryListener): () => void {
    if (!this.disposed) {
      this.panels.add(listener);
      this.refreshHistory();
    }
    return (): void => { this.panels.delete(listener); };
  }

  refreshHistory(key?: string): HistoryView | undefined {
    if (this.disposed) return;
    if (key !== undefined) this.liveKey = key;
    if (!this.panels.size || !this.ports.foreground()) return;
    let failed = false;
    try {
      this.groups = this.ports.readHistory();
    } catch (_error) {
      failed = true;
    }
    const view: HistoryView = { groups: this.groups, failed: failed, liveKey: this.liveKey };
    this.panels.forEach((listener: HistoryListener): void => { listener(view); });
    return view;
  }

  clearHistory(): void {
    try {
      this.ports.clearHistory();
      // A failed read after a confirmed deletion must not restore the old groups.
      this.groups = [];
    } finally {
      this.refreshHistory();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.windows.clear();
    this.panels.clear();
    this.reader.stop();
  }
}

// Keep the raw kernel text for copying, with exactly the same matches as the list.
export function copyLogRows(rows: LogRow[]): string {
  return rows.map((row: LogRow): string =>
    formatClockTime(row.entry.tsMs, true) + ' ' + formatLogLevel(row.entry.level) + ' ' + row.entry.text).join('\n');
}
