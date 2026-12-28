import { AppProxyCount } from './UiFormat';
import { tr } from './Localization';
import { AppProxyMode } from './RoutingPolicy';

export type ConnectionStateFilter = 'active' | 'closed' | 'all';

export type ConnectionSortMode = 'date' | 'rate' | 'total';

export interface ConnectionRecord {
  id: string;
  domain: string;
  destination: string;
  source: string;
  network: string;
  ipVersion: number;
  protocol: string;
  inbound: string;
  inboundType: string;
  rule: string;
  outbound: string;
  outboundType: string;
  chain: string[];
  uploadBytes: string;
  downloadBytes: string;
  uploadRate: string;
  downloadRate: string;
  createdAtMs: number;
  closedAtMs: number | null;
}

export interface ConnectionsSnapshot {
  connections: ConnectionRecord[];
  activeCount: number;
  closedCount: number;
  capturedAtMs: number;
}

export interface ConnectionCounts {
  active: number;
  closed: number;
  all: number;
}

export interface ConnectionRowPresentation {
  title: string;
  rightTopText: string;
  rightTopMuted: boolean;
  protocolLabel: string;
  outboundLabel: string;
  isRejected: boolean;
  metaTail: string;
  totalsText: string;
}

export interface AppProxyBentoSummary {
  modeLabel: string;
  listLabel: string;
}

const UINT64_DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
const COMPACT_BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

export function isConnectionActive(record: ConnectionRecord): boolean {
  return record.closedAtMs === null;
}

export function countConnections(connections: ConnectionRecord[]): ConnectionCounts {
  let active = 0;
  let closed = 0;
  for (let i = 0; i < connections.length; i++) {
    if (isConnectionActive(connections[i])) {
      active += 1;
    } else {
      closed += 1;
    }
  }
  return {
    active: active,
    closed: closed,
    all: connections.length
  };
}

export function parseUint64Safe(decimalStr: string): bigint {
  if (!UINT64_DECIMAL.test(decimalStr)) {
    return 0n;
  }
  return BigInt(decimalStr);
}

export function formatCompactBytes(decimalStr: string): string {
  const value = parseUint64Safe(decimalStr);
  if (value === 0n) {
    return '0 B';
  }
  if (value < 1024n) {
    return `${value.toString()} B`;
  }
  let unitIdx = 0;
  let divisor = 1n;
  while (unitIdx < COMPACT_BYTE_UNITS.length - 1 && value >= divisor * 1024n) {
    divisor *= 1024n;
    unitIdx++;
  }
  let scaled = (value * 10n + divisor / 2n) / divisor;
  if (scaled >= 10240n && unitIdx < COMPACT_BYTE_UNITS.length - 1) {
    unitIdx++;
    divisor *= 1024n;
    scaled = 10n;
  }
  if (scaled >= 1000n) {
    const whole = (value + divisor / 2n) / divisor;
    if (whole >= 1024n && unitIdx < COMPACT_BYTE_UNITS.length - 1) {
      unitIdx++;
      return `1.0 ${COMPACT_BYTE_UNITS[unitIdx]}`;
    }
    return `${whole.toString()} ${COMPACT_BYTE_UNITS[unitIdx]}`;
  }
  const whole = scaled / 10n;
  const frac = Number(scaled % 10n);
  return `${whole.toString()}.${frac} ${COMPACT_BYTE_UNITS[unitIdx]}`;
}

export function stripDestinationPort(destination: string): string {
  const trimmed = destination.trim();
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx > 1) {
      return trimmed.slice(1, closeIdx);
    }
  }
  const firstColon = trimmed.indexOf(':');
  const lastColon = trimmed.lastIndexOf(':');
  if (firstColon > 0 && firstColon === lastColon) {
    return trimmed.slice(0, lastColon);
  }
  return trimmed;
}

export function hasDistinctDomain(record: ConnectionRecord): boolean {
  const domain = record.domain.trim();
  if (domain.length === 0) {
    return false;
  }
  const destHost = stripDestinationPort(record.destination);
  return domain.toLowerCase() !== destHost.toLowerCase();
}

export function displayConnectionTitle(record: ConnectionRecord): string {
  if (hasDistinctDomain(record)) {
    return record.domain.trim();
  }
  const dest = record.destination.trim();
  if (dest.length > 0) {
    return dest;
  }
  const domain = record.domain.trim();
  if (domain.length > 0) {
    return domain;
  }
  return record.id;
}

