import { ConnectionArgs } from './ControlProtocol';
import { ConnectionCounts, ConnectionRecord, countConnections } from './Connections';

export type ConnectionView = 'hidden' | 'summary' | 'list' | 'paused';

export interface UiConnectionsState {
  records: ConnectionRecord[];
  counts: ConnectionCounts | undefined;
  nowMs: number;
  hasSnapshot: boolean;
  loading: boolean;
  busy: boolean;
  failures: number;
}

export function emptyConnectionsState(): UiConnectionsState {
  return { records: [], counts: undefined, nowMs: 0, hasSnapshot: false, loading: false, busy: false, failures: 0 };
}

export interface UiConnectionsPorts {
  counts: () => Promise<ConnectionCounts>;
  list: (current: () => boolean) => Promise<ConnectionRecord[]>;
  change: (args: ConnectionArgs) => Promise<void>;
  publish: (state: UiConnectionsState) => void;
  onChangeError: (key: string) => void;
  onPublishError?: (error: unknown) => void;
}

function changeErrorKey(args: ConnectionArgs, error: unknown): string {
  if (args.action === 'close') {
    return (error as Error)?.message === 'connection_not_found' ? 'this_connection_has_ended' : 'close_connection_failed';
  }
  if (args.action === 'close_all') return 'close_all_connections_failed';
  if (args.action === 'clear_closed') return 'clear_closed_connections_failed';
  return 'operation_failed_try_again';
}

// One reader per entry page. A view change invalidates replies, but an in-flight
// request still owns its slot until the control client settles it.
export class UiConnectionsController {
  private session: string = '';
  private view: ConnectionView = 'hidden';
  private generation: number = 0;
  private changeToken: number = 0;
  private disposed: boolean = false;
  private timer: number | undefined = undefined;
  private reading: boolean = false;
  private pending: boolean = false;
  private changeRead: 'applied' | 'failed' | undefined = undefined;
  private state: UiConnectionsState = emptyConnectionsState();

  constructor(private readonly ports: UiConnectionsPorts) {}

  sync(session: string, view: ConnectionView): void {
    if (this.disposed) return;
    const next = session.length === 0 ? 'hidden' : view;
    if (session === this.session && next === this.view) return;
    // A change owns one follow-up read, even if queued behind an obsolete poll.
    if (session === this.session && (this.state.busy || this.changeRead !== undefined) &&
      this.listVisible() && (next === 'paused' || next === 'list')) {
      this.view = next;
      return;
    }
    this.invalidate();
    if (this.session !== session) {
      this.session = session;
      this.changeToken++;
      this.state = emptyConnectionsState();
    }
    this.view = next;
    if (this.automatic()) {
      this.request(true);
    } else {
      this.publish();
    }
  }

  refresh(): void {
    if (this.listVisible()) this.request();
  }

  async change(args: ConnectionArgs): Promise<void> {
    if (!this.listVisible() || this.state.busy) return;
    this.invalidate();
    const token = ++this.changeToken;
    const generation = this.generation;
    this.state.busy = true;
    this.publish();
    let applied = false;
    try {
      if (this.disposed || token !== this.changeToken || generation !== this.generation || !this.listVisible()) {
        return;
      }
      await this.ports.change(args);
      applied = true;
    } catch (error) {
      if (generation === this.generation) this.notify(changeErrorKey(args, error));
    } finally {
      if (!this.disposed && token === this.changeToken) {
        this.state.busy = false;
        if (generation === this.generation && this.listVisible()) {
          this.changeRead = applied ? 'applied' : 'failed';
        }
        // An explicit change refreshes a paused list once. Never resume its timer.
        if (this.view === 'hidden') this.publish();
        else this.request(true);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.view = 'hidden';
    this.changeToken++;
    this.invalidate();
  }

  private listVisible(): boolean {
    return this.view === 'list' || this.view === 'paused';
  }

  private automatic(): boolean {
    return this.view === 'summary' || this.view === 'list';
  }

  private invalidate(): void {
    this.generation++;
    this.cancelTimer();
    this.pending = false;
    this.changeRead = undefined;
    this.state.loading = false;
  }

  private cancelTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private request(publishStart: boolean = false): void {
    if (this.disposed || this.view === 'hidden') return;
    this.cancelTimer();
    const generation = this.generation;
    const loading = this.listVisible() && !this.state.hasSnapshot && this.state.failures === 0;
    if (publishStart || loading !== this.state.loading) {
      this.state.loading = loading;
      this.publish();
      if (this.disposed || generation !== this.generation) {
        return;
      }
    }
    if (this.reading || this.state.busy) {
      this.pending = true;
      return;
    }
    this.pending = false;
    this.reading = true;
    void this.read(this.generation);
  }

  private async read(generation: number): Promise<void> {
    const current = (): boolean => generation === this.generation;
    const summary = this.view === 'summary';
    try {
      if (summary) {
        const counts = await this.ports.counts();
        if (current()) this.state.counts = counts;
      } else {
        const records = await this.ports.list(current);
        if (!current()) return;
        this.state.records = records;
        this.state.counts = countConnections(records);
        this.state.nowMs = Date.now();
        this.state.hasSnapshot = true;
        this.state.failures = 0;
      }
    } catch (error) {
      if (!current()) return;
      if (summary) this.state.counts = undefined;
      else {
        this.state.failures = Math.min(2, this.state.failures + 1);
        if (this.view === 'paused' && this.changeRead === 'applied') this.notify('connection_changed_list_stale');
      }
    } finally {
      this.reading = false;
      if (current()) {
        this.changeRead = undefined;
        this.state.loading = false;
        this.publish();
      }
      if (this.pending && !this.state.busy) {
        this.request();
      } else if (current() && this.automatic()) {
        this.timer = setTimeout((): void => {
          this.timer = undefined;
          this.request();
        }, 1500);
      }
    }
  }

  private notify(key: string): void {
    try {
      this.ports.onChangeError(key);
    } catch (error) {
      this.reportPublishError(error);
    }
  }

  private publish(): void {
    const s = this.state;
    try {
      this.ports.publish({
        records: s.records, counts: s.counts, nowMs: s.nowMs, hasSnapshot: s.hasSnapshot,
        loading: s.loading, busy: s.busy, failures: s.failures
      });
    } catch (error) {
      this.reportPublishError(error);
    }
  }

  private reportPublishError(error: unknown): void {
    try {
      this.ports.onPublishError?.(error);
    } catch (_callbackError) {
      // Publish error reporting must never break connection polling or teardown.
    }
  }
}
