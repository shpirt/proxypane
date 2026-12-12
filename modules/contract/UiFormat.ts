import { LogEntry, LogLevel, ServiceSnapshot } from './ControlProtocol';
import { ConnectionStatus } from './ControlSessionClient';
import { AppProxyMode, DnsStrategy, RoutingMode } from './RoutingPolicy';

const UINT64_DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];

export function formatByteCount(decimalStr: string): string {
  if (!UINT64_DECIMAL.test(decimalStr)) {
    return '0 B';
  }
  const value = BigInt(decimalStr);
  if (value < 1024n) {
    return `${value.toString()} B`;
  }
  let unitIdx = 0;
  let divisor = 1n;
  while (unitIdx < BYTE_UNITS.length - 1 && value >= divisor * 1024n) {
    divisor *= 1024n;
    unitIdx++;
  }
  let scaled = (value * 100n + divisor / 2n) / divisor;
  if (scaled >= 102400n && unitIdx < BYTE_UNITS.length - 1) {
    unitIdx++;
    scaled = 100n;
  }
  const whole = scaled / 100n;
  const frac = Number(scaled % 100n);
  const fracStr = frac < 10 ? `0${frac}` : `${frac}`;
  return `${whole.toString()}.${fracStr} ${BYTE_UNITS[unitIdx]}`;
}

export function formatByteRate(decimalStr: string): string {
  return `${formatByteCount(decimalStr)}/s`;
}

