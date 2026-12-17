import { compareLatencyAsc, GroupMember, NodeGroup, NodeSortMode, StructuredLatency } from '@proxypane/contract';

type LatencyMap = Record<string, StructuredLatency>;

export function nodeGridColumns(width: number, limit: number, gap: number, fontScale: number): number {
  // Before the first measurement, use the window's normal column count.
  if (width <= 0) return limit;
  const minWidth = (limit === 2 ? 128 : 184) * Math.max(1, fontScale);
  const capacity = Math.floor((width + gap) / (minWidth + gap));
  return Math.max(1, Math.min(limit, capacity));
}

interface RankedMember {
  member: GroupMember;
  latency: StructuredLatency;
}

export function resolveMemberLatency(member: GroupMember, nodeLatencyMap: LatencyMap): StructuredLatency {
  const mapped = nodeLatencyMap[member.id];
  if (typeof mapped?.status === 'string') {
    return mapped;
  }
  if (member.delayMs !== null && Number.isFinite(member.delayMs) && member.delayMs >= 0) {
    return { status: 'ok', delayMs: Math.floor(member.delayMs), errorCode: '' };
  }
  return { status: 'unprobed', delayMs: null, errorCode: '' };
}

// A title match includes every member that passes the latency filter.
function memberQuery(group: NodeGroup, query: string): string {
  return query.length === 0 || group.id.toLowerCase().includes(query) ? '' : query;
}

function matches(member: GroupMember, query: string, mode: NodeSortMode, latencies: LatencyMap): boolean {
  if (query.length > 0 && !member.id.toLowerCase().includes(query) && !member.type.toLowerCase().includes(query)) {
    return false;
  }
  if (mode !== 'hide_timeout') return true;
  // Fallback delays can only represent 'ok' or 'unprobed'.
  const status = latencies[member.id]?.status;
  return status !== 'timeout' && status !== 'error';
}

export function visibleNodeIndexes(groups: NodeGroup[], search: string, mode: NodeSortMode,
  latencies: LatencyMap): number[] {
  const query = search.trim().toLowerCase();
  const indexes: number[] = [];
  for (let i = 0; i < groups.length; i++) {
    const group = groups[i];
    const term = memberQuery(group, query);
    if ((term.length === 0 && mode !== 'hide_timeout') ||
      group.members.some((member: GroupMember): boolean => matches(member, term, mode, latencies))) {
      indexes.push(i);
    }
  }
  return indexes;
}

export function filteredNodeMembers(group: NodeGroup, search: string, mode: NodeSortMode,
  latencies: LatencyMap): GroupMember[] {
  const term = memberQuery(group, search.trim().toLowerCase());
  if (term.length === 0 && mode !== 'hide_timeout') return group.members;
  return group.members.filter((member: GroupMember): boolean => matches(member, term, mode, latencies));
}

export function sortedNodeMembers(group: NodeGroup, search: string, mode: NodeSortMode,
  latencies: LatencyMap): GroupMember[] {
  const filtered = filteredNodeMembers(group, search, mode, latencies);
  if (mode !== 'latency_asc' || filtered.length < 2) return filtered;
  // Resolve once per visible member, without mutating the source or caching across probe updates.
  const ranked = filtered.map((member: GroupMember): RankedMember => {
    return { member: member, latency: resolveMemberLatency(member, latencies) };
  });
  ranked.sort((a: RankedMember, b: RankedMember): number => compareLatencyAsc(a.latency, b.latency));
  return ranked.map((row: RankedMember): GroupMember => row.member);
}
