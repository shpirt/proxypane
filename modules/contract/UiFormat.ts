import { CoreDescriptor } from './CoreDescriptor';
import { countOtherAppBundles } from './TunnelPlan';
import { tr } from './Localization';
import { LogEntry, LogLevel, ServiceSnapshot } from './ControlProtocol';
import { ConnectionStatus } from './ControlSessionClient';
import { AppProxyMode, DnsStrategy, RoutingMode } from './RoutingPolicy';

const UINT64_DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];

export function formatAppVersion(name: string, code?: number): string {
  return name && code !== undefined && Number.isInteger(code) && code > 0 ? `${name} (${code})` : name;
}

export function formatCoreVersion(core: CoreDescriptor): string {
  if (!core.linked || !core.coreId || !core.coreVersion) {
    return '';
  }
  const version = core.coreVersion.replace(/^v(?=[0-9])/, '');
  const label = `${core.coreId} ${version}`;
  return core.coreRevision ? `${label} (${core.coreRevision.slice(0, 12)})` : label;
}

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
    return tr('sync_reconnecting');
  }
  if (status === 'connecting') {
    return tr('connecting_to_service');
  }
  if (status === 'service_ended') {
    return snapshot !== undefined && snapshot.session.error === 'cleanup_failed' ? tr('cleanup_unconfirmed') : tr('disconnected');
  }
  if (status === 'disconnected') {
    if (snapshot !== undefined && snapshot.phase !== 'ending' && snapshot.session.state !== 'Idle') {
      return tr('status_unknown');
    }
    return snapshot !== undefined && snapshot.session.error === 'cleanup_failed' ? tr('cleanup_unconfirmed') : tr('disconnected');
  }
  if (snapshot === undefined) {
    return tr('disconnected');
  }
  if (snapshot.phase === 'ending') {
    if (snapshot.session.error === 'cleanup_failed') {
      return tr('cleanup_unconfirmed');
    }
    return snapshot.session.state === 'Failed' ? tr('stopped_unexpectedly') : tr('stopping');
  }
  const state = snapshot.session.state;
  if (state === 'Starting') {
    return tr('starting_vpn');
  }
  if (state === 'Connected') {
    return tr('connected');
  }
  if (state === 'Stopping') {
    return tr('disconnecting');
  }
  if (state === 'Failed') {
    return tr('cleanup_unconfirmed');
  }
  return tr('disconnected');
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
  const key = userErrorKey(code);
  return key ? tr(key) : '';
}

