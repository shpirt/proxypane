import { LogRow } from '@proxypane/contract';

export function logRowKey(row: LogRow): string {
  return row.entry.seq + '-' + row.entry.tsMs + '-' + row.missedBefore;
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
    if (logRowKey(previous[removed + i]) !== logRowKey(next[i])) {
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
  private readonly listeners: Set<DataChangeListener> = new Set<DataChangeListener>();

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
    this.rows = rows;
    this.listeners.forEach((listener: DataChangeListener): void => listener.onDatasetChange(changes));
    return true;
  }
}
