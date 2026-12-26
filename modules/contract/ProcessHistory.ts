import { formatClockTime } from './Connections';

// Only these machine codes cross the storage boundary. Never persist an operation ID or error payload.
const messages = {
  created: 'UIAbility created', destroyed: 'UIAbility destroyed', foreground: 'Entered foreground', background: 'Entered background',
  service_created: 'VPN Extension created', service_destroyed: 'VPN Extension destroyed',
  tunnel_created: 'VPN tunnel created',
  tunnel_up: 'Tunnel interface UP',
  tunnel_down: 'Tunnel interface DOWN',
  tunnel_missing: 'Tunnel interface not found',
  tunnel_unknown: 'Tunnel state unavailable',
  tunnel_lost: 'Tunnel still down or missing on recheck',
  release_started: 'Session cleanup started',
  release_timeout: 'Session cleanup timed out, still waiting',
  tunnel_destroyed: 'VPN destroy call completed',
  release_done: 'Session cleanup completed',
  exit_requested: 'VPN Extension stop requested',
  exit_failed: 'VPN Extension stop request failed',
  exit_retry: 'Retrying VPN Extension stop',
  exit_failed_401: 'VPN Extension stop request failed (401)',
  exit_failed_16000001: 'VPN Extension stop request failed (16000001)',
  exit_failed_16000002: 'VPN Extension stop request failed (16000002)',
  exit_failed_16000006: 'VPN Extension stop request failed (16000006)',
  exit_failed_16000011: 'VPN Extension stop request failed (16000011)',
  exit_failed_16000050: 'VPN Extension stop request failed (16000050)',
  exit_failed_16200001: 'VPN Extension stop request failed (16200001)',
  history_gap: 'Unreadable records skipped during this read',
  requested: 'Connection requested', extension_requested: 'VPN service start requested', granted: 'VPN permission granted',
  denied: 'VPN permission denied', conflict: 'VPN conflict detected', channel: 'Control channel ready',
  starting: 'Session requested', connected: 'Connection confirmed', attached: 'Attached to existing session',
  unavailable: 'Previous session status unknown', ending: 'Previous session still closing', failed: 'Connection failed',
  lost: 'Lost contact with connection service', restored: 'Contact with connection service restored',
  interrupted: 'Could not restore session for an unknown reason', ended: 'Connection service ended',
  reload: 'Configuration change requested', reloaded: 'Profile reloaded', reload_failed: 'Profile reload failed',
  reconnect: 'Profile change requires reconnection', stop: 'Disconnection requested', cancel: 'Cancellation requested',
  cancelled: 'Connection cancelled', stopped: 'Disconnection confirmed', unconfirmed: 'Disconnection unconfirmed',
  cleanup_failed: 'Session cleanup failed'
};

export type ProcessEventKind = keyof typeof messages;
export type ProcessRole = 'ui' | 'vpn';
export interface ProcessEvent {
  time: number;
  sequence: number;
  role: ProcessRole;
  attempt: string;
  kind: ProcessEventKind;
  link?: string;
}
export interface ProcessGroup {
  key: string;
  events: ProcessEvent[];
  outcome: string;
  range: string;
  partial: boolean;
}

export const PROCESS_EVENT_LIMIT = 200;
const ATTEMPT_LIMIT = 20;
const SERVICE_EVENT_LIMIT = 30;
const CONNECTION_EVENT_LIMIT = PROCESS_EVENT_LIMIT - SERVICE_EVENT_LIMIT;
const ATTEMPT = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}-[1-9]\d{0,9})?$/;

export function processMessage(kind: ProcessEventKind): string {
  return messages[kind];
}

// Fold a random service epoch into a local correlation label. Never persist IPC identifiers.
// This is only a display hint, never used for session control or authorization.
export function historyLink(epoch: string): string | undefined {
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(epoch)) return undefined;
  const hex = epoch.replace(/-/g, '');
  let link = '';
  for (let i = 0; i < 16; i++) {
    link += (parseInt(hex[i], 16) ^ parseInt(hex[i + 16], 16)).toString(16);
  }
  return link;
}

function valid(event: ProcessEvent): boolean {
  return Number.isSafeInteger(event.time) && event.time > 0 && event.time <= 8640000000000000 &&
    Number.isSafeInteger(event.sequence) && event.sequence >= 0 &&
    (event.role === 'ui' || event.role === 'vpn') && typeof event.attempt === 'string' &&
    (event.link === undefined || (typeof event.link === 'string' && /^[0-9a-f]{16}$/.test(event.link))) &&
    ATTEMPT.test(event.attempt) && typeof event.kind === 'string' &&
    Object.prototype.hasOwnProperty.call(messages, event.kind);
}

export function encodeProcessEvent(event: ProcessEvent): string {
  if (!valid(event)) {
    throw new Error('invalid_process_event');
  }
  const fields = [event.link ? 'v2' : 'v1', String(event.time), String(event.sequence), event.role, event.attempt, event.kind];
  if (event.link) fields.push(event.link);
  return fields.join('|') + '\n';
}