export function userErrorKey(code: string): string {
  const trimmed = code.trim();
  if (trimmed.length === 0 || trimmed === 'none') {
    return '';
  }
  if (trimmed === 'core_load_failed') {
    return 'error_core_load';
  }
  if (trimmed === 'start_failed' || trimmed === 'core_start_failed') {
    return 'error_core_start';
  }
  if (trimmed === 'tunnel_open_failed') {
    return 'error_tunnel_open';
  }
  if (trimmed === 'vpn_conflict') {
    return 'error_vpn_conflict';
  }
  if (trimmed === 'auth_denied') {
    return 'error_auth_denied';
  }
  if (trimmed === 'start_timeout') {
    return 'error_start_timeout';
  }
  if (trimmed === 'stop_timeout') {
    return 'error_stop_timeout';
  }
  if (trimmed === 'cleanup_failed') {
    return 'error_cleanup_failed';
  }
  if (trimmed === 'store_keystore_error' || trimmed === 'keystore_error') {
    return 'error_keystore';
  }
  if (trimmed === 'store_key_unavailable' || trimmed === 'key_unavailable') {
    return 'error_key_unavailable';
  }
  if (trimmed === 'store_integrity' || trimmed === 'integrity') {
    return 'error_integrity';
  }
  if (trimmed === 'vpn_active_disconnect_required') {
    return 'error_vpn_active';
  }
  if (trimmed === 'invalid_url') {
    return 'error_invalid_url';
  }
  if (trimmed === 'redirect_refused') {
    return 'error_redirect';
  }
  if (trimmed === 'too_large' || trimmed === 'store_too_large') {
    return 'error_too_large';
  }
  if (trimmed === 'invalid_utf8') {
    return 'error_invalid_utf8';
  }
  if (trimmed === 'validation_unavailable') {
    return 'error_validation_unavailable';
  }
  if (trimmed === 'invalid_config' || trimmed.startsWith('core_check:')) {
    return 'error_core_validation';
  }
  if (trimmed === 'invalid:json' || trimmed === 'profile_invalid:json') {
    return 'error_invalid_json';
  }
  if (trimmed === 'missing:dns.servers' || trimmed === 'profile_missing:dns.servers') {
    return 'error_missing_dns';
  }
  if (trimmed === 'url_unreadable') {
    return 'error_unreadable_url';
  }
  if (trimmed === 'http_status') {
    return 'error_http_status';
  }
  if (trimmed === 'network_error') {
    return 'error_network';
  }
  if (trimmed === 'subscription_session_changed') return 'error_subscription_session_changed';
  if (trimmed === 'profile_apply_required') return 'error_profile_apply_required';
  if (trimmed === 'not_found' || trimmed === 'store_not_found') {
    return 'error_profile_missing';
  }
  if (trimmed === 'invalid_argument' || trimmed === 'store_invalid_argument') {
    return 'error_invalid_input';
  }
  if (trimmed === 'busy') {
    return 'error_service_busy';
  }
  if (trimmed === 'ending') {
    return 'error_service_ending';
  }
  if (trimmed === 'not_running') {
    return 'error_vpn_inactive';
  }
  if (trimmed === 'group_not_found') {
    return 'error_group_missing';
  }
  if (trimmed === 'group_not_selectable') {
    return 'error_manual_selection';
  }
  if (trimmed === 'node_not_found') {
    return 'error_node_missing';
  }
  if (trimmed === 'mode_unavailable') {
    return 'error_routing_change';
  }
  if (trimmed === 'mode_not_found') {
    return 'error_mode_missing';
  }
  if (trimmed === 'probe_busy') {
    return 'error_probe_busy';
  }
  if (trimmed === 'cancelled') {
    return 'error_cancelled';
  }
  if (trimmed === 'unsupported') {
    return 'error_unsupported';
  }
  if (trimmed === 'tunnel_plan_changed') {
    return 'error_reconnect_required';
  }
  if (trimmed === 'reload_unsupported') {
    return 'error_reload_unsupported';
  }
  if (trimmed === 'reload_failed') {
    return 'error_reload_failed';
  }
  if (trimmed === 'policy_global_no_proxy' || trimmed === 'unsupported:policy.global_no_proxy' ||
    trimmed === 'profile_unsupported:policy.global_no_proxy') {
    return 'error_no_proxy_outbound';
  }
  if (trimmed === 'unsupported:apps.self_excluded' || trimmed === 'profile_unsupported:apps.self_excluded') {
    return 'error_apps_self_excluded';
  }
  if (trimmed === 'unsupported:apps.limit_with_self' || trimmed === 'profile_unsupported:apps.limit_with_self') {
    return 'error_apps_limit_with_self';
  }
  if (trimmed === 'policy_global_ambiguous' || trimmed === 'unsupported:policy.global_ambiguous' ||
    trimmed === 'profile_unsupported:policy.global_ambiguous') {
    return 'error_multiple_outbounds';
  }
  if (trimmed === 'policy_global_outbound' || trimmed === 'unsupported:policy.global_outbound' ||
    trimmed === 'profile_unsupported:policy.global_outbound') {
    return 'error_invalid_outbound';
  }
  if (trimmed === 'policy_direct_unsupported' || trimmed === 'unsupported:policy.direct_unsupported' ||
    trimmed === 'profile_unsupported:policy.direct_unsupported') {
    return 'error_direct_unsupported';
  }
  if (trimmed === 'invalid_policy' || trimmed === 'invalid:policy' ||
    trimmed === 'profile_invalid:policy') {
    return 'error_invalid_policy';
  }
  if (trimmed === 'invalid_profile' || trimmed.startsWith('profile_') || trimmed.startsWith('invalid:') ||
    trimmed.startsWith('missing:') || trimmed.startsWith('unsupported:') || trimmed.startsWith('unsupported_path:')) {
    return 'error_incompatible_profile';
  }
  return 'operation_failed';
}

