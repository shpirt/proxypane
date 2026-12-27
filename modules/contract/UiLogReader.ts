import { LogEntry, LogMode, LogPage, MAX_LOG_LIMIT } from './ControlProtocol';

// Bound the UI independently of the core ring. Keep at most two display batches.
const MAX_PAGES = 4;
const EXPORT_PAGES = 64;
const HISTORY_LIMIT = 2 * MAX_PAGES * MAX_LOG_LIMIT;
const IDLE_MS = 2000;

export interface UiLogState {
  source?: 'service' | 'cache' | 'mixed';
  mode?: LogMode;
  entries: LogEntry[];
  missed: number;
  failed: boolean;
  // Only automatic updates of a usable window (including an empty one). Pausing resets the streak.
  automaticFailures?: number;
  cleared: boolean;
}

export interface UiLogPorts {
  now?: () => number;
  // Empty while the page is hidden or the service is unavailable.
  activeEpoch: () => string;
  pull: (afterSeq: number, limit: number) => Promise<LogPage>;
  publish: (state: UiLogState) => void;
  onPublishError?: (error: unknown) => void;
  clearThrough?: (cursor: number) => Promise<LogPage>;
}

// Keep only sequence metadata. A clear may cut through a previously
// published gap even after the neighboring rows have left the display.
interface LogGap {
  last: number;
  count: number;
}

function recordGap(gaps: LogGap[], page: LogPage): void {
  if (page.dropped > 0) gaps.push({ last: page.nextSeq - page.entries.length, count: page.dropped });
}