export function formatConnectionDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return '0s';
  }
  const totalSec = Math.floor(durationMs / 1000);
  if (totalSec < 60) {
    return `${totalSec}s`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) {
    return `${mins}m ${secs}s`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}

function padTwo(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function formatClockTime(epochMs: number, includeSeconds: boolean): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) {
    return '—';
  }
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) {
    return '—';
  }
  const hh = padTwo(d.getHours());
  const mm = padTwo(d.getMinutes());
  if (!includeSeconds) {
    return `${hh}:${mm}`;
  }
  const ss = padTwo(d.getSeconds());
  return `${hh}:${mm}:${ss}`;
}

export function formatConnectionChain(chain: string[], fallbackOutbound: string): string {
  const parts: string[] = [];
  for (let i = chain.length - 1; i >= 0; i--) {
    const item = chain[i].trim();
    if (item.length > 0) {
      parts.push(item);
    }
  }
  if (parts.length > 0) {
    return parts.join(' → ');
  }
  const fallback = fallbackOutbound.trim();
  return fallback.length > 0 ? fallback : '—';
}

export function formatTransportLabel(record: ConnectionRecord): string {
  const parts: string[] = [];
  const net = record.network.trim().toUpperCase();
  if (net.length > 0) {
    parts.push(net);
  }
  if (record.ipVersion === 4 || record.ipVersion === 6) {
    parts.push(`IPv${record.ipVersion}`);
  }
  const proto = record.protocol.trim().toUpperCase();
  if (proto.length > 0) {
    parts.push(proto);
  }
  return parts.length > 0 ? parts.join(' · ') : '—';
}

export function formatInboundLabel(record: ConnectionRecord): string {
  const inboundType = record.inboundType.trim();
  const inbound = record.inbound.trim();
  if (inboundType.length > 0 && inbound.length > 0) {
    return `${inboundType}/${inbound}`;
  }
  if (inboundType.length > 0) {
    return inboundType;
  }
  if (inbound.length > 0) {
    return inbound;
  }
  return '—';
}

export function presentConnectionRow(record: ConnectionRecord, nowMs: number): ConnectionRowPresentation {
  const active = isConnectionActive(record);
  let rightTopText = tr('idle');
  let rightTopMuted = true;
  let metaTail = '0s';

  if (active) {
    const upRate = parseUint64Safe(record.uploadRate);
    const downRate = parseUint64Safe(record.downloadRate);
    const rateSum = upRate + downRate;
    if (rateSum > 0n) {
      if (downRate === 0n) {
        rightTopText = `↑ ${formatCompactBytes(upRate.toString())}/s`;
      } else {
        rightTopText = upRate === 0n ? `↓ ${formatCompactBytes(downRate.toString())}/s` :
          `↑ ${formatCompactBytes(upRate.toString())}/s · ↓ ${formatCompactBytes(downRate.toString())}/s`;
      }
      rightTopMuted = false;
    }
    const elapsedMs = nowMs > record.createdAtMs ? nowMs - record.createdAtMs : 0;
    metaTail = formatConnectionDuration(elapsedMs);
  } else {
    const closedAt = record.closedAtMs !== null ? record.closedAtMs : 0;
    rightTopText = formatClockTime(record.createdAtMs, true);
    rightTopMuted = true;
    const durMs = closedAt > record.createdAtMs ? closedAt - record.createdAtMs : 0;
    metaTail = formatConnectionDuration(durMs);
  }

  const net = record.network.trim();
  const protocolLabel = (net.length > 0 ? net : 'tcp').toUpperCase();
  const outbound = (record.chain[0] || record.outbound).trim();
  const outboundLabel = outbound.length > 0 ? outbound : '—';
  const isRejected = record.outboundType === 'block' || record.outboundType === 'reject';
  const totalsText = `↑ ${formatCompactBytes(record.uploadBytes)} · ↓ ${formatCompactBytes(record.downloadBytes)}`;

  return {
    title: displayConnectionTitle(record),
    rightTopText: rightTopText,
    rightTopMuted: rightTopMuted,
    protocolLabel: protocolLabel,
    outboundLabel: outboundLabel,
    isRejected: isRejected,
    metaTail: metaTail,
    totalsText: totalsText
  };
}

