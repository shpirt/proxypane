/** Platform-independent byte-stream transport for ControlSessionClient (ADR 0007 item 8). */
export interface ControlTransport {
  connect(path: string, timeoutMs: number): Promise<void>;
  send(data: string): Promise<void>;
  close(): Promise<void>;
  onData(handler: (chunk: Uint8Array) => void): void;
  onClose(handler: (reason: string) => void): void;
}

export type ControlTransportFactory = () => ControlTransport;

const ENDPOINT_GONE_CODES = new Set(['2301111', '2301002', 'econnrefused', 'enoent']);
const ENDPOINT_GONE_TOKEN = /(?:^|[^a-z0-9_])(?:econnrefused|enoent|connection refused|no such file|2301111|2301002)(?:$|[^a-z0-9_])/;
const ENDPOINT_GONE_NEGATED = /\b(?:not|non|no)[\s-]+(?:an?\s+)?(?:econnrefused|enoent|connection refused|no such file|2301111|2301002)\b/;

function matchesEndpointGoneMessage(text: string): boolean {
  const lower = text.toLowerCase();
  return ENDPOINT_GONE_TOKEN.test(lower) && !ENDPOINT_GONE_NEGATED.test(lower);
}

/** ADR 0007 item 6: after EOF or during attach/stop, ECONNREFUSED/ENOENT on the endpoint means
 * the service has ended (as opposed to a transient timeout or EOF alone). */
export function isEndpointGoneError(error: Object | string | null | undefined): boolean {
  if (error === null || error === undefined) {
    return false;
  }
  if (typeof error === 'string') {
    return matchesEndpointGoneMessage(error);
  }
  if (typeof error !== 'object') {
    return false;
  }
  const record = error as Record<string, Object>;
  const code = record['code'];
  if (typeof code === 'number') {
    return code === 2301111 || code === 2301002;
  }
  if (typeof code === 'string') {
    const normalized = code.trim().toLowerCase();
    if (normalized.length > 0) {
      return ENDPOINT_GONE_CODES.has(normalized);
    }
  }
  const msg = record['message'];
  return typeof msg === 'string' && matchesEndpointGoneMessage(msg);
}
