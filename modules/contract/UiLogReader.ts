import { LogEntry, LogPage, MAX_LOG_LIMIT } from './ControlProtocol';

// Bound the UI independently of the core ring. Keep at most two display batches.
const MAX_PAGES = 4;
const HISTORY_LIMIT = 2 * MAX_PAGES * MAX_LOG_LIMIT;
const IDLE_MS = 2000;

export interface UiLogState {
  source?: 'service' | 'cache';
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
  clearThrough?: (cursor: number) => Promise<LogPage>;
}

function checkPage(page: LogPage, after: number): void {
  if (page.entries.length === 0 && page.dropped !== 0) {
    throw new Error('invalid_log_gap');
  }
  let seq = Math.max(after, page.clearedThrough ?? 0) + page.dropped;
  for (const entry of page.entries) {
    if (entry.seq !== ++seq) throw new Error('invalid_log_sequence');
  }
  if (page.nextSeq !== seq) throw new Error('invalid_log_cursor');
}

export class UiLogReader {
  private epoch: string = '';
  private cursor: number = 0;
  private floor: number = 0;
  private clearing: boolean = false;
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
    this.floor = 0;
    this.clearWindow(false);
  }

  async clearDisplay(): Promise<void> {
    if (this.clearing) return;
    const epoch = this.ports.activeEpoch();
    const cursor = this.cursor;
    if (epoch && this.ports.clearThrough && cursor > 0) {
      if (epoch !== this.epoch) throw new Error('log_session_changed');
      this.clearing = true;
      try {
        const result = await this.ports.clearThrough(cursor);
        if (this.epoch !== epoch || (result.clearedThrough ?? 0) < cursor) throw new Error('clear_failed');
      } finally {
        this.clearing = false;
      }
      // A refresh may have completed during the acknowledgement. Re-read any newer rows.
      this.cursor = cursor;
    }
    this.clear();
  }

  clear(): void {
    this.floor = this.cursor;
    this.generation++;
    this.pending = false;
    this.cancelTimer();
    this.clearWindow(true);
    this.schedule(IDLE_MS);
  }

  // Only called after confirmation. Never change the display cursor or follow a moving tail.
  async exportSnapshot(): Promise<UiLogState> {
    const epoch = this.ports.activeEpoch();
    if (this.clearing) throw new Error('clear_pending');
    if (!epoch) {
      return { entries: this.state.entries, missed: this.state.missed, failed: this.state.failed,
        cleared: this.state.cleared, source: 'cache' };
    }
    this.observeEpoch(epoch);
    const generation = this.generation;
    const entries: LogEntry[] = [];
    let cursor = this.floor;
    let end: number | undefined = undefined;
    let missed = 0;
    const deadline = Date.now() + 5000;
    for (let i = 0; i < 64; i++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let page: LogPage;
      let timer: number | undefined = undefined;
      try {
        const timeout = new Promise<LogPage>((_resolve, reject): void => {
          timer = setTimeout((): void => { reject(new Error('log_export_timeout')); }, remaining);
        });
        page = await Promise.race([this.ports.pull(cursor, MAX_LOG_LIMIT), timeout]);
        checkPage(page, cursor);
      } catch (_error) {
        if (generation !== this.generation || epoch !== this.ports.activeEpoch()) throw new Error('log_session_changed');
        break;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      if (generation !== this.generation || epoch !== this.ports.activeEpoch() ||
        (i > 0 && (page.clearedThrough ?? 0) > cursor)) throw new Error('log_session_changed');
      if (end === undefined) end = page.latestSeq ?? page.nextSeq;
      if (page.latestSeq === undefined || page.latestSeq < end) break;
      missed += Math.min(page.dropped, Math.max(0, end - cursor));
      for (const entry of page.entries) {
        if (entry.seq <= end) entries.push(entry);
      }
      cursor = page.nextSeq;
      if (cursor >= end) {
        return { entries, missed, failed: false, cleared: false, source: 'service' };
      }
      if (page.entries.length === 0) break;
    }
    return { entries, missed, failed: true, cleared: false, source: 'service' };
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
          page.latestSeq - Math.max(cursor, page.clearedThrough ?? 0) - page.dropped > MAX_PAGES * MAX_LOG_LIMIT) {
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
