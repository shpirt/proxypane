import { tr, describeUserError, formatByteCount } from '@proxypane/contract';
import { ProfileMeta, SubscriptionQuota } from '@proxypane/profile-store';
import { ProfileCompatibilityIssue } from '@proxypane/vpn';

export function formatProfileCompatibility(issues: ProfileCompatibilityIssue[] | null | undefined): string {
  if (issues === undefined) return tr('compatibility_checking');
  if (issues === null) return tr('compatibility_unavailable');
  if (issues.length === 0) return tr('compatibility_checked');
  return issues.map((issue: ProfileCompatibilityIssue): string => {
    switch (issue) {
      case 'process': return tr('compatibility_process');
      case 'network': return tr('compatibility_network');
      case 'managed': return tr('compatibility_managed');
      case 'ignored': return tr('compatibility_skipped');
    }
  }).join('\n');
}

function refreshErrorCode(item: ProfileMeta): string {
  if (item.source !== 'subscription' || !item.lastRefreshErrorCode ||
    (item.lastRefreshFailedAt > 0 && item.lastRefreshFailedAt < item.updatedAt)) return '';
  const code = item.lastRefreshErrorCode.trim();
  // The repair instruction already covers this failure. Preserve independent download errors.
  if (code === 'none' || (code === 'url_unreadable' && item.status === 'url_unreadable')) return '';
  return code;
}

export function profileRefreshFailure(item: ProfileMeta): string {
  return describeUserError(refreshErrorCode(item));
}

export function profileRefreshSummary(item: ProfileMeta): string {
  const code = refreshErrorCode(item);
  if (!code) return '';
  if (code === 'http_status') return tr('profile_refresh_http');
  if (code === 'network_error') return tr('profile_refresh_network');
  if (code === 'invalid_config' || code === 'invalid_profile' || code === 'invalid_utf8' ||
    code.startsWith('invalid:') || code.startsWith('missing:') || code.startsWith('unsupported:') ||
    code.startsWith('unsupported_path:') || code.startsWith('core_check:')) return tr('profile_refresh_invalid');
  return tr('profile_refresh_failed');
}

export function formatProfileTime(ms: number, compact: boolean = false): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return tr('just_now');
  }
  const date = new Date(ms);
  const now = new Date();
  const h = date.getHours() < 10 ? `0${date.getHours()}` : `${date.getHours()}`;
  const m = date.getMinutes() < 10 ? `0${date.getMinutes()}` : `${date.getMinutes()}`;
  if (date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()) {
    return compact ? `${h}:${m}` : tr('today_time', [String(h), String(m)]);
  }
  const mon = date.getMonth() + 1;
  const day = date.getDate();
  const shortDate = tr('short_date', [String(mon), String(day)]);
  return compact ? shortDate : `${shortDate} ${h}:${m}`;
}

export function formatProfileSource(item: ProfileMeta): string {
  const parts: string[] = [];
  parts.push(item.source === 'file' ? tr('local_file') : tr('subscription'));
  if (item.nodeCount > 0) {
    parts.push(tr('node_count', [String(item.nodeCount)]));
  }
  return parts.join(' · ');
}

export function formatProfileUpdate(item: ProfileMeta, compact: boolean): string {
  const label = formatProfileTime(item.updatedAt, compact);
  return item.source === 'file' ? tr('import_time', [String(label)]) : tr('update_time', [String(label)]);
}

export function formatProfileSummaryLine(item: ProfileMeta): string {
  return `${formatProfileSource(item)} · ${formatProfileUpdate(item, false)}`;
}

export function formatQuotaBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  return formatByteCount(String(Math.floor(bytes)));
}

export function quotaUsedBytes(q: SubscriptionQuota): number {
  return Math.max(0, q.upload + q.download);
}

export function quotaExceeded(q: SubscriptionQuota): boolean {
  return q.total > 0 && quotaUsedBytes(q) >= q.total;
}

export function quotaPercent(q: SubscriptionQuota): number {
  if (q.total <= 0) {
    return 0;
  }
  return Math.min(100, (quotaUsedBytes(q) / q.total) * 100);
}

export function quotaUsedLabel(q: SubscriptionQuota): string {
  const usedStr = formatQuotaBytes(quotaUsedBytes(q));
  if (q.total > 0) {
    const total = formatQuotaBytes(q.total);
    const unit = total.slice(total.lastIndexOf(' '));
    const used = usedStr.endsWith(unit) ? usedStr.slice(0, -unit.length) : usedStr;
    return tr('quota_used', [used]);
  }
  return tr('quota_used', [String(usedStr)]);
}

export function quotaTotalSuffix(q: SubscriptionQuota): string {
  return q.total > 0 ? ' ' + tr('quota_total_suffix', [formatQuotaBytes(q.total)]) : '';
}

export function formatExpiry(expireSec: number): string {
  if (!Number.isFinite(expireSec) || expireSec <= 0) {
    return '';
  }
  const d = new Date(expireSec * 1000);
  const year = d.getFullYear();
  const mon = d.getMonth() + 1 < 10 ? `0${d.getMonth() + 1}` : `${d.getMonth() + 1}`;
  const day = d.getDate() < 10 ? `0${d.getDate()}` : `${d.getDate()}`;
  return tr('expiry', [String(year), mon, day]);
}

export function formatAppScopeLabel(item: ProfileMeta): string {
  if (item.appScope === 'only') {
    return item.appCount > 0 ? tr('proxied_count', [String(item.appCount)]) : tr('proxy_selected_apps_only');
  }
  if (item.appScope === 'except') {
    return item.appCount > 0 ? tr('bypassed_count', [String(item.appCount)]) : tr('selected_apps_bypass_vpn');
  }
  return tr('all_apps');
}
