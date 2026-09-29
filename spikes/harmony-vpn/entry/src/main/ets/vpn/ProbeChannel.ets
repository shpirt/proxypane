import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { parseTunEcho } from './TunEchoProbe';
import { BusinessError } from '@kit.BasicServicesKit';

// Temporary, single-writer-per-file experiment channel, not the M1-004 IPC protocol.
// Same-module filesDir visibility is a device hypothesis. No credentials or fd cross it.
export const PROBE_BUNDLE: string = 'com.example.proxypane.vpnspike';
export const PROBE_ABILITY: string = 'ProbeVpnAbility';
export const LEASE_MS: number = 2000;
const MAX_BYTES: number = 3072;

export interface ProbeCommand {
  version: number;
  epoch: string;
  sequence: number;
  issuedAt: number;
  action: string;
}

export interface ProbeSnapshot {
  version: number;
  epoch: string;
  sequence: number;
  observedAt: number;
  phase: string;
  pid: number;
  hasTun: boolean;
  detail: string;
  tun?: string;
  tcp?: string;
}

export function validEpoch(epoch: string): boolean {
  return typeof epoch === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(epoch);
}

function integer(value: number, minimum: number): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

function readBounded(path: string): string {
  const size = fs.statSync(path).size;
  if (size < 2 || size > MAX_BYTES) {
    throw new Error('probe channel size invalid');
  }
  const value = fs.readTextSync(path, { length: MAX_BYTES + 1 });
  if (value.length > MAX_BYTES) {
    throw new Error('probe channel content too long');
  }
  return value;
}

function writeBounded(path: string, value: string): void {
  const encoded = new util.TextEncoder().encodeInto(value);
  if (encoded.byteLength > MAX_BYTES) {
    throw new Error('probe channel output too long');
  }
  const temporary = path + '.tmp';
  const file = fs.openSync(temporary, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC);
  try {
    if (fs.writeSync(file.fd, encoded.buffer) !== encoded.byteLength) {
      throw new Error('probe channel short write');
    }
  } finally {
    fs.closeSync(file);
  }
  fs.renameSync(temporary, path);
}

export function readCommand(directory: string): ProbeCommand {
  const value = JSON.parse(readBounded(directory + '/vpn-probe-command.json')) as ProbeCommand;
  if (!value || value.version !== 1 || !validEpoch(value.epoch) ||
    !integer(value.sequence, 1) || !integer(value.issuedAt, 1) ||
    (value.action !== 'start' && value.action !== 'stop')) {
    throw new Error('probe command invalid');
  }
  return value;
}

export function writeCommand(directory: string, value: ProbeCommand): void {
  writeBounded(directory + '/vpn-probe-command.json', JSON.stringify(value));
}

export function readSnapshot(directory: string): ProbeSnapshot {
  const value = JSON.parse(readBounded(directory + '/vpn-probe-snapshot.json')) as ProbeSnapshot;
  if (!value || value.version !== 1 || !validEpoch(value.epoch) ||
    !integer(value.sequence, 1) || !integer(value.observedAt, 1) || !integer(value.pid, 1) ||
    typeof value.hasTun !== 'boolean' || typeof value.detail !== 'string' || value.detail.length > 400 ||
    (value.phase !== 'creating' && value.phase !== 'created' && value.phase !== 'stopping' &&
      value.phase !== 'stopped' && value.phase !== 'cleanup-unconfirmed' && value.phase !== 'failed')) {
    throw new Error('probe snapshot invalid');
  }
  if (value.tcp !== undefined && (typeof value.tcp !== 'string' || value.tcp.length > 600)) {
    throw new Error('probe snapshot TCP summary invalid');
  }
  if (value.tun !== undefined && value.tun !== '') {
    parseTunEcho(value.tun);
  }
  return value;
}

export function writeSnapshot(directory: string, value: ProbeSnapshot): void {
  writeBounded(directory + '/vpn-probe-snapshot.json', JSON.stringify(value));
}

export function fresh(issuedAt: number): boolean {
  const age = Date.now() - issuedAt;
  return age >= 0 && age <= LEASE_MS;
}

export function errorText(error: Error): string {
  if (error === undefined || error === null) {
    return 'Native operation rejected without an error value';
  }
  if (typeof error === 'string') {
    return String(error).slice(0, 300);
  }
  return `code=${(error as BusinessError).code}; ${error.name}: ${error.message}`.slice(0, 300);
}