export type PolicyTarget = 'mode' | 'outbound' | 'dns' | 'apps';

// Only actionable policy reasons belong in a short operation notice. In particular,
// "busy" and "not_running" have different meanings for startup and node commands.
export function policyErrorKey(target: PolicyTarget, code: string, memberApplied: boolean = false): string {
  if (memberApplied) {
    return code === 'invalid_response' ? 'outbound_changed_mode_unconfirmed' : 'outbound_changed_mode_failed';
  }
  if (code === 'invalid_response') return 'policy_unconfirmed';
  if (code === 'busy' || code === 'not_running' || code === 'ending') return 'policy_wait';
  const key = userErrorKey(code);
  switch (key) {
    case 'error_profile_apply_required':
    case 'error_apps_self_excluded':
    case 'error_apps_limit_with_self':
    case 'error_direct_unsupported':
    case 'error_no_proxy_outbound':
    case 'error_invalid_outbound':
    case 'error_multiple_outbounds':
    case 'error_mode_missing':
    case 'error_routing_change':
    case 'error_profile_missing':
      return key;
  }
  if (target === 'apps') return 'app_rules_failed';
  if (target === 'dns') return 'could_not_apply_dns_policy';
  return target === 'outbound' ? 'outbound_switch_failed' : 'could_not_apply_routing_policy';
}

export function formatRoutingModeLabel(mode: RoutingMode): string {
  if (mode === 'global') {
    return tr('global');
  }
  if (mode === 'direct') {
    return tr('direct');
  }
  return tr('rules');
}

export function formatDnsStrategyLabel(strategy: DnsStrategy): string {
  if (strategy === 'ipv4_only') {
    return tr('ipv4_only');
  }
  if (strategy === 'prefer_ipv4') {
    return tr('prefer_ipv4');
  }
  if (strategy === 'prefer_ipv6') {
    return tr('prefer_ipv6');
  }
  if (strategy === 'ipv6_only') {
    return tr('ipv6_only');
  }
  return tr('use_profile');
}

export function formatProbeDelay(delayMs: number | null, errorCode?: string): string {
  if (delayMs !== null && Number.isFinite(delayMs) && delayMs >= 0) {
    return `${Math.floor(delayMs)} ms`;
  }
  if (errorCode === 'timeout') {
    return tr('timeout');
  }
  if (errorCode === 'unsupported_outbound') {
    return tr('untestable');
  }
  if (errorCode === 'cancelled') {
    return tr('cancelled');
  }
  if (errorCode !== undefined && errorCode.length > 0) {
    return tr('failed');
  }
  return tr('untested');
}

// An empty manual list covers all apps. A saved list containing only self covers just this app.
export type AppProxyCount = number | 'selfOnly';

export function appProxyCount(mode: AppProxyMode, bundles: string[], selfBundle: string): AppProxyCount {
  if (mode !== 'only' || bundles.length === 0) return bundles.length;
  const others = countOtherAppBundles(bundles, selfBundle);
  return others === 0 ? 'selfOnly' : others;
}

export function formatAppProxySummary(mode: AppProxyMode, bundlesCount: AppProxyCount): string {
  if (bundlesCount === 'selfOnly') return tr('only_this_app');
  if (mode === 'all') {
    return tr('all_apps');
  }
  if (mode === 'except') {
    return bundlesCount > 0 ? tr('bypassed_count', [String(bundlesCount)]) : `${tr('bypass_list')} · ${tr('none_added')}`;
  }
  if (mode === 'only') {
    return bundlesCount > 0 ? tr('proxied_count', [String(bundlesCount)]) : `${tr('proxy_list')} · ${tr('none_added')}`;
  }
  return tr('use_profile');
}

export function formatLogLevel(level: LogLevel): string {
  switch (level) {
    case 'info': return tr('info');
    case 'warn': return tr('warn');
    case 'error': return tr('error');
    case 'debug': return tr('debug');
    case 'trace': return tr('trace');
    case 'fatal': return tr('fatal');
    case 'panic': return tr('panic_level');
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
