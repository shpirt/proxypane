import { DerivationError, Json, JsonObject, isObject, objectAt, arrayAt } from './ProfileSchema';
import { OutboundClasses, collectOutboundClasses } from './OutboundGraph';

function resolveGlobalSelectorTag(allTags: Set<string>): string {
  let tag = '__pp_global__';
  let suffix = 1;
  while (allTags.has(tag)) {
    tag = `__pp_global___${suffix++}`;
  }
  return tag;
}

export function hasRule(rules: Json | undefined, matches: (rule: JsonObject) => boolean): boolean {
  if (!Array.isArray(rules)) {
    return false;
  }
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!isObject(rule)) {
      continue;
    }
    if (matches(rule) || (rule['type'] === 'logical' && hasRule(rule['rules'], matches))) {
      return true;
    }
  }
  return false;
}

function hasExplicitClashMode(rule: JsonObject): boolean {
  const mode = rule['clash_mode'];
  return typeof mode === 'string' && mode.length > 0;
}

export function findExplicitModeName(rules: Json[], target: string): string {
  const lower = target.toLowerCase();
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!isObject(rule)) {
      continue;
    }
    const mode = rule['clash_mode'];
    if (typeof mode === 'string' && mode.toLowerCase() === lower) {
      return mode;
    }
    if (rule['type'] === 'logical' && Array.isArray(rule['rules'])) {
      const nested = findExplicitModeName(rule['rules'] as Json[], target);
      if (nested.length > 0) {
        return nested;
      }
    }
  }
  return '';
}

function isModeFallbackRule(rule: JsonObject, target: string): boolean {
  const mode = rule['clash_mode'];
  if (typeof mode !== 'string' || mode.toLowerCase() !== target) {
    return false;
  }
  if (rule['invert'] !== undefined && rule['invert'] !== false) {
    return false;
  }
  const action = rule['action'];
  if (action !== undefined && action !== 'route') {
    return false;
  }
  const outbound = rule['outbound'];
  if (typeof outbound !== 'string' || outbound.length === 0) {
    return false;
  }
  const keys = Object.keys(rule);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === 'clash_mode' || k === 'action' || k === 'outbound' || k === 'invert') {
      continue;
    }
    if (k === 'type' && rule['type'] === 'default') {
      continue;
    }
    return false;
  }
  return true;
}

function countExplicitGlobalRules(rules: Json[]): number {
  let count = 0;
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!isObject(rule)) {
      continue;
    }
    const mode = rule['clash_mode'];
    if (typeof mode === 'string' && mode.toLowerCase() === 'global') {
      count++;
    }
    if (rule['type'] === 'logical' && Array.isArray(rule['rules'])) {
      count += countExplicitGlobalRules(rule['rules'] as Json[]);
    }
  }
  return count;
}

interface SelectorOutboundInfo {
  index: number;
  members: string[];
  defaultTag: string;
}

function findSelectorOutbound(
  root: JsonObject,
  tag: string,
  proxyOnly: Set<string>,
  namedTags: Set<string>
): SelectorOutboundInfo | undefined {
  const outbounds = root['outbounds'];
  if (!Array.isArray(outbounds) || tag.length === 0) {
    return undefined;
  }
  for (let i = 0; i < outbounds.length; i++) {
    const item = outbounds[i];
    if (!isObject(item) || item['tag'] !== tag || item['type'] !== 'selector') {
      continue;
    }
    const rawMembers = item['outbounds'];
    if (!Array.isArray(rawMembers)) {
      return undefined;
    }
    const members: string[] = [];
    const seen = new Set<string>();
    for (let j = 0; j < rawMembers.length; j++) {
      const m = rawMembers[j];
      if (typeof m === 'string' && m.length > 0 && proxyOnly.has(m) && !seen.has(m)) {
        if (namedTags.has(m)) {
          seen.add(m);
          members.push(m);
        }
      }
    }
    if (members.length === 0) {
      return undefined;
    }
    const rawDefault = typeof item['default'] === 'string' && rawMembers.indexOf(item['default']) >= 0
      ? item['default']
      : (typeof rawMembers[0] === 'string' ? rawMembers[0] : '');
    const defaultTag = rawDefault.length > 0 && members.indexOf(rawDefault) >= 0
      ? rawDefault
      : '';
    return { index: i, members: members, defaultTag: defaultTag };
  }
  return undefined;
}

function validateRouteRules(rules: Json[], pathPrefix: string): void {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    const itemPath = `${pathPrefix}[${i}]`;
    if (!isObject(rule)) {
      throw new DerivationError(`invalid:${itemPath}`);
    }
    if (rule['type'] === 'logical') {
      if (rule['mode'] !== undefined && typeof rule['mode'] !== 'string') {
        throw new DerivationError(`invalid:${itemPath}.mode`);
      }
      if (rule['rules'] !== undefined) {
        if (!Array.isArray(rule['rules'])) {
          throw new DerivationError(`invalid:${itemPath}.rules`);
        }
        validateRouteRules(rule['rules'] as Json[], `${itemPath}.rules`);
      }
    }
  }
}

export interface RoutingPlan {
  explicitClash: boolean;
  classes: OutboundClasses;
  globalSupported: boolean;
  globalReason: string;
  globalCandidates: string[];
  defaultGlobalOutbound: string;
  globalSelectorTag: string;
  globalSelectorInternal: boolean;
  existingSelectorIndex: number;
  rewriteGlobalRuleIndex: number;
  directSupported: boolean;
  directReason: string;
}

