import { LogRow } from '@proxypane/contract';

function sameRow(a: LogRow, b: LogRow): boolean {
  const left = a.entry;
  const right = b.entry;
  return a.missedBefore === b.missedBefore && (left === right ||
    (left.seq === right.seq && left.tsMs === right.tsMs && left.level === right.level && left.text === right.text));
}

// Batch indices refer to the original list. Preserve retained rows when the window moves.
function rowChanges(previous: LogRow[], next: LogRow[]): DataOperation[] {
  const removed = next.length === 0 ? previous.length :
    previous.findIndex((row: LogRow): boolean => row.entry.seq === next[0].entry.seq);
  const retained = previous.length - removed;
  if (removed < 0 || retained > next.length) {
    return [{ type: DataOperationType.RELOAD }];
  }
  for (let i = 0; i < retained; i++) {
    if (!sameRow(previous[removed + i], next[i])) {
      return [{ type: DataOperationType.RELOAD }];
    }
  }
  const changes: DataOperation[] = [];
  if (removed > 0) {
    changes.push({ type: DataOperationType.DELETE, index: 0, count: removed });
  }
  if (next.length > retained) {
    changes.push({ type: DataOperationType.ADD, index: previous.length, count: next.length - retained });
  }
  return changes;
}

export class LogListSource implements IDataSource {
  private rows: LogRow[] = [];
  private revision: number = 0;
  private readonly listeners: Set<DataChangeListener> = new Set<DataChangeListener>();

  // A reload may replace content under the same sequence and timestamp. Never put log text in a key.
  key(row: LogRow): string {
    return this.revision + '-' + row.entry.seq + '-' + row.entry.tsMs + '-' + row.missedBefore;
  }

  totalCount(): number {
    return this.rows.length;
  }

  getData(index: number): LogRow {
    return this.rows[index];
  }

  registerDataChangeListener(listener: DataChangeListener): void {
    this.listeners.add(listener);
  }

  unregisterDataChangeListener(listener: DataChangeListener): void {
    this.listeners.delete(listener);
  }

  update(rows: LogRow[]): boolean {
    const changes = rowChanges(this.rows, rows);
    if (changes.length === 0) return false;
    if (changes[0].type === DataOperationType.RELOAD) this.revision++;
    this.rows = rows;
    this.listeners.forEach((listener: DataChangeListener): void => listener.onDatasetChange(changes));
    return true;
  }
}
