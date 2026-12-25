import { DerivationError, Json, JsonObject, isObject, arrayAt } from './ProfileSchema';
import { GroupMember, MAX_GROUP_MEMBERS, MAX_GROUPS_LIMIT, NodeGroup } from '@proxypane/contract';

const NON_PROXY_TYPES = ['direct', 'block', 'dns'];

export interface OutboundClasses {
  blockTags: Set<string>;
  directTags: string[];
  globalCandidates: string[];
  allTags: Set<string>;
  namedTags: Set<string>;
  proxyOnly: Set<string>;
  groupTags: Set<string>;
}

// A group can be selected as a whole only when every member has the same proven
// classification. Missing members and cycles never drain their pending count.
function includePureGroups(groups: Map<string, Json[]>, classified: Set<string>): void {
  const parents = new Map<string, string[]>();
  const pending = new Map<string, number>();
  groups.forEach((members: Json[], tag: string) => {
    pending.set(tag, members.length);
    members.forEach((member: Json) => {
      if (typeof member !== 'string') return;
      const refs = parents.get(member) ?? [];
      refs.push(tag);
      parents.set(member, refs);
    });
  });
  const queue = Array.from(classified);
  for (let i = 0; i < queue.length; i++) {
    const refs = parents.get(queue[i]);
    if (!refs) continue;
    for (const parent of refs) {
      const remaining = (pending.get(parent) ?? 0) - 1;
      pending.set(parent, remaining);
      if (remaining === 0) {
        classified.add(parent);
        queue.push(parent);
      }
    }
  }
}

export function collectOutboundClasses(root: JsonObject): OutboundClasses {
  const blockTags = new Set<string>();
  const directTags: string[] = [];
  const allTags = new Set<string>();
  const namedTags = new Set<string>();
  const proxyOnly = new Set<string>();
  const groups = new Map<string, Json[]>();
  for (const section of ['outbounds', 'endpoints']) {
    arrayAt(root, section, section).forEach((item: Json, index: number) => {
      if (!isObject(item)) return;
      // option.checkOutbounds shares a namespace across sections and uses the
      // section-local index for anonymous entries. Classify by effective tag,
      // but keep anonymous entries out of the Global picker UI.
      const rawTag = item['tag'];
      const tag = typeof rawTag === 'string' && rawTag.length > 0 ? rawTag : String(index);
      const type = item['type'];
      if (allTags.has(tag)) {
        throw new DerivationError(`invalid:${section}[${index}].tag`);
      }
      allTags.add(tag);
      if (tag === rawTag) {
        namedTags.add(tag);
      }
      if (type === 'block') {
        blockTags.add(tag);
      } else if (type === 'direct') {
        directTags.push(tag);
      } else if (type === 'selector' || type === 'urltest') {
        const members = item['outbounds'];
        groups.set(tag, Array.isArray(members) ? members : []);
      } else if (typeof type === 'string' && type.length > 0 && NON_PROXY_TYPES.indexOf(type) < 0) {
        proxyOnly.add(tag);
      }
    });
  }
  includePureGroups(groups, blockTags);
  includePureGroups(groups, proxyOnly);
  return {
    blockTags: blockTags,
    directTags: directTags,
    globalCandidates: Array.from(namedTags).filter((tag: string) => proxyOnly.has(tag)),
    allTags: allTags,
    namedTags: namedTags,
    proxyOnly: proxyOnly,
    groupTags: new Set<string>(groups.keys())
  };
}

export function countProxyNodes(root: JsonObject): number {
  const outbounds = root['outbounds'];
  if (!Array.isArray(outbounds)) {
    return 0;
  }
  let count = 0;
  for (let i = 0; i < outbounds.length; i++) {
    const item = outbounds[i];
    if (!isObject(item)) {
      continue;
    }
    const type = item['type'];
    if (typeof type === 'string' && NON_PROXY_TYPES.indexOf(type) < 0 &&
      type !== 'selector' && type !== 'urltest') {
      count++;
    }
  }
  return count;
}

/** Offline extraction of selector and urltest groups from a sing-box JSON profile for preview/pre-selection. */
export function analyzeSingBoxGroups(body: string): NodeGroup[] {
  let parsed: Json;
  try {
    parsed = JSON.parse(body) as Json;
  } catch (_error) {
    return [];
  }
  if (!isObject(parsed) || !Array.isArray(parsed['outbounds'])) {
    return [];
  }
  const outbounds = parsed['outbounds'] as Json[];
  const typeByTag = new Map<string, string>();
  for (let i = 0; i < outbounds.length; i++) {
    const item = outbounds[i];
    if (!isObject(item)) {
      continue;
    }
    const tag = item['tag'];
    const type = item['type'];
    if (typeof tag === 'string' && tag.length > 0 && typeof type === 'string') {
      typeByTag.set(tag, type);
    }
  }
  const groups: NodeGroup[] = [];
  for (let i = 0; i < outbounds.length && groups.length < MAX_GROUPS_LIMIT; i++) {
    const item = outbounds[i];
    if (!isObject(item)) {
      continue;
    }
    const type = item['type'];
    const tag = item['tag'];
    if ((type !== 'selector' && type !== 'urltest') || typeof tag !== 'string' || tag.length === 0) {
      continue;
    }
    const rawMembers = item['outbounds'];
    if (!Array.isArray(rawMembers)) {
      continue;
    }
    const members: GroupMember[] = [];
    const seen = new Set<string>();
    for (let j = 0; j < rawMembers.length && members.length < MAX_GROUP_MEMBERS; j++) {
      const mTag = rawMembers[j];
      if (typeof mTag !== 'string' || mTag.length === 0 || seen.has(mTag)) {
        continue;
      }
      seen.add(mTag);
      members.push({ id: mTag, type: typeByTag.get(mTag) ?? '', delayMs: null });
    }
    const defaultTag = typeof item['default'] === 'string' ? item['default'] : '';
    const hasDefault = defaultTag.length > 0 && members.some((m: GroupMember) => m.id === defaultTag);
    const selected = hasDefault ? defaultTag : (members.length > 0 ? members[0].id : '');
    groups.push({
      id: tag,
      type: type,
      selectable: type === 'selector',
      selected: selected,
      members: members
    });
  }
  return groups;
}
