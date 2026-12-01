import { ServiceSnapshot } from './ControlProtocol';
import { ConnectionStatus } from './ControlSessionClient';
import { CoreDescriptor } from './CoreDescriptor';
import { DnsStrategy, RoutingMode } from './RoutingPolicy';
import { NotificationPermission } from './VpnNotification';

export const MAX_DIAGNOSTIC_LOG_LINES = 40;
export const MAX_DIAGNOSTIC_LINE_CHARS = 200;
export const MAX_DIAGNOSTIC_REPORT_CHARS = 8192;

export interface DiagnosticInput {
  appVersion: string;
  core: CoreDescriptor;
  status: ConnectionStatus;
  snapshot: ServiceSnapshot | undefined;
  routingMode: RoutingMode;
  dnsStrategy: DnsStrategy;
  notificationPermission: NotificationPermission;
  profileCount: number;
  hasSelectedProfile: boolean;
  logs: string[];
}

const SAFE_TOKEN = /^[A-Za-z0-9._:/-]{1,64}$/;

function sanitizeToken(value: string, fallback: string): string {
  const trimmed = value.trim();
  return SAFE_TOKEN.test(trimmed) ? trimmed : fallback;
}

export function sanitizeDiagnosticText(line: string): string {
  let clean = line.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  clean = clean.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1<redacted>@');
  clean = clean.replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1?<redacted>');
  clean = clean.replace(
    /(\b(?:token|password|passwd|secret|apikey|api_key|authorization|auth|uuid|key)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;\]})]+)/gi,
    '$1<redacted>'
  );
  if (clean.length > MAX_DIAGNOSTIC_LINE_CHARS) {
    clean = clean.slice(0, MAX_DIAGNOSTIC_LINE_CHARS) + '...';
  }
  return clean;
}

export function buildDiagnosticReport(input: DiagnosticInput): string {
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
    'ProxyPane 脱敏诊断报告',
    `应用版本: ${appVer}`,
    `内核: ${coreId} (${familyId}) 版本=${coreVer} ABI=${abi} 提交=${rev12} 链接=${core.linked ? 'true' : 'false'}`,
    `连接状态: status=${input.status} phase=${phase} state=${state} error=${err} reason=${reason}`,
    `策略: routing=${input.routingMode} dns=${input.dnsStrategy} notification=${input.notificationPermission}`,
    `配置概况: count=${safeCount} selected=${input.hasSelectedProfile ? 'yes' : 'no'}`,
    `能力统计: supported=${supported} unverified=${unverified} unsupported=${unsupported}`,
    `最近日志 (最多 ${MAX_DIAGNOSTIC_LOG_LINES} 条):`
  ];

  const tail = input.logs.slice(-MAX_DIAGNOSTIC_LOG_LINES);
  if (tail.length === 0) {
    lines.push('无');
  } else {
    for (let i = 0; i < tail.length; i++) {
      lines.push(sanitizeDiagnosticText(tail[i]));
    }
  }

  const report = lines.join('\n');
  if (report.length > MAX_DIAGNOSTIC_REPORT_CHARS) {
    return report.slice(0, MAX_DIAGNOSTIC_REPORT_CHARS);
  }
  return report;
}
