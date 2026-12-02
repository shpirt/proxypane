import { MAX_PROBE_NODES, ProbeNodeResult, ProbePage } from './ControlProtocol';

export type LatencyStatus = 'ok' | 'timeout' | 'unsupported' | 'error' | 'unprobed';

export interface StructuredLatency {
  status: LatencyStatus;
  delayMs: number | null;
  errorCode: string;
}

export function toStructuredLatency(result: ProbeNodeResult): StructuredLatency {
  if (result.delayMs !== null && Number.isFinite(result.delayMs) && result.delayMs >= 0) {
    return { status: 'ok', delayMs: Math.floor(result.delayMs), errorCode: '' };
  }
  const errCode = result.errorCode ?? '';
  if (errCode === 'timeout') {
    return { status: 'timeout', delayMs: null, errorCode: 'timeout' };
  }
  if (errCode === 'unsupported_outbound') {
    return { status: 'unsupported', delayMs: null, errorCode: 'unsupported_outbound' };
  }
  if (errCode.length > 0) {
    return { status: 'error', delayMs: null, errorCode: errCode };
  }
  return { status: 'unprobed', delayMs: null, errorCode: '' };
}

function latencySortTier(item: StructuredLatency): number {
  if (item.status === 'ok' && item.delayMs !== null) {
    return item.delayMs;
  }
  if (item.status === 'unprobed' || item.status === 'unsupported') {
    return 99998;
  }
  return 99999;
}

export function compareLatencyAsc(a: StructuredLatency, b: StructuredLatency): number {
  return latencySortTier(a) - latencySortTier(b);
}

export interface BatchProbeOptions {
  nodeIds: string[];
  url: string;
  timeoutMs: number;
  probeBatch: (nodeIds: string[], url: string, timeoutMs: number) => Promise<ProbePage>;
  isCancelled: () => boolean;
  onBatch?: (results: ProbeNodeResult[]) => void;
  batchSize?: number;
}

export interface BatchProbeSummary {
  completed: number;
  total: number;
  cancelled: boolean;
  busy: boolean;
  results: ProbeNodeResult[];
}

/** Runs node latency probes in strictly serial batches of at most MAX_PROBE_NODES (32). */
export async function runBatchedProbe(options: BatchProbeOptions): Promise<BatchProbeSummary> {
  const rawBatch = options.batchSize !== undefined ? options.batchSize : MAX_PROBE_NODES;
  const batchSize = Math.max(1, Math.min(Math.floor(rawBatch), MAX_PROBE_NODES));
  const total = options.nodeIds.length;
  const results: ProbeNodeResult[] = [];
  let completed = 0;

  for (let offset = 0; offset < total; offset += batchSize) {
    if (options.isCancelled()) {
      return { completed: completed, total: total, cancelled: true, busy: false, results: results };
    }
    const slice = options.nodeIds.slice(offset, offset + batchSize);
    let page: ProbePage;
    try {
      page = await options.probeBatch(slice, options.url, options.timeoutMs);
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      if (msg === 'probe_busy') {
        return { completed: completed, total: total, cancelled: false, busy: true, results: results };
      }
      throw error as Error;
    }
    if (options.isCancelled()) {
      return { completed: completed, total: total, cancelled: true, busy: false, results: results };
    }
    for (let i = 0; i < page.results.length; i++) {
      results.push(page.results[i]);
    }
    completed += slice.length;
    if (options.onBatch !== undefined) {
      options.onBatch(page.results);
    }
  }
  return { completed: completed, total: total, cancelled: false, busy: false, results: results };
}
