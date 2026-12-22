import { LogEntry, LogPage, MAX_LOG_LIMIT } from './ControlProtocol';

// Bound the UI independently of the core ring. Keep at most two display batches.
const MAX_PAGES = 4;
const HISTORY_LIMIT = 2 * MAX_PAGES * MAX_LOG_LIMIT;
const IDLE_MS = 2000;

export interface UiLogState {
  entries: LogEntry[];
  missed: number;
  failed: boolean;
  cleared: boolean;
}

export interface UiLogPorts {
  // Empty while the page is hidden or the service is unavailable.
  activeEpoch: () => string;
  pull: (afterSeq: number, limit: number) => Promise<LogPage>;
  publish: (state: UiLogState) => void;
}

function checkPage(page: LogPage, after: number): void {
  if (page.entries.length === 0 && page.dropped !== 0) {
    throw new Error('invalid_log_gap');
  }
  let seq = after + page.dropped;
  for (const entry of page.entries) {
    if (entry.seq !== ++seq) throw new Error('invalid_log_sequence');
  }
  if (page.nextSeq !== seq) throw new Error('invalid_log_cursor');
}

export class UiLogReader {
  private epoch: string = '';
  private cursor: number = 0;
  private state: UiLogState = { entries: [], missed: 0, failed: false, cleared: false };
  private generation: number = 0;
  private timer: number | undefined = undefined;
  private automatic: boolean = false;
  private readingGeneration: number = -1;
  private loaded: boolean = false;
  private pending: boolean = false;

  constructor(private readonly ports: UiLogPorts) {}

  // A new service owns a new sequence space, even if the user isn't looking at the log page.
  // Keep the last snapshot available for read-only inspection when the service ends.
  observeEpoch(epoch: string): void {
    if (!epoch || epoch === this.epoch) return;
    if (this.epoch) this.reset();
    this.epoch = epoch;
  }

  resume(automatic: boolean): void {
    const epoch = this.ports.activeEpoch();
    if (!epoch) return;
    this.observeEpoch(epoch);
    if (this.automatic || (!automatic && this.loaded)) return;
    this.automatic = automatic;
    this.refresh();
  }

  stop(): void {
    this.automatic = false;
    this.generation++;
    this.pending = false;
    this.cancelTimer();
  }

  reset(): void {
    this.stop();
    this.epoch = '';
    this.cursor = 0;
    this.clearWindow(false);
  }

  clear(): void {
    // Clear only the display. A late reply may neither refill it nor advance its cursor.
    this.generation++;
    this.pending = false;
    this.cancelTimer();
    this.clearWindow(true);
    this.schedule(IDLE_MS);
  }

  private clearWindow(cleared: boolean): void {
    this.loaded = cleared;
    this.state = { entries: [], missed: 0, failed: false, cleared };
    this.ports.publish(this.state);
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private schedule(delay: number): void {
    if (!this.automatic) return;
    this.timer = setTimeout((): void => {
      this.timer = undefined;
      this.refresh();
    }, delay);
  }

  refresh(): void {
    const epoch = this.ports.activeEpoch();
    if (!epoch) {
      this.stop();
      return;
    }
    this.observeEpoch(epoch);
    this.cancelTimer();
    // Reopening an empty window starts a new one-shot read. Retry it after transport recovery.
    if (!this.state.cleared && this.state.entries.length === 0) this.loaded = false;
    if (this.readingGeneration >= 0) {
      this.pending = this.readingGeneration !== this.generation;
      return;
    }
    this.readingGeneration = this.generation;
    this.read(epoch, this.generation);
  }

  private async read(epoch: string, generation: number): Promise<void> {
    const batch: LogEntry[] = [];
    let cursor = this.cursor;
    let missed = 0;
    let failed = false;
    try {
      for (let i = 0; i < MAX_PAGES; i++) {
        let page = await this.ports.pull(cursor, MAX_LOG_LIMIT);
        if (generation !== this.generation || epoch !== this.ports.activeEpoch()) break;
        checkPage(page, cursor);
        // A cold page or a long pause must not strand manual refresh at the oldest entries.
        // Seek once per round. Later appends cannot keep this loop chasing a moving end.
        if (i === 0 && page.latestSeq !== undefined &&
          page.latestSeq - cursor - page.dropped > MAX_PAGES * MAX_LOG_LIMIT) {
          const seek = page.latestSeq - MAX_PAGES * MAX_LOG_LIMIT;
          const tail = await this.ports.pull(seek, MAX_LOG_LIMIT);
          if (generation !== this.generation || epoch !== this.ports.activeEpoch()) break;
          checkPage(tail, seek);
          missed += page.dropped;
          page = tail;
        }
        cursor = page.nextSeq;
        missed += page.dropped;
        batch.push(...page.entries);
        if (page.entries.length < MAX_LOG_LIMIT) break;
      }
    } catch (_error) {
      failed = true;
    }
    this.readingGeneration = -1;
    if (generation === this.generation && epoch === this.ports.activeEpoch()) {
      this.loaded = true;
      // Commit successful pages even if the next failed. Never advance past an unpublished batch.
      if (batch.length > 0 || failed !== this.state.failed) {
        this.cursor = cursor;
        this.state = {
          entries: this.state.entries.concat(batch).slice(-HISTORY_LIMIT),
          missed: this.state.missed + missed,
          failed,
          cleared: this.state.cleared && batch.length === 0
        };
        this.ports.publish(this.state);
      }
      if (!this.pending) {
        const delay = failed || batch.length === 0 ? IDLE_MS : (batch.length >= MAX_LOG_LIMIT ? 250 : 1000);
        this.schedule(delay);
      }
    }
    if (this.pending) {
      this.pending = false;
      this.refresh();
    }
  }
}
