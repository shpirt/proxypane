import { formatClockTime } from './Connections';

// Only these machine codes cross the storage boundary. Never persist an operation ID or error payload.
const messages = {
  created: 'App started', destroyed: 'App exited', foreground: 'Entered foreground', background: 'Entered background',
  service_created: 'Connection service started', service_destroyed: 'Connection service destroyed',
  requested: 'Connection requested', extension_requested: 'VPN service start requested', granted: 'VPN permission granted',
  denied: 'VPN permission denied', conflict: 'VPN conflict detected', channel: 'Control channel ready',
  starting: 'Session requested', connected: 'Connection confirmed', attached: 'Attached to existing session',
  unavailable: 'Previous session status unknown', ending: 'Previous session still closing', failed: 'Connection failed',
  lost: 'Lost contact with connection service', restored: 'Contact with connection service restored',
  interrupted: 'Could not restore session for an unknown reason', ended: 'Connection service ended',
  reload: 'Profile reload requested', reloaded: 'Profile reloaded', reload_failed: 'Profile reload failed',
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

function valid(event: ProcessEvent): boolean {
  return Number.isSafeInteger(event.time) && event.time > 0 && event.time <= 8640000000000000 &&
    Number.isSafeInteger(event.sequence) && event.sequence >= 0 &&
    (event.role === 'ui' || event.role === 'vpn') && typeof event.attempt === 'string' &&
    ATTEMPT.test(event.attempt) && typeof event.kind === 'string' &&
    Object.prototype.hasOwnProperty.call(messages, event.kind);
}

export function encodeProcessEvent(event: ProcessEvent): string {
  if (!valid(event)) {
    throw new Error('invalid_process_event');
  }
  return ['v1', event.time, event.sequence, event.role, event.attempt, event.kind].join('|') + '\n';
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
  if (fields.length !== 6 || fields[0] !== 'v1') {
    return undefined;
  }
  const event: ProcessEvent = { time: Number(fields[1]), sequence: Number(fields[2]),
    role: fields[3] as ProcessRole, attempt: fields[4], kind: fields[5] as ProcessEventKind };
  return valid(event) ? event : undefined;
}

function resultOf(events: ProcessEvent[]): string {
  // A delayed permission callback must never turn a completed disconnect into a failed start.
  for (let i = events.length - 1; i >= 0; i--) {
    switch (events[i].kind) {
      case 'stopped': return 'stopped';
      case 'cancelled': return 'cancelled';
      case 'cleanup_failed': return 'cleanup_failed';
      case 'unconfirmed': case 'stop': case 'cancel': return 'stop_pending';
      case 'interrupted': return 'interrupted';
      case 'ended': return 'ended';
      case 'lost': return 'lost';
      case 'connected': case 'restored': case 'reloaded': return 'connected';
      case 'attached': return 'attached';
      case 'denied': case 'conflict': case 'failed': case 'ending': return 'failed';
    }
  }
  return 'unknown';
}

function processGroup(events: ProcessEvent[]): ProcessGroup {
  const key = events[0].attempt;
  const start = formatClockTime(events[0].time, false);
  const end = formatClockTime(events[events.length - 1].time, false);
  const range = start === end ? start : start + ' – ' + end;
  return {
    key, events, outcome: key ? resultOf(events) : 'service', range: key ? range : '',
    partial: key !== '' && events[0].kind !== 'requested'
  };
}

export function groupProcessEvents(input: ProcessEvent[]): ProcessGroup[] {
  // Map insertion order follows the first event, even if an older attempt receives a late callback.
  const events = input.slice().sort((a, b) => a.time - b.time || a.sequence - b.sequence);
  const grouped = new Map<string, ProcessEvent[]>();
  for (const event of events) {
    const list = grouped.get(event.attempt);
    if (list !== undefined) {
      list.push(event);
    } else {
      grouped.set(event.attempt, [event]);
    }
  }

  const service = grouped.get('');
  grouped.delete('');
  const attempts = Array.from(grouped.values());
  const groups: ProcessGroup[] = [];
  let remaining = CONNECTION_EVENT_LIMIT;
  for (let i = attempts.length - 1; i >= 0 && groups.length < ATTEMPT_LIMIT; i--) {
    const attempt = attempts[i];
    if (attempt.length > remaining) {
      // Only the newest attempt may be cut. Preserve its most recent state transitions.
      if (groups.length === 0) groups.push(processGroup(attempt.slice(-remaining)));
      break;
    }
    groups.push(processGroup(attempt));
    remaining -= attempt.length;
  }
  if (service !== undefined) groups.push(processGroup(service.slice(-SERVICE_EVENT_LIMIT)));
  return groups;
}