export function matchesConnectionSearch(record: ConnectionRecord, query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) {
    return true;
  }
  const tokens = trimmed.split(/\s+/);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.length === 0) {
      continue;
    }
    const colonIdx = tok.indexOf(':');
    if (colonIdx > 0) {
      const key = tok.slice(0, colonIdx);
      const val = tok.slice(colonIdx + 1);
      if (val.length === 0) {
        continue;
      }
      if (key === 'network') {
        if (record.network.toLowerCase().indexOf(val) < 0) {
          return false;
        }
        continue;
      }
      if (key === 'outbound') {
        let matched = record.outbound.toLowerCase().indexOf(val) >= 0;
        if (!matched) {
          for (let j = 0; j < record.chain.length; j++) {
            if (record.chain[j].toLowerCase().indexOf(val) >= 0) {
              matched = true;
              break;
            }
          }
        }
        if (!matched) {
          return false;
        }
        continue;
      }
      if (key === 'protocol') {
        if (record.protocol.toLowerCase().indexOf(val) < 0) {
          return false;
        }
        continue;
      }
      if (key === 'rule') {
        if (record.rule.toLowerCase().indexOf(val) < 0) {
          return false;
        }
        continue;
      }
    }

    const hayParts = [
      record.domain,
      record.destination,
      record.outbound,
      record.rule,
      record.network,
      record.protocol
    ];
    for (let j = 0; j < record.chain.length; j++) {
      hayParts.push(record.chain[j]);
    }
    const hay = hayParts.join(' ').toLowerCase();
    if (hay.indexOf(tok) < 0) {
      return false;
    }
  }
  return true;
}

function compareBigIntDesc(a: bigint, b: bigint): number {
  if (a > b) {
    return -1;
  }
  if (a < b) {
    return 1;
  }
  return 0;
}

export function matchesConnectionFilter(record: ConnectionRecord, tab: ConnectionStateFilter, query: string): boolean {
  if (tab !== 'all' && (tab === 'active') !== isConnectionActive(record)) return false;
  return matchesConnectionSearch(record, query);
}

export function filterAndSortConnections(
  connections: ConnectionRecord[],
  tab: ConnectionStateFilter,
  query: string,
  sort: ConnectionSortMode
): ConnectionRecord[] {
  const out: ConnectionRecord[] = [];
  for (let i = 0; i < connections.length; i++) {
    const item = connections[i];
    if (matchesConnectionFilter(item, tab, query)) out.push(item);
  }

  out.sort((a: ConnectionRecord, b: ConnectionRecord): number => {
    if (sort === 'rate') {
      const rateA = parseUint64Safe(a.uploadRate) + parseUint64Safe(a.downloadRate);
      const rateB = parseUint64Safe(b.uploadRate) + parseUint64Safe(b.downloadRate);
      const diff = compareBigIntDesc(rateA, rateB);
      if (diff !== 0) {
        return diff;
      }
    } else if (sort === 'total') {
      const totalA = parseUint64Safe(a.uploadBytes) + parseUint64Safe(a.downloadBytes);
      const totalB = parseUint64Safe(b.uploadBytes) + parseUint64Safe(b.downloadBytes);
      const diff = compareBigIntDesc(totalA, totalB);
      if (diff !== 0) {
        return diff;
      }
    }
    if (b.createdAtMs !== a.createdAtMs) {
      return b.createdAtMs - a.createdAtMs;
    }
    if (a.id < b.id) {
      return -1;
    }
    if (a.id > b.id) {
      return 1;
    }
    return 0;
  });

  return out;
}

export function formatAppProxyBento(mode: AppProxyMode, bundlesCount: AppProxyCount): AppProxyBentoSummary {
  if (bundlesCount === 'selfOnly') {
    return { modeLabel: tr('proxy_list'), listLabel: tr('only_this_app') };
  }
  if (mode === 'all') {
    return { modeLabel: tr('all_apps'), listLabel: tr('unlimited') };
  }
  if (mode === 'except') {
    return { modeLabel: tr('bypass_list'), listLabel: bundlesCount > 0 ? tr('item_count', [String(bundlesCount)]) : tr('none_added') };
  }
  if (mode === 'only') {
    return { modeLabel: tr('proxy_list'), listLabel: bundlesCount > 0 ? tr('item_count', [String(bundlesCount)]) : tr('none_added') };
  }
  return { modeLabel: tr('use_profile'), listLabel: tr('profile_default') };
}
