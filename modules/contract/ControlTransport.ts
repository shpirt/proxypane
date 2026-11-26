/** Platform-independent byte-stream transport for ControlSessionClient (ADR 0007 item 8). */
export interface ControlTransport {
  connect(path: string, timeoutMs: number): Promise<void>;
  send(data: string): Promise<void>;
  close(): Promise<void>;
  onData(handler: (chunk: Uint8Array) => void): void;
  onClose(handler: (reason: string) => void): void;
}

export type ControlTransportFactory = () => ControlTransport;

/** ADR 0007 item 6: after EOF or during attach/stop, ECONNREFUSED/ENOENT on the endpoint means
 * the service has ended (as opposed to a transient timeout or EOF alone). */
export function isEndpointGoneError(error: Object | string | null | undefined): boolean {
  if (error === null || error === undefined) {
    return false;
  }
  let text = '';
  if (typeof error === 'string') {
    text = error;
  } else {
    const record = error as Record<string, Object>;
    const msg = record['message'];
    const code = record['code'];
    text = `${typeof code === 'number' || typeof code === 'string' ? String(code) : ''} ${typeof msg === 'string' ? msg : String(error)}`;
  }
  const lower = text.toLowerCase();
  return lower.indexOf('econnrefused') >= 0 || lower.indexOf('enoent') >= 0 ||
    lower.indexOf('connection refused') >= 0 || lower.indexOf('no such file') >= 0 ||
    lower.indexOf('2301111') >= 0 || lower.indexOf('2301002') >= 0;
}