// Older files remain read-only. Discard PID, free-form detail, and any unrecognized text.
const legacyNames: string[] = ['EntryAbility.onCreate', 'EntryAbility.onDestroy', 'EntryAbility.onForeground',
  'EntryAbility.onBackground', 'VpnAbility.onCreate', 'VpnAbility.onDestroy'];
const legacyKinds: ProcessEventKind[] = ['created', 'destroyed', 'foreground', 'background',
  'service_created', 'service_destroyed'];

export function decodeProcessEvent(line: string, legacy: boolean = false): ProcessEvent | undefined {
  if (line.length > 320) {
    return undefined;
  }
  if (legacy) {
    const match = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d\.\d{3}) \[(ui|vpn) pid=\d+\] (.+)$/.exec(line);
    if (!match) {
      return undefined;
    }
    const time = Date.parse(match[1] + 'T' + match[2]);
    const index = legacyNames.indexOf(match[4]);
    if (index < 0 || !Number.isFinite(time) || time <= 0) {
      return undefined;
    }
    return { time, sequence: 0, role: match[3] as ProcessRole, attempt: '', kind: legacyKinds[index] };
  }
  const fields = line.split('|');
  if (!((fields.length === 6 && fields[0] === 'v1') || (fields.length === 7 && fields[0] === 'v2'))) {
    return undefined;
  }
  const event: ProcessEvent = { time: Number(fields[1]), sequence: Number(fields[2]),
    role: fields[3] as ProcessRole, attempt: fields[4], kind: fields[5] as ProcessEventKind };
  if (fields.length === 7) event.link = fields[6];
  return valid(event) ? event : undefined;
}

function resultOf(events: ProcessEvent[]): string {
  // A delayed permission callback must never turn a completed disconnect into a failed start.
  for (let i = events.length - 1; i >= 0; i--) {
    switch (events[i].kind) {
      case 'tunnel_lost': return 'interrupted';
      case 'stopped': return 'stopped';
      case 'cancelled': return 'cancelled';
      case 'cleanup_failed': return 'cleanup_failed';
      case 'unconfirmed': case 'stop': case 'cancel': return 'stop_pending';
      case 'interrupted': return 'interrupted';
      case 'ended': return events.some(event => event.kind === 'tunnel_lost') ? 'interrupted' : 'ended';
      case 'lost': return 'lost';
      case 'connected': case 'restored': case 'reloaded': return 'connected';
      case 'attached': return 'attached';
      case 'denied': case 'conflict': case 'failed': case 'ending': return 'failed';
    }
  }
  return 'unknown';
}

function processGroup(events: ProcessEvent[], key: string = ''): ProcessGroup {
  const start = formatClockTime(events[0].time, false);
  const end = formatClockTime(events[events.length - 1].time, false);
  const range = start === end ? start : start + ' – ' + end;
  return {
    key, events, outcome: key ? resultOf(events) : 'service', range: key ? range : '',
    partial: key !== '' && !events.some(event => event.kind === 'requested')
  };
}

export function groupProcessEvents(input: ProcessEvent[]): ProcessGroup[] {
  // Map insertion order follows the first event, even if an older attempt receives a late callback.
  const events = input.slice().sort((a, b) => a.time - b.time || a.sequence - b.sequence);
  // Only a UI start can claim an Extension. A later attach must not move that session to another attempt.
  const owners = new Map<string, string>();
  for (const event of events) {
    if (event.link && event.attempt && event.role === 'ui' && event.kind === 'starting') {
      const previous = owners.get(event.link);
      owners.set(event.link, previous === undefined || previous === event.attempt ? event.attempt : '');
    }
  }
  const grouped = new Map<string, ProcessEvent[]>();
  for (const event of events) {
    const key = event.attempt || (event.link ? owners.get(event.link) : '') || '';
    const list = grouped.get(key);
    if (list !== undefined) {
      list.push(event);
    } else {
      grouped.set(key, [event]);
    }
  }

  const service = grouped.get('');
  grouped.delete('');
  const attempts = Array.from(grouped.keys());
  const groups: ProcessGroup[] = [];
  let remaining = CONNECTION_EVENT_LIMIT;
  for (let i = attempts.length - 1; i >= 0 && groups.length < ATTEMPT_LIMIT; i--) {
    const key = attempts[i];
    const attempt = grouped.get(key)!;
    if (attempt.length > remaining) {
      // Only the newest attempt may be cut. Preserve its most recent state transitions.
      if (groups.length === 0) groups.push(processGroup(attempt.slice(-remaining), key));
      break;
    }
    groups.push(processGroup(attempt, key));
    remaining -= attempt.length;
  }
  if (service !== undefined) groups.push(processGroup(service.slice(-SERVICE_EVENT_LIMIT)));
  return groups;
}
