import { Json, JsonObject, isObject, arrayAt } from './ProfileSchema';
import { GroupMember, MAX_GROUP_MEMBERS, MAX_GROUPS_LIMIT, NodeGroup } from '@proxypane/contract';

const NON_PROXY_TYPES = ['direct', 'block', 'dns'];

export interface OutboundClasses {
  blockTags: Set<string>;
  directTags: string[];
  globalCandidates: string[];
  allTags: Set<string>;
  reachesProxy: Set<string>;
  defaultReachesProxy: (tag: string) => boolean;
}

export function collectOutboundClasses(root: JsonObject): OutboundClasses {
  const blockTags = new Set<string>();
  const directTags: string[] = [];
  const allTags = new Set<string>();
  const reachesProxy = new Set<string>();
  const outboundByTag = new Map<string, JsonObject>();
  const orderedCandidateTags: string[] = [];
  const outbounds = arrayAt(root, 'outbounds', 'outbounds');
  const endpoints = arrayAt(root, 'endpoints', 'endpoints');

  const inspect = (items: Json[]): void => {
    items.forEach((item: Json) => {
      if (!isObject(item)) {
        return;
      }
      const tag = item['tag'];
      const type = item['type'];
      if (typeof tag !== 'string' || tag.length === 0) {
        return;
      }
      allTags.add(tag);
      if (!outboundByTag.has(tag)) {
        outboundByTag.set(tag, item);
      }
      if (type === 'block') {
        blockTags.add(tag);
      } else if (type === 'direct') {
        if (directTags.indexOf(tag) < 0) {
          directTags.push(tag);
        }
      } else if (typeof type === 'string' && type.length > 0 && NON_PROXY_TYPES.indexOf(type) < 0) {
        if (orderedCandidateTags.indexOf(tag) < 0) {
          orderedCandidateTags.push(tag);
        }
        if (type !== 'selector' && type !== 'urltest') {
          reachesProxy.add(tag);
        }
      }
    });
  };
  inspect(outbounds);
  inspect(endpoints);

  let blockChanged = true;
  while (blockChanged) {
    blockChanged = false;
    for (let i = 0; i < outbounds.length; i++) {
      const item = outbounds[i];
      if (!isObject(item)) {
        continue;
      }
      const tag = item['tag'];
      const type = item['type'];
      if (typeof tag !== 'string' || tag.length === 0 || blockTags.has(tag)) {
        continue;
      }
      if (type !== 'selector' && type !== 'urltest') {
        continue;
      }
      const members = item['outbounds'];
      if (!Array.isArray(members) || members.length === 0) {
        continue;
      }
      let allBlock = true;
      for (let j = 0; j < members.length; j++) {
        const m = members[j];
        if (typeof m !== 'string' || m.length === 0 || !blockTags.has(m)) {
          allBlock = false;
          break;
        }
      }
      if (allBlock) {
        blockTags.add(tag);
        blockChanged = true;
      }
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < outbounds.length; i++) {
      const item = outbounds[i];
      if (!isObject(item)) {
        continue;
      }
      const tag = item['tag'];
      const type = item['type'];
      if (typeof tag !== 'string' || tag.length === 0 || reachesProxy.has(tag)) {
        continue;
      }
      if (type !== 'selector' && type !== 'urltest') {
        continue;
      }
      const members = item['outbounds'];
      if (!Array.isArray(members)) {
        continue;
      }
      for (let j = 0; j < members.length; j++) {
        const m = members[j];
        if (typeof m === 'string' && reachesProxy.has(m)) {
          reachesProxy.add(tag);
          changed = true;
          break;
        }
      }
    }
  }

  const globalCandidates = orderedCandidateTags.filter((tag: string) => reachesProxy.has(tag));

  const defaultReachesProxy = (startTag: string): boolean => {
    const visited = new Set<string>();
    let current = startTag;
    while (current.length > 0 && !visited.has(current)) {
      visited.add(current);
      const item = outboundByTag.get(current);
      if (item === undefined) {
        return false;
      }
      if (item['type'] === 'selector') {
        const rawMembers = item['outbounds'];
        if (!Array.isArray(rawMembers)) {
          return false;
        }
        const members: string[] = [];
        for (let j = 0; j < rawMembers.length; j++) {
          const m = rawMembers[j];
          if (typeof m === 'string' && m.length > 0) {
            members.push(m);
          }
        }
        if (members.length === 0) {
          return false;
        }
        const def = item['default'];
        current = typeof def === 'string' && members.indexOf(def) >= 0 ? def : members[0];
        continue;
      }
      return reachesProxy.has(current);
    }
    return false;
  };

  return {
    blockTags: blockTags,
    directTags: directTags,
    globalCandidates: globalCandidates,
    allTags: allTags,
    reachesProxy: reachesProxy,
    defaultReachesProxy: defaultReachesProxy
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
    for (let j = 0; j < rawMembers.length && members.length < MAX_GROUP_MEMBERS; j++) {
      const mTag = rawMembers[j];
      if (typeof mTag !== 'string' || mTag.length === 0) {
        continue;
      }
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
