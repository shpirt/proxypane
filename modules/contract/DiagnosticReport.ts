import { ServiceSnapshot } from './ControlProtocol';
import { ConnectionStatus } from './ControlSessionClient';
import { CoreDescriptor } from './CoreDescriptor';
import { ProcessGroup, processMessage } from './ProcessHistory';
import { DnsStrategy, RoutingMode } from './RoutingPolicy';
import { UiLogState } from './UiLogReader';
import { NotificationPermission } from './VpnNotification';

export interface DiagnosticContext {
  appVersion: string;
  core: CoreDescriptor;
  status: ConnectionStatus;
  snapshot: ServiceSnapshot | undefined;
  routingMode: RoutingMode;
  dnsStrategy: DnsStrategy;
  notificationPermission: NotificationPermission;
  profileCount: number;
  hasSelectedProfile: boolean;
}

export interface DiagnosticFiles {
  summary: string;
  kernel: string;
  process: string;
}

const SAFE_TOKEN = /^[A-Za-z0-9._:/-]{1,64}$/;

function sanitizeToken(value: string, fallback: string): string {
  const trimmed = value.trim();
  return SAFE_TOKEN.test(trimmed) ? trimmed : fallback;
}

function summaryLines(input: DiagnosticContext, missed: number): string[] {
  const core = input.core;
  const appVer = sanitizeToken(input.appVersion, 'unknown');
  const coreId = sanitizeToken(core.coreId, 'unknown');
  const familyId = sanitizeToken(core.familyId, 'unknown');
  const coreVer = sanitizeToken(core.coreVersion, 'unknown');
  const abi = sanitizeToken(core.bridgeAbiVersion, 'unknown');
  const rev12 = sanitizeToken(core.coreRevision, 'unknown').slice(0, 12);

  const snap = input.snapshot;
  const phase = snap !== undefined ? sanitizeToken(snap.phase, 'unknown') : 'none';
  const state = snap !== undefined ? sanitizeToken(snap.session.state, 'unknown') : 'none';
  const err = snap !== undefined ? sanitizeToken(snap.session.error, 'unknown') : 'none';
  const reason = snap !== undefined && snap.reason.length > 0 ?
    sanitizeToken(snap.reason, 'sanitized') : 'none';

  const safeCount = Number.isInteger(input.profileCount) && input.profileCount >= 0 ? input.profileCount : 0;
  let supported = 0;
  let unverified = 0;
  let unsupported = 0;
  for (let i = 0; i < core.capabilities.length; i++) {
    const cap = core.capabilities[i];
    if (cap.support === 'supported') {
      supported++;
    } else if (cap.support === 'unverified') {
      unverified++;
    } else {
      unsupported++;
    }
  }

  const lines: string[] = [
    'ProxyPane diagnostic report',
    `App version: ${appVer}`,
    `Core: ${coreId} (${familyId}) version=${coreVer} ABI=${abi} revision=${rev12} linked=${core.linked ? 'true' : 'false'}`,
    `Connection: status=${input.status} phase=${phase} state=${state} error=${err} reason=${reason}`,
    `Policy: routing=${input.routingMode} dns=${input.dnsStrategy} notification=${input.notificationPermission}`,
    `Profiles: count=${safeCount} selected=${input.hasSelectedProfile ? 'yes' : 'no'}`,
    `Capabilities: supported=${supported} unverified=${unverified} unsupported=${unsupported}`
  ];
  if (Number.isSafeInteger(missed) && missed > 0) {
    lines.push(`Unread entries: ${missed} (overwritten)`);
  }
  return lines;
}

function timestamp(ms: number): string {
  return ms > 0 && ms <= 8640000000000000 ? new Date(ms).toISOString() : '-';
}

// Use the bounded, decoded histories. Never serialize process keys, storage lines or UI labels.
export function buildDiagnosticFiles(input: DiagnosticContext, view: UiLogState,
  groups: ProcessGroup[]): DiagnosticFiles {
  const summary = summaryLines(input, view.missed);
  const kernel: string[] = [];
  for (const entry of view.entries) {
    const text = entry.text.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ');
    kernel.push(`${timestamp(entry.tsMs)} #${entry.seq} [${entry.level}] ${text}`);
  }
  const process: string[] = [];
  let attempts = 0;
  let events = 0;
  for (const group of groups) {
    process.push(group.key ? `[Connection ${++attempts}]` : '[App and service]');
    if (group.partial) process.push('Missing connection start');
    for (const event of group.events) {
      process.push(`${timestamp(event.time)} [${event.role === 'vpn' ? 'VPN' : 'App'}] ${processMessage(event.kind)}`);
      events++;
    }
  }
  const source = view.source === 'service' ? 'service ring' : 'display cache only';
  summary.push(`Kernel logs: ${kernel.length} (${source}, unfiltered, unredacted)`, `Process logs: ${events}`);
  if (view.failed) summary.push('Latest kernel log read failed. Only previously read entries are included.');
  return {
    summary: summary.join('\n') + '\n',
    kernel: (kernel.length ? kernel.join('\n') : 'No kernel logs') + '\n',
    process: (process.length ? process.join('\n') : 'No process events') + '\n'
  };
}