function countGaps(gaps: LogGap[], floor: number, end: number = Number.MAX_SAFE_INTEGER): number {
  let count = 0;
  for (const gap of gaps) {
    count += Math.max(0, Math.min(end, gap.last) - Math.max(floor, gap.last - gap.count));
  }
  return count;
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
  private gaps: LogGap[] = [];
  private clearing: boolean = false;
  private state: UiLogState = { entries: [], missed: 0, failed: false, cleared: false };
  private exportGeneration: number = 0;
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
    this.exportGeneration++;
    this.pause();
  }

  private invalidateRead(): void {
    this.generation++;
    this.pending = false;
    this.cancelTimer();
  }

  pause(): void {
    this.automatic = false;
    this.invalidateRead();
    if (this.state.automaticFailures) {
      // Keep the failure for diagnostics without turning it into a manual continuation.
      this.state = { ...this.state, automaticFailures: 0 };
      this.publish();
    }
  }

  reset(): void {
    // Publish only the new epoch's empty window, never a paused copy of the old one.
    this.exportGeneration++;
    this.automatic = false;
    this.invalidateRead();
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
      this.exportGeneration++;
      this.clearing = true;
      try {
        const result = await this.ports.clearThrough(cursor);
        if (this.epoch !== epoch || (result.clearedThrough ?? 0) < cursor) throw new Error('clear_failed');
        this.floor = Math.max(this.floor, result.clearedThrough ?? cursor);
      } finally {
        this.clearing = false;
      }
      // A refresh may have completed during the acknowledgement. Re-read any newer rows.
      this.cursor = Math.max(cursor, this.floor);
    }
    this.clear();
  }

  clear(): void {
    this.exportGeneration++;
    this.floor = this.cursor;
    this.invalidateRead();
    this.clearWindow(true);
    this.schedule(IDLE_MS);
  }

  // A different client may have cleared the service while this page was suspended.
  private acceptFloor(page: LogPage): void {
    const floor = page.clearedThrough ?? 0;
    if (floor <= this.floor) return;
    this.floor = floor;
    this.cursor = Math.max(this.cursor, floor);
    const entries = this.state.entries.filter((row: LogEntry): boolean => row.seq > floor);
    this.gaps = this.gaps.filter((gap: LogGap): boolean => gap.last > floor);
    this.state = { ...this.state, entries, missed: countGaps(this.gaps, floor), cleared: entries.length === 0 };
    this.publish();
  }

  // Only a service clear may move the display cursor. Never follow a moving tail.
  async exportSnapshot(): Promise<UiLogState> {
    const epoch = this.ports.activeEpoch();
    if (this.clearing) throw new Error('clear_pending');
    if (!epoch) {
      return { entries: this.state.entries, missed: this.state.missed, failed: this.state.failed,
        cleared: this.state.cleared, source: 'cache' };
    }
    this.observeEpoch(epoch);
    const generation = this.exportGeneration;
    const cache = this.state.entries;
    const cachedGaps = this.gaps;
    const cacheFloor = this.floor;
    let floor = cacheFloor;
    let mode: LogMode | undefined = undefined;
    const entries: LogEntry[] = [];
    let cursor = this.floor;
    let end: number | undefined = undefined;
    let missed = 0;
    const now = this.ports.now ?? ((): number => Date.now());
    const deadline = now() + 5000;
    for (let i = 0; i < EXPORT_PAGES; i++) {
      const remaining = deadline - now();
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
        if (generation !== this.exportGeneration || floor !== this.floor || epoch !== this.ports.activeEpoch()) throw new Error('log_session_changed');
        break;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      if (generation !== this.exportGeneration || epoch !== this.ports.activeEpoch()) {
        throw new Error('log_session_changed');
      }
      // A concurrent display refresh can observe a newer clear before our first
      // reply settles. Its gap count belongs to the old request boundary.
      if (end === undefined && this.floor > Math.max(cacheFloor, page.clearedThrough ?? 0)) {
        throw new Error('log_session_changed');
      }
      this.acceptFloor(page);
      if (end === undefined) {
        floor = this.floor;
        cursor = floor;
        end = page.latestSeq ?? page.nextSeq;
      }
      if (floor !== this.floor || floor > page.nextSeq) {
        throw new Error('log_session_changed');
      }
      if (now() >= deadline || page.latestSeq === undefined || page.latestSeq < end) break;
      if (i === 0) mode = page.mode;
      missed += Math.min(page.dropped, Math.max(0, end - cursor));
      for (const entry of page.entries) {
        if (entry.seq > floor && entry.seq <= end) entries.push(entry);
      }
      cursor = page.nextSeq;
      if (cursor >= end) {
        return { entries, missed, failed: false, cleared: false, source: 'service', mode };
      }
      if (page.entries.length === 0) break;
    }
    // Successful pages already cover every sequence through cursor (including known
    // overwrites). Append only the disjoint, bounded tail visible at confirmation.
    const tail = cache.filter((row: LogEntry): boolean =>
      row.seq > cursor && (end === undefined || row.seq <= end));
    // A late first response can supply a clear watermark but no usable records.
    missed += countGaps(cachedGaps, cursor, end);
    return { entries: entries.concat(tail).slice(-EXPORT_PAGES * MAX_LOG_LIMIT), missed, failed: true, cleared: false, mode,
      source: cursor === floor ? 'cache' : tail.length > 0 ? 'mixed' : 'service' };
  }

  private clearWindow(cleared: boolean): void {
    this.loaded = cleared;
    this.gaps = [];
    this.state = { entries: [], missed: 0, failed: false, cleared };
    this.publish();
  }

  private publish(): void {
    try {
      this.ports.publish(this.state);
    } catch (error) {
      try {
        this.ports.onPublishError?.(error);
      } catch (_callbackError) {
        // Publish error reporting must never break log refresh or teardown.
      }
    }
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
    if (!this.automatic && !this.state.cleared && this.state.entries.length === 0) this.loaded = false;
    if (this.readingGeneration >= 0) {
      this.pending = this.readingGeneration !== this.generation;
      return;
    }
    this.readingGeneration = this.generation;
    void this.read(epoch, this.generation);
  }

  private async read(epoch: string, generation: number): Promise<void> {
    const batch: LogEntry[] = [];
    let cursor = this.cursor;
    // Keep at most one gap per page (including the optional tail seek). A
    // concurrent export may advance the clear boundary before publication.
    const gaps: LogGap[] = [];
    let failed = false;
    try {
      for (let i = 0; i < MAX_PAGES; i++) {
        let page = await this.ports.pull(cursor, MAX_LOG_LIMIT);
        if (generation !== this.generation || epoch !== this.ports.activeEpoch()) break;
        checkPage(page, cursor);
        this.acceptFloor(page);
        // A cold page or a long pause must not strand manual refresh at the oldest entries.
        // Seek once per round. Later appends cannot keep this loop chasing a moving end.
        if (i === 0 && page.latestSeq !== undefined &&
          page.latestSeq - Math.max(cursor, page.clearedThrough ?? 0) - page.dropped > MAX_PAGES * MAX_LOG_LIMIT) {
          const seek = page.latestSeq - MAX_PAGES * MAX_LOG_LIMIT;
          const tail = await this.ports.pull(seek, MAX_LOG_LIMIT);
          if (generation !== this.generation || epoch !== this.ports.activeEpoch()) break;
          checkPage(tail, seek);
          this.acceptFloor(tail);
          recordGap(gaps, page);
          page = tail;
        }
        cursor = page.nextSeq;
        recordGap(gaps, page);
        batch.push(...page.entries);
        if (page.entries.length < MAX_LOG_LIMIT) break;
      }
    } catch (_error) {
      failed = true;
    }
    this.readingGeneration = -1;
    if (generation === this.generation && epoch === this.ports.activeEpoch()) {
      this.loaded = this.loaded || !failed || batch.length > 0 || this.state.cleared;
      // Commit successful pages even if the next failed. Never advance past an unpublished batch.
      const fresh = batch.filter((row: LogEntry): boolean => row.seq > this.floor);
      const automaticFailures = failed && this.automatic && this.loaded ?
        Math.min(2, (this.state.automaticFailures ?? 0) + 1) : undefined;
      if (fresh.length > 0 || failed !== this.state.failed || automaticFailures !== this.state.automaticFailures) {
        // Replace the array so an export retains the snapshot taken at confirmation.
        if (gaps.length > 0) this.gaps = this.gaps.concat(gaps).slice(-HISTORY_LIMIT);
        this.cursor = Math.max(this.floor, cursor);
        this.state = {
          entries: this.state.entries.concat(fresh).slice(-HISTORY_LIMIT),
          missed: countGaps(this.gaps, this.floor),
          failed, automaticFailures,
          cleared: this.state.cleared && fresh.length === 0
        };
        this.publish();
      }
      if (!this.pending && generation === this.generation && epoch === this.ports.activeEpoch()) {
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
