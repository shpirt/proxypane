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

function hasExplicitClashMode(rules: Json[]): boolean {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!isObject(rule)) {
      continue;
    }
    const mode = rule['clash_mode'];
    if (typeof mode === 'string' && mode.length > 0) {
      return true;
    }
    if (rule['type'] === 'logical' && Array.isArray(rule['rules']) && hasExplicitClashMode(rule['rules'] as Json[])) {
      return true;
    }
  }
  return false;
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

function isPureExplicitGlobalFallbackRule(rule: JsonObject): boolean {
  const mode = rule['clash_mode'];
  if (typeof mode !== 'string' || mode.toLowerCase() !== 'global') {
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

function findSelectorOutbound(root: JsonObject, tag: string, reachesProxy: Set<string>,
  defaultReachesProxy: (tag: string) => boolean): SelectorOutboundInfo | undefined {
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
    for (let j = 0; j < rawMembers.length; j++) {
      const m = rawMembers[j];
      if (typeof m === 'string' && m.length > 0 && reachesProxy.has(m)) {
        members.push(m);
      }
    }
    if (members.length === 0) {
      return undefined;
    }
    const rawDefault = typeof item['default'] === 'string' && rawMembers.indexOf(item['default']) >= 0
      ? item['default']
      : (typeof rawMembers[0] === 'string' ? rawMembers[0] : '');
    const defaultTag = rawDefault.length > 0 && members.indexOf(rawDefault) >= 0 && defaultReachesProxy(rawDefault)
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
  const dnsRules = dns !== undefined && Array.isArray(dns['rules']) ? (dns['rules'] as Json[]) : [];
  const explicitClash = hasExplicitClashMode(rules) || hasExplicitClashMode(dnsRules);

  if (!explicitClash) {
    const routeFinal = route['final'];
    let defaultGlobal = '';
    if (typeof routeFinal === 'string' && classes.globalCandidates.indexOf(routeFinal) >= 0 &&
      classes.defaultReachesProxy(routeFinal)) {
      defaultGlobal = routeFinal;
    } else if (classes.globalCandidates.length === 1 && classes.defaultReachesProxy(classes.globalCandidates[0])) {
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

  const directSupported = findExplicitModeName(rules, 'direct').length > 0;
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
    if (isObject(rule) && isPureExplicitGlobalFallbackRule(rule)) {
      pureGlobalRules.push({ index: i, outbound: rule['outbound'] as string });
    }
  }

  // Case 1: unconditional explicit Global rule points to a selector with reachesProxy members.
  for (let i = 0; i < pureGlobalRules.length; i++) {
    const candidate = pureGlobalRules[i];
    const existingSel = findSelectorOutbound(root, candidate.outbound, classes.reachesProxy, classes.defaultReachesProxy);
    if (existingSel !== undefined) {
      const globalReason = existingSel.defaultTag.length > 0 ? 'ok' : 'policy_global_ambiguous_select_required';
      return {
        explicitClash: true,
        classes: classes,
        globalSupported: true,
        globalReason: globalReason,
        globalCandidates: existingSel.members,
        defaultGlobalOutbound: existingSel.defaultTag,
        globalSelectorTag: candidate.outbound,
        globalSelectorInternal: false,
        existingSelectorIndex: existingSel.index,
        rewriteGlobalRuleIndex: -1,
        directSupported: directSupported,
        directReason: directReason
      };
    }
  }

  // Case 2: exactly ONE explicit Global rule total, pure unconditional pointing to static reachesProxy outbound B.
  if (totalGlobalRules === 1 && pureGlobalRules.length === 1 && classes.reachesProxy.has(pureGlobalRules[0].outbound)) {
    const fallbackTag = pureGlobalRules[0].outbound;
    const defaultGlobal = classes.defaultReachesProxy(fallbackTag) ? fallbackTag : '';
    const multi = classes.globalCandidates.length > 1;
    const globalSelectorTag = multi ? resolveGlobalSelectorTag(classes.allTags) : '';
    return {
      explicitClash: true,
      classes: classes,
      globalSupported: true,
      globalReason: defaultGlobal.length > 0 ? 'ok' : 'policy_global_ambiguous_select_required',
      globalCandidates: classes.globalCandidates,
      defaultGlobalOutbound: defaultGlobal,
      globalSelectorTag: globalSelectorTag,
      globalSelectorInternal: multi,
      existingSelectorIndex: -1,
      rewriteGlobalRuleIndex: multi ? pureGlobalRules[0].index : -1,
      directSupported: directSupported,
      directReason: directReason
    };
  }

  // Case 3: conditional/multiple/logical Global rules: never rewrite any route rule.
  for (let i = 0; i < pureGlobalRules.length; i++) {
    const fallbackTag = pureGlobalRules[i].outbound;
    if (classes.reachesProxy.has(fallbackTag)) {
      return {
        explicitClash: true,
        classes: classes,
        globalSupported: true,
        globalReason: 'ok',
        globalCandidates: [fallbackTag],
        defaultGlobalOutbound: fallbackTag,
        globalSelectorTag: '',
        globalSelectorInternal: false,
        existingSelectorIndex: -1,
        rewriteGlobalRuleIndex: -1,
        directSupported: directSupported,
        directReason: directReason
      };
    }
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
