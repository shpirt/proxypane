import { ServiceSnapshot } from './ControlProtocol';
import { ConnectionStatus } from './ControlSessionClient';
import { CoreDescriptor } from './CoreDescriptor';
import { ProcessGroup, processMessage } from './ProcessHistory';
import { DnsStrategy, RoutingMode } from './RoutingPolicy';
import { UiLogState } from './UiLogReader';
import { NotificationPermission } from './VpnNotification';

export const MAX_DIAGNOSTIC_LOG_LINES = 40;
export const MAX_DIAGNOSTIC_LINE_CHARS = 200;
export const MAX_DIAGNOSTIC_REPORT_CHARS = 8192;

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

export interface DiagnosticInput extends DiagnosticContext {
  missedLogs: number;
  logs: string[];
}

export interface DiagnosticFiles {
  summary: string;
  kernel: string;
  process: string;
}

const SAFE_TOKEN = /^[A-Za-z0-9._:/-]{1,64}$/;
const SHARE_URI_SCHEMES = new Set<string>([
  'vmess', 'vless', 'trojan', 'ss', 'ssr', 'hysteria', 'hysteria2', 'hy2',
  'tuic', 'wireguard', 'wg', 'anytls', 'naive', 'socks', 'socks4', 'socks5'
]);

function sanitizeToken(value: string, fallback: string): string {
  const trimmed = value.trim();
  return SAFE_TOKEN.test(trimmed) ? trimmed : fallback;
}

