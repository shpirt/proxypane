export interface TunEchoSnapshot {
  version: number;
  state: string;
  readPackets: number;
  writePackets: number;
  rejectedPackets: number;
  activeWorkers: number;
  duplicateClosed: boolean;
  wakeClosed: boolean;
  error: string;
}

export interface TunEchoResult {
  version: number;
  sent: boolean;
  received: boolean;
  closed: boolean;
  error: string;
}

function count(value: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function bounded(raw: string): void {
  if (typeof raw !== 'string' || raw.length < 2 || raw.length > 512) {
    throw new Error('TUN observation size invalid');
  }
}

export function parseTunEcho(raw: string): TunEchoSnapshot {
  bounded(raw);
  const value = JSON.parse(raw) as TunEchoSnapshot;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 9 ||
    value.version !== 1 || (value.state !== 'running' && value.state !== 'stopping' &&
      value.state !== 'stopped' && value.state !== 'failed') ||
    !count(value.readPackets) || !count(value.writePackets) || !count(value.rejectedPackets) ||
    !count(value.activeWorkers) || value.activeWorkers > 1 ||
    typeof value.duplicateClosed !== 'boolean' || typeof value.wakeClosed !== 'boolean' ||
    typeof value.error !== 'string' || value.error.length > 120 ||
    value.writePackets + value.rejectedPackets > value.readPackets) {
    throw new Error('TUN observation shape invalid');
  }
  return value;
}

export function parseTunEchoResult(raw: string): TunEchoResult {
  bounded(raw);
  const value = JSON.parse(raw) as TunEchoResult;
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 5 ||
    value.version !== 1 || typeof value.sent !== 'boolean' || typeof value.received !== 'boolean' ||
    typeof value.closed !== 'boolean' || typeof value.error !== 'string' || value.error.length > 120 ||
    (value.received && !value.sent)) {
    throw new Error('UDP fixture observation shape invalid');
  }
  return value;
}
