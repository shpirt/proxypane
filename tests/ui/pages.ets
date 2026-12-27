import { monitoringSignals } from './MonitoringSignals';
import { ConnectionArgs, ConnectionRecord, ProcessGroup, LogPage, UiSessionState } from '@proxypane/contract';
import { formatProfileRef, ProfileMeta } from '@proxypane/profile-store';

export function historySample(): ProcessGroup[] {
  if (monitoringSignals().historyFailure) throw new Error('Simulated history failure');
  const groups: ProcessGroup[] = [];
  for (let i = 0; i < 5; i++) {
    const key = 'attempt' + i;
    groups.push({ key, outcome: 'ended', range: '10:00', partial: false,
      events: [{ time: 1700000000000 - i * 1000, sequence: 5 - i, role: 'ui', attempt: key, kind: 'requested' }] });
  }
  return groups;
}

export async function logSample(cursor: number, limit: number): Promise<LogPage> {
  const signals = monitoringSignals();
  if (signals.logFailure || (signals.failNextPage && cursor > 0)) {
    throw new Error('Simulated log page failure');
  }
  const page: LogPage = { entries: [], nextSeq: cursor, dropped: 0 };
  const end = Math.min(cursor + limit, signals.logCount);
  for (let i = cursor + 1; i <= end; i++) {
    page.nextSeq = i;
    page.entries.push({ seq: i, tsMs: 1700000000000 + i, level: i === 160 || i === 200 ? 'debug' : 'info',
      text: 'sample.example row-' + i });
  }
  signals.lastPage = page.nextSeq;
  return page;
}

export async function connectionsSample(): Promise<ConnectionRecord[]> {
  if (monitoringSignals().connectionFailure) throw new Error('Simulated connections failure');
  const rows: ConnectionRecord[] = [];
  for (let i = 0; i < 3; i++) {
    rows.push({ id: 'item' + i, domain: 'host' + i + '.example', destination: '192.0.2.1:443',
      source: '192.0.2.2:1234', network: 'tcp', ipVersion: 4, protocol: 'tls', inbound: 'in',
      inboundType: 'tun', rule: 'default', outbound: 'Atlas', outboundType: 'socks', chain: ['Atlas'],
      uploadBytes: '100', downloadBytes: '200', uploadRate: '0', downloadRate: '0',
      createdAtMs: 1700000000000 - i, closedAtMs: i === 2 ? 1700000000010 : null });
  }
  const step = monitoringSignals().sampleStep;
  if (step > 0) {
    rows[1].downloadRate = step === 1 ? '500' : '0';
    rows[1].downloadBytes = String(500 + step * 100);
    if (step >= 2) rows[0].downloadRate = '700';
    if (step >= 3) rows[1].closedAtMs = 1700000002000;
  }
  if (step === 5) return rows.slice(2);
  return step === 4 ? rows.slice(1) : rows;
}

export async function rejectClose(args: ConnectionArgs): Promise<void> {
  monitoringSignals().closeId = args.id ?? '';
  throw new Error('test close failed');
}

// Only mutate the coordinator's detached snapshot. No VPN command is sent.
export function homeSample(state: UiSessionState, phase: string, profile: ProfileMeta): void {
  if (phase === 'offline') return;
  if (phase === 'starting') {
    state.connectionStatus = 'connecting';
    state.connectBusy = true;
    state.launchingService = true;
    return;
  }
  if (phase === 'ended') {
    state.connectionStatus = 'service_ended';
    state.serviceEndedAbnormal = true;
    return;
  }
  if (!profile.current || !['first', 'tick', 'mismatch', 'revision', 'syncing', 'unavailable', 'stopping'].includes(phase)) {
    throw new Error('Unknown home sample');
  }
  state.connectionStatus = phase === 'syncing' ? 'syncing' : 'connected';
  state.runningProfileId = profile.id;
  state.runningProfileRef = formatProfileRef(profile.id, profile.current.rev);
  state.stopBusy = phase === 'stopping';
  state.snapshotView = { phase: 'session', reason: '', profileRef: state.runningProfileRef,
    session: { operationId: 'sample', state: state.stopBusy ? 'Stopping' : 'Connected', error: 'none' } };
  const first = phase === 'first';
  state.trafficAvailable = phase !== 'unavailable';
  state.uptimeText = first ? '00:00:03' : (phase === 'unavailable' ? '00:00:05' : '00:00:04');
  if (phase === 'revision') state.uptimeText = '00:00:06';
  state.rxRateText = first ? '12 KB/s' : '19 KB/s';
  state.txRateText = first ? '4 KB/s' : '7 KB/s';
  state.rxTotalText = first ? '36 KB' : '55 KB';
  state.txTotalText = first ? '12 KB' : '19 KB';
}