export function planSingBoxRouting(root: JsonObject): RoutingPlan {
  const classes = collectOutboundClasses(root);
  const route = objectAt(root, 'route', 'route') ?? {};
  const rules = arrayAt(route, 'rules', 'route.rules');
  validateRouteRules(rules, 'route.rules');
  const dns = isObject(root['dns']) ? (root['dns'] as JsonObject) : undefined;
  const explicitClash = hasRule(rules, hasExplicitClashMode) || hasRule(dns?.['rules'], hasExplicitClashMode);

  if (!explicitClash) {
    const routeFinal = route['final'];
    let defaultGlobal = '';
    if (typeof routeFinal === 'string' && classes.globalCandidates.indexOf(routeFinal) >= 0) {
      defaultGlobal = routeFinal;
    } else if (classes.globalCandidates.length === 1 &&
      !(typeof routeFinal === 'string' && classes.groupTags.has(routeFinal))) {
      // Do not silently replace an ambiguous final group with one of its members.
      defaultGlobal = classes.globalCandidates[0];
    }
    const globalSupported = classes.globalCandidates.length > 0;
    const globalSelectorInternal = globalSupported && classes.globalCandidates.length > 1;
    const globalSelectorTag = globalSelectorInternal ? resolveGlobalSelectorTag(classes.allTags) : '';
    const globalReason = !globalSupported ? 'policy_global_no_proxy' :
      defaultGlobal.length > 0 ? 'ok' : 'policy_global_ambiguous_select_required';
    return {
      explicitClash: false,
      classes: classes,
      globalSupported: globalSupported,
      globalReason: globalReason,
      globalCandidates: classes.globalCandidates,
      defaultGlobalOutbound: defaultGlobal,
      globalSelectorTag: globalSelectorTag,
      globalSelectorInternal: globalSelectorInternal,
      existingSelectorIndex: -1,
      rewriteGlobalRuleIndex: -1,
      directSupported: true,
      directReason: 'ok'
    };
  }

  const directRules = rules.filter((rule: Json) => isObject(rule) && isModeFallbackRule(rule, 'direct'));
  const directSupported = directRules.length === 1 &&
    classes.directTags.indexOf((directRules[0] as JsonObject)['outbound'] as string) >= 0;
  const directReason = directSupported ? 'ok' : 'policy_direct_unsupported';
  const totalGlobalRules = countExplicitGlobalRules(rules);
  if (totalGlobalRules === 0) {
    return {
      explicitClash: true,
      classes: classes,
      globalSupported: false,
      globalReason: 'policy_global_unsupported',
      globalCandidates: [],
      defaultGlobalOutbound: '',
      globalSelectorTag: '',
      globalSelectorInternal: false,
      existingSelectorIndex: -1,
      rewriteGlobalRuleIndex: -1,
      directSupported: directSupported,
      directReason: directReason
    };
  }

  const pureGlobalRules: Array<{ index: number; outbound: string }> = [];
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (isObject(rule) && isModeFallbackRule(rule, 'global')) {
      pureGlobalRules.push({ index: i, outbound: rule['outbound'] as string });
    }
  }

  // A cached selection wins over default in sing-box. Never reuse a mixed
  // selector for Global, or its cached direct member could bypass the choice.
  const fallback = pureGlobalRules.length === 1 ? pureGlobalRules[0] : undefined;
  if (fallback !== undefined) {
    const existing = findSelectorOutbound(root, fallback.outbound, classes.proxyOnly, classes.namedTags);
    const isolate = !classes.proxyOnly.has(fallback.outbound);
    if (existing !== undefined && (!isolate || totalGlobalRules === 1)) {
      return {
        explicitClash: true,
        classes: classes,
        globalSupported: true,
        globalReason: existing.defaultTag.length > 0 ? 'ok' : 'policy_global_ambiguous_select_required',
        globalCandidates: existing.members,
        defaultGlobalOutbound: existing.defaultTag,
        globalSelectorTag: isolate ? resolveGlobalSelectorTag(classes.allTags) : fallback.outbound,
        globalSelectorInternal: isolate,
        existingSelectorIndex: isolate ? -1 : existing.index,
        rewriteGlobalRuleIndex: isolate ? fallback.index : -1,
        directSupported: directSupported,
        directReason: directReason
      };
    }
  }

  // Leave compound Global policies intact. Multiple unconditional targets
  // are ambiguous; a later proxy must not mask an earlier direct fallback.
  if (fallback !== undefined && classes.proxyOnly.has(fallback.outbound) &&
    classes.namedTags.has(fallback.outbound)) {
    const multi = totalGlobalRules === 1 && classes.globalCandidates.length > 1;
    return {
      explicitClash: true,
      classes: classes,
      globalSupported: true,
      globalReason: 'ok',
      globalCandidates: multi ? classes.globalCandidates : [fallback.outbound],
      defaultGlobalOutbound: fallback.outbound,
      globalSelectorTag: multi ? resolveGlobalSelectorTag(classes.allTags) : '',
      globalSelectorInternal: multi,
      existingSelectorIndex: -1,
      rewriteGlobalRuleIndex: multi ? fallback.index : -1,
      directSupported: directSupported,
      directReason: directReason
    };
  }

  return {
    explicitClash: true,
    classes: classes,
    globalSupported: false,
    globalReason: 'policy_global_no_proxy',
    globalCandidates: [],
    defaultGlobalOutbound: '',
    globalSelectorTag: '',
    globalSelectorInternal: false,
    existingSelectorIndex: -1,
    rewriteGlobalRuleIndex: -1,
    directSupported: directSupported,
    directReason: directReason
  };
}