function redactLine(line: string): string {
  let clean = line.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  clean = clean.replace(
    /([a-z][a-z0-9+.-]*:\/\/)([^\s"'<>)\]}]+)/gi,
    (_m: string, schemePrefix: string, rest: string) => {
      const scheme = schemePrefix.slice(0, -3).toLowerCase();
      if (SHARE_URI_SCHEMES.has(scheme)) {
        return `${schemePrefix}<redacted>`;
      }
      const pathIdx = rest.search(/[/?#]/);
      const authority = pathIdx === -1 ? rest : rest.slice(0, pathIdx);
      const suffix = pathIdx === -1 ? '' : rest.slice(pathIdx);
      const atIdx = authority.lastIndexOf('@');
      const redactedAuthority = atIdx > 0 ? `<redacted>@${authority.slice(atIdx + 1)}` : authority;
      if (suffix.length === 0) {
        return `${schemePrefix}${redactedAuthority}`;
      }
      if (suffix.startsWith('/')) {
        const hasNonEmptyPath = suffix.length > 1 && suffix[1] !== '?' && suffix[1] !== '#';
        if (hasNonEmptyPath) {
          return `${schemePrefix}${redactedAuthority}/<redacted>`;
        }
        const qIdx = suffix.search(/[?#]/);
        return qIdx === -1
          ? `${schemePrefix}${redactedAuthority}/`
          : `${schemePrefix}${redactedAuthority}/${suffix[qIdx]}<redacted>`;
      }
      return `${schemePrefix}${redactedAuthority}${suffix[0]}<redacted>`;
    }
  );
  return redactFields(clean);
}

// Stop only at a matching delimiter. Truncated quoted values are sensitive to end of line.
function quotedEnd(line: string, start: number): number {
  const escaped = line[start] === '\\';
  const open = escaped ? start + 1 : start;
  const quote = line[open];
  let slashes = 0;
  for (let i = open + 1; i < line.length; i++) {
    if (line[i] === '\\') {
      slashes++;
      continue;
    }
    // Double-escaped JSON has one extra slash before each quote.
    if (line[i] === quote && (escaped ? slashes % 4 === 1 : slashes % 2 === 0)) return i + 1;
    slashes = 0;
  }
  return line.length;
}

function fieldEnd(line: string, start: number, header: boolean): number {
  let i = start;
  while (i < line.length) {
    const c = line[i];
    const quoted = c === '"' || c === "'" || (c === '\\' && (line[i + 1] === '"' || line[i + 1] === "'"));
    if (quoted && (header || i === start)) {
      i = quotedEnd(line, i);
      if (!header) return i;
    } else if (';]})'.includes(c) || (!header && ' ,'.includes(c))) {
      break;
    } else {
      i++;
    }
  }
  return i;
}

function redactFields(line: string): string {
  const key = /(?:^|[^A-Za-z0-9])(?:token|password|passwd|secret|apikey|api_key|authorization|auth|uuid|key)(?:\\?["'])?\s*[:=]\s*((?:bearer|basic|digest)\s+)?/gi;
  let from = 0;
  let result = '';
  let match = key.exec(line);
  while (match !== null) {
    result += line.slice(from, key.lastIndex) + '<redacted>';
    // Digest parameters can contain spaces, commas and quoted semicolons.
    from = fieldEnd(line, key.lastIndex, match[1] !== undefined);
    key.lastIndex = from;
    match = key.exec(line);
  }
  return result + line.slice(from);
}

export function sanitizeDiagnosticText(line: string): string {
  const clean = redactLine(line);
  return clean.length > MAX_DIAGNOSTIC_LINE_CHARS ? clean.slice(0, MAX_DIAGNOSTIC_LINE_CHARS) + '...' : clean;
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
    'ProxyPane 脱敏诊断报告',
    `应用版本: ${appVer}`,
    `内核: ${coreId} (${familyId}) 版本=${coreVer} ABI=${abi} 提交=${rev12} 链接=${core.linked ? 'true' : 'false'}`,
    `连接状态: status=${input.status} phase=${phase} state=${state} error=${err} reason=${reason}`,
    `策略: routing=${input.routingMode} dns=${input.dnsStrategy} notification=${input.notificationPermission}`,
    `配置概况: count=${safeCount} selected=${input.hasSelectedProfile ? 'yes' : 'no'}`,
    `能力统计: supported=${supported} unverified=${unverified} unsupported=${unsupported}`
  ];
  if (Number.isSafeInteger(missed) && missed > 0) {
    lines.push(`累计未读取日志: ${missed} 条（缓存已覆盖）`);
  }
  return lines;
}

export function buildDiagnosticReport(input: DiagnosticInput): string {
  const lines = summaryLines(input, input.missedLogs);
  lines.push(`最近日志 (最多 ${MAX_DIAGNOSTIC_LOG_LINES} 条):`);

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

function timestamp(ms: number): string {
  return ms > 0 && ms <= 8640000000000000 ? new Date(ms).toISOString() : '-';
}

// Use the bounded, decoded histories. Never serialize process keys, storage lines or UI labels.
export function buildDiagnosticFiles(input: DiagnosticContext, view: UiLogState,
  groups: ProcessGroup[]): DiagnosticFiles {
  const summary = summaryLines(input, view.missed);
  const kernel: string[] = [];
  for (const entry of view.entries) {
    kernel.push(`${timestamp(entry.tsMs)} #${entry.seq} [${entry.level}] ${redactLine(entry.text)}`);
  }
  const process: string[] = [];
  let attempts = 0;
  let events = 0;
  for (const group of groups) {
    process.push(group.key ? `[连接 ${++attempts}]` : '[应用与服务]');
    for (const event of group.events) {
      process.push(`${timestamp(event.time)} [${event.role === 'vpn' ? 'VPN' : '应用'}] ${processMessage(event.kind)}`);
      events++;
    }
  }
  summary.push(`内核日志: ${kernel.length} 条（当前缓存，未按搜索或级别筛选）`, `进程日志: ${events} 条`);
  if (view.failed) summary.push('最近一次内核日志读取失败，仅保留已读取的记录');
  return {
    summary: summary.join('\n') + '\n',
    kernel: (kernel.length ? kernel.join('\n') : '暂无内核日志') + '\n',
    process: (process.length ? process.join('\n') : '暂无进程记录') + '\n'
  };
}