export function formatDuration(uptimeMs: number): string {
  if (!Number.isFinite(uptimeMs) || uptimeMs <= 0) {
    return '00:00:00';
  }
  const totalSec = Math.floor(uptimeMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const hStr = hours < 10 ? `0${hours}` : `${hours}`;
  const mStr = mins < 10 ? `0${mins}` : `${mins}`;
  const sStr = secs < 10 ? `0${secs}` : `${secs}`;
  return `${hStr}:${mStr}:${sStr}`;
}

export function formatServiceStateLabel(status: ConnectionStatus, snapshot: ServiceSnapshot | undefined): string {
  if (status === 'syncing') {
    return '状态待同步（正在重连）';
  }
  if (status === 'connecting') {
    return '正在连接服务';
  }
  if (status === 'service_ended') {
    return snapshot !== undefined && snapshot.session.error === 'cleanup_failed' ? '清理未确认' : '未连接';
  }
  if (status === 'disconnected') {
    if (snapshot !== undefined && snapshot.phase !== 'ending' && snapshot.session.state !== 'Idle') {
      return '状态未确认';
    }
    return snapshot !== undefined && snapshot.session.error === 'cleanup_failed' ? '清理未确认' : '未连接';
  }
  if (snapshot === undefined) {
    return '未连接';
  }
  if (snapshot.phase === 'ending') {
    if (snapshot.session.error === 'cleanup_failed') {
      return '清理未确认';
    }
    return snapshot.session.state === 'Failed' ? '已停止（异常）' : '正在结束';
  }
  const state = snapshot.session.state;
  if (state === 'Starting') {
    return '正在启动 VPN';
  }
  if (state === 'Connected') {
    return '已连接';
  }
  if (state === 'Stopping') {
    return '正在断开';
  }
  if (state === 'Failed') {
    return '清理未确认';
  }
  return '未连接';
}

export function canStartConnection(status: ConnectionStatus, snapshot: ServiceSnapshot | undefined,
  hasSelectedProfile: boolean, coreLinked: boolean): boolean {
  if (!hasSelectedProfile || !coreLinked) {
    return false;
  }
  if (status === 'connecting' || status === 'syncing') {
    return false;
  }
  if (status === 'disconnected' && snapshot !== undefined && snapshot.phase !== 'ending' &&
    snapshot.session.state !== 'Idle') {
    return false;
  }
  if (status === 'connected' && snapshot !== undefined && snapshot.phase !== 'waiting') {
    return false;
  }
  return true;
}

export function canCancelConnection(status: ConnectionStatus, snapshot: ServiceSnapshot | undefined): boolean {
  if (status === 'connecting') {
    return true;
  }
  return status === 'connected' && snapshot !== undefined &&
    snapshot.phase === 'session' && snapshot.session.state === 'Starting';
}

export function canStopConnection(status: ConnectionStatus, snapshot: ServiceSnapshot | undefined): boolean {
  if (status === 'connecting' || status === 'syncing' || status === 'connected') {
    return true;
  }
  if (status === 'service_ended') {
    return false;
  }
  return snapshot !== undefined && snapshot.phase !== 'ending' && snapshot.session.state !== 'Idle';
}

/** Maps known sanitized diagnostic codes to user-facing messages; never echoes unknown raw strings. */
export function describeUserError(code: string): string {
  const trimmed = code.trim();
  if (trimmed.length === 0 || trimmed === 'none') {
    return '';
  }
  if (trimmed === 'start_failed' || trimmed === 'core_start_failed') {
    return '内核启动失败，请检查配置兼容性和网络权限';
  }
  if (trimmed === 'tunnel_open_failed') {
    return 'VPN 隧道创建失败，请确认系统 VPN 授权后重试';
  }
  if (trimmed === 'vpn_conflict') {
    return '已有其他应用的 VPN 正在运行，请先断开后再试';
  }
  if (trimmed === 'auth_denied') {
    return '未开启系统 VPN 权限，请重新连接并在系统弹窗中点击允许';
  }
  if (trimmed === 'start_timeout') {
    return '启动超时并已触发回收，请重试';
  }
  if (trimmed === 'stop_timeout') {
    return '断开等待超时，后台仍在清理资源';
  }
  if (trimmed === 'cleanup_failed') {
    return '内核清理未确认，服务正在退出以回收资源';
  }
  if (trimmed === 'store_keystore_error' || trimmed === 'keystore_error') {
    return '配置加解密暂时不可用，请稍后重试';
  }
  if (trimmed === 'store_key_unavailable' || trimmed === 'key_unavailable') {
    return '配置密钥不可用，请重新导入配置或更新订阅地址';
  }
  if (trimmed === 'store_integrity' || trimmed === 'integrity') {
    return '配置完整性校验未通过，请重新导入或更新订阅';
  }
  if (trimmed === 'vpn_active_disconnect_required') {
    return 'VPN 活动期间禁止修改配置，请先断开连接';
  }
  if (trimmed === 'invalid_url') {
    return '仅支持有效的 https:// 订阅地址';
  }
  if (trimmed === 'redirect_refused') {
    return '订阅重定向被拒绝（不支持降级或超出跳转限制）';
  }
  if (trimmed === 'too_large' || trimmed === 'store_too_large') {
    return '配置或响应体超出大小限制';
  }
  if (trimmed === 'invalid_utf8') {
    return '配置文件或订阅响应不是有效的 UTF-8 文本';
  }
  if (trimmed === 'invalid_config' || trimmed.startsWith('core_check:')) {
    return '配置内核校验未通过，请检查节点与规则格式';
  }
  if (trimmed === 'invalid:json' || trimmed === 'profile_invalid:json') {
    return '配置内容不是有效的 JSON';
  }
  if (trimmed === 'missing:dns.servers' || trimmed === 'profile_missing:dns.servers') {
    return '配置缺少 DNS 服务器';
  }
  if (trimmed === 'url_unreadable') {
    return '订阅地址已无法解密，请点击「修复地址」重新输入';
  }
  if (trimmed === 'http_status') {
    return '订阅服务器返回异常状态码，请稍后重试';
  }
  if (trimmed === 'network_error') {
    return '订阅网络请求失败，请检查网络后重试';
  }
  if (trimmed === 'not_found' || trimmed === 'store_not_found') {
    return '目标配置或上一版本不存在';
  }
  if (trimmed === 'invalid_argument' || trimmed === 'store_invalid_argument') {
    return '输入参数格式无效';
  }
  if (trimmed === 'busy') {
    return '当前服务进程已承载过会话，请稍后重试';
  }
  if (trimmed === 'ending') {
    return 'VPN 服务正在结束，请稍后重试';
  }
  if (trimmed === 'not_running') {
    return 'VPN 未处于已连接状态，无法操作节点';
  }
  if (trimmed === 'group_not_found') {
    return '目标策略组不存在';
  }
  if (trimmed === 'group_not_selectable') {
    return '该策略组不支持手动切换节点';
  }
  if (trimmed === 'node_not_found') {
    return '目标节点不在该策略组中';
  }
  if (trimmed === 'mode_unavailable') {
    return '当前配置不支持热切换路由模式';
  }
  if (trimmed === 'mode_not_found') {
    return '当前配置不包含目标路由模式';
  }
  if (trimmed === 'probe_busy') {
    return '已有延迟测速正在进行，请稍后重试';
  }
  if (trimmed === 'cancelled') {
    return '操作已取消';
  }
  if (trimmed === 'unsupported') {
    return '当前内核不支持该能力';
  }
  if (trimmed === 'tunnel_plan_changed') {
    return '新配置的隧道或分应用规则不同，需要重建 VPN';
  }
  if (trimmed === 'reload_unsupported') {
    return '当前服务版本不支持热重载，将重新建立连接';
  }
  if (trimmed === 'reload_failed') {
    return '配置热重载失败，请检查日志或重试';
  }
  if (trimmed === 'policy_global_no_proxy' || trimmed === 'unsupported:policy.global_no_proxy' ||
    trimmed === 'profile_unsupported:policy.global_no_proxy') {
    return '当前配置未定义代理出站，无法使用全局模式';
  }
  if (trimmed === 'policy_global_ambiguous' || trimmed === 'unsupported:policy.global_ambiguous' ||
    trimmed === 'profile_unsupported:policy.global_ambiguous') {
    return '当前配置存在多个代理出站且未指定默认出口，请先明确选择全局出站';
  }
  if (trimmed === 'policy_global_outbound' || trimmed === 'unsupported:policy.global_outbound' ||
    trimmed === 'profile_unsupported:policy.global_outbound') {
    return '所选全局出站不可用或不属于代理出站';
  }
  if (trimmed === 'policy_direct_unsupported' || trimmed === 'unsupported:policy.direct_unsupported' ||
    trimmed === 'profile_unsupported:policy.direct_unsupported') {
    return '当前配置不支持直连模式';
  }
  if (trimmed === 'invalid_policy' || trimmed === 'invalid:policy' ||
    trimmed === 'profile_invalid:policy') {
    return '路由或 DNS 策略参数无效';
  }
  if (trimmed === 'invalid_profile' || trimmed.startsWith('profile_') || trimmed.startsWith('invalid:') ||
    trimmed.startsWith('missing:') || trimmed.startsWith('unsupported:') || trimmed.startsWith('unsupported_path:')) {
    return '配置字段不兼容或含受限项';
  }
  return '操作未能完成，请查看脱敏诊断日志';
}

export function formatRoutingModeLabel(mode: RoutingMode): string {
  if (mode === 'global') {
    return '全局';
  }
  if (mode === 'direct') {
    return '直连';
  }
  return '规则';
}

export function formatDnsStrategyLabel(strategy: DnsStrategy): string {
  if (strategy === 'ipv4_only') {
    return '仅 IPv4';
  }
  if (strategy === 'prefer_ipv4') {
    return '优先 IPv4';
  }
  if (strategy === 'prefer_ipv6') {
    return '优先 IPv6';
  }
  if (strategy === 'ipv6_only') {
    return '仅 IPv6';
  }
  return '跟随配置';
}

export function formatProbeDelay(delayMs: number | null, errorCode?: string): string {
  if (delayMs !== null && Number.isFinite(delayMs) && delayMs >= 0) {
    return `${Math.floor(delayMs)} ms`;
  }
  if (errorCode === 'timeout') {
    return '超时';
  }
  if (errorCode === 'unsupported_outbound') {
    return '不可测';
  }
  if (errorCode === 'cancelled') {
    return '已取消';
  }
  if (errorCode !== undefined && errorCode.length > 0) {
    return '失败';
  }
  return '未测速';
}

export function formatAppProxySummary(mode: AppProxyMode, bundlesCount: number): string {
  if (mode === 'all') {
    return '全部应用';
  }
  if (mode === 'except') {
    return `已绕过 ${bundlesCount} 个应用`;
  }
  if (mode === 'only') {
    return `仅代理 ${bundlesCount} 个应用`;
  }
  return '跟随配置';
}

export function formatLogLevel(level: LogLevel): string {
  switch (level) {
    case 'info': return '信息';
    case 'warn': return '警告';
    case 'error': return '错误';
    case 'debug': return '调试';
    case 'trace': return '追踪';
    case 'fatal': return '致命';
    case 'panic': return 'Panic';
  }
}

// Elide just the recognized display prefix. Keep context, source tags and the stored message intact.
const LOG_PREFIX = /^([A-Z]+)\[(?:[0-9]{4}|[1-9][0-9]{4,9})\] (?=\S)/;

export function formatLogMessage(entry: LogEntry): string {
  const prefix = LOG_PREFIX.exec(entry.text);
  if (prefix === null || prefix[1] !== entry.level.toUpperCase()) {
    return entry.text;
  }
  return entry.text.slice(prefix[0].length);
}

export interface LogRow {
  entry: LogEntry;
  missedBefore: number;
}

function matchesLog(entry: LogEntry, level: LogLevel | 'all', term: string): boolean {
  return (level === 'all' || entry.level === level) && (!term || entry.text.toLowerCase().includes(term));
}

export function visibleLogs(entries: LogEntry[], level: LogLevel | 'all', query: string): LogEntry[] {
  const term = query.trim().toLowerCase();
  if (level === 'all' && !term) {
    return entries;
  }
  return entries.filter((entry: LogEntry): boolean => matchesLog(entry, level, term));
}

export function visibleLogRows(entries: LogEntry[], level: LogLevel | 'all', query: string): LogRow[] {
  const term = query.trim().toLowerCase();
  const rows: LogRow[] = [];
  let missed = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    // Only the unfiltered stream has consecutive sequence numbers. Require a visible row on both sides.
    if (rows.length > 0) {
      missed += Math.max(0, entry.seq - entries[i - 1].seq - 1);
    }
    if (matchesLog(entry, level, term)) {
      rows.push({ entry, missedBefore: missed });
      missed = 0;
    }
  }
  return rows;
}
