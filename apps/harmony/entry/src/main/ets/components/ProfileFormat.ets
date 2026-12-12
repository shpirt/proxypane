import { describeUserError, formatByteCount } from '@proxypane/contract';
import { ProfileMeta, SubscriptionQuota } from '@proxypane/profile-store';

export function profileRefreshFailure(item: ProfileMeta): string {
  if (item.source !== 'subscription' || !item.lastRefreshErrorCode ||
    (item.lastRefreshFailedAt > 0 && item.lastRefreshFailedAt < item.updatedAt)) return '';
  return describeUserError(item.lastRefreshErrorCode);
}

export function formatProfileTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '刚刚';
  }
  const date = new Date(ms);
  const now = new Date();
  const h = date.getHours() < 10 ? `0${date.getHours()}` : `${date.getHours()}`;
  const m = date.getMinutes() < 10 ? `0${date.getMinutes()}` : `${date.getMinutes()}`;
  if (date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()) {
    return `今天 ${h}:${m}`;
  }
  const mon = date.getMonth() + 1;
  const day = date.getDate();
  return `${mon}/${day} ${h}:${m}`;
}

export function formatProfileSource(item: ProfileMeta): string {
  const parts: string[] = [];
  parts.push(item.source === 'file' ? '本地文件' : '订阅');
  if (item.nodeCount > 0) {
    parts.push(`${item.nodeCount} 个节点`);
  }
  return parts.join(' · ');
}

export function formatProfileUpdate(item: ProfileMeta, compact: boolean): string {
  const time = formatProfileTime(item.updatedAt);
  const label = compact ? (time.startsWith('今天 ') ? time.slice(3) : time.split(' ')[0]) : time;
  return `${label} ${item.source === 'file' ? '导入' : '更新'}`;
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
  return Math.min(100, Math.max(2, Math.round((quotaUsedBytes(q) / q.total) * 100)));
}

export function quotaUsageText(q: SubscriptionQuota): string {
  const usedStr = formatQuotaBytes(quotaUsedBytes(q));
  if (q.total > 0) {
    return `已用 ${usedStr} / ${formatQuotaBytes(q.total)}`;
  }
  return `已用 ${usedStr}`;
}

export function formatExpireDate(expireSec: number): string {
  if (!Number.isFinite(expireSec) || expireSec <= 0) {
    return '';
  }
  const d = new Date(expireSec * 1000);
  const year = d.getFullYear();
  const mon = d.getMonth() + 1 < 10 ? `0${d.getMonth() + 1}` : `${d.getMonth() + 1}`;
  const day = d.getDate() < 10 ? `0${d.getDate()}` : `${d.getDate()}`;
  return `${year}-${mon}-${day}`;
}

export function formatAppScopeLabel(item: ProfileMeta): string {
  if (item.appScope === 'only') {
    return item.appCount > 0 ? `仅代理 ${item.appCount} 个应用` : '仅代理指定应用';
  }
  if (item.appScope === 'except') {
    return item.appCount > 0 ? `已绕过 ${item.appCount} 个应用` : '已绕过指定应用';
  }
  return '全部应用';
}
