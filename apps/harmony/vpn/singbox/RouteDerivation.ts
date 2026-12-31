import {
  DerivationError, Json, JsonObject, isObject, objectAt, arrayAt, copyObject, ROUTE_ACTION_FIELDS,
  PROCESS_RULE_FIELDS, RULE_SET_PROCESS_FIELDS, optionName
} from './ProfileSchema';
import { VPN_DNS } from './InboundDerivation';
import { findExplicitModeName, hasRule, RoutingPlan } from './RoutingPlan';
import { SessionPolicy } from '@proxypane/contract';

// Route options owned by the platform.
const ROUTE_REFUSED = ['default_interface', 'default_mark', 'override_android_vpn', 'dhcp_lease_files'];

const IGNORED_FIND_PROCESS = 'ignored:route.find_process';
const PROCESS_LOOKUP_UNAVAILABLE = 'note:process_lookup_unavailable';

export function isProcessLookupNote(note: string): boolean {
  return note === IGNORED_FIND_PROCESS || note === PROCESS_LOOKUP_UNAVAILABLE;
}

function hasProcessRules(rules: Json | undefined, fields: string[] = PROCESS_RULE_FIELDS): boolean {
  return hasRule(rules, (rule: JsonObject) => {
    const type = rule['type'] ?? '';
    if (type !== '' && type !== 'default') {
      return false;
    }
    return fields.some((key: string) => {
      const value = rule[key];
      // A sing-box Listable scalar is one element, including user_id 0.
      return Array.isArray(value) ? value.length > 0 : typeof value === 'string' || typeof value === 'number';
    });
  });
}

function inlineSetUsesProcesses(set: Json): boolean {
  if (!isObject(set)) {
    return false;
  }
  const type = set['type'] ?? '';
  return (type === '' || type === 'inline') && hasProcessRules(set['rules'], RULE_SET_PROCESS_FIELDS);
}

function deriveProcessLookup(route: JsonObject, dns: Json | undefined, notes: string[]): void {
  const findProcess = route['find_process'];
  if (findProcess !== undefined && typeof findProcess !== 'boolean') {
    throw new DerivationError('invalid:route.find_process');
  }
  if (findProcess === true) {
    delete route['find_process'];
    notes.push(IGNORED_FIND_PROCESS);
  }
  // Keep predicates intact, especially under logical rules and inversion.
  const sets = route['rule_set'];
  if (hasProcessRules(route['rules']) || (isObject(dns) && hasProcessRules(dns['rules'])) ||
    (Array.isArray(sets) && sets.some(inlineSetUsesProcesses))) {
    notes.push(PROCESS_LOOKUP_UNAVAILABLE);
  }
}

export const NETWORK_SELECTION_UNAVAILABLE = 'note:network_selection_unavailable';

const NETWORK_OPTIONS = ['network_strategy', 'network_type', 'fallback_network_type'];
const NETWORK_DEFAULTS = NETWORK_OPTIONS.map((name: string) => 'default_' + name);

function selectsNetwork(value: Json | undefined, fields: string[] = NETWORK_OPTIONS): boolean {
  if (!isObject(value)) return false;
  return Object.keys(value).some((key: string) => {
    if (!fields.includes(optionName(key))) return false;
    const option = value[key];
    return Array.isArray(option) ? option.length > 0 : typeof option === 'string' && option.length > 0;
  });
}

// Only dialers select an uplink. network_type in route, DNS and rule-set
// predicates matches the current network and remains fully supported.
function usesNetworkSelection(root: JsonObject, route: JsonObject): boolean {
  const dns = root['dns'];
  const dialers = [root['outbounds'], root['endpoints'], root['http_clients'], isObject(dns) ? dns['servers'] : undefined];
  const sets = route['rule_set'];
  return selectsNetwork(route, NETWORK_DEFAULTS) ||
    dialers.some((items: Json | undefined) => Array.isArray(items) && items.some((item: Json) => selectsNetwork(item))) ||
    (Array.isArray(sets) && sets.some((set: Json) => isObject(set) &&
      Object.keys(set).some((key: string) => optionName(key) === 'http_client' && selectsNetwork(set[key])))) ||
    hasRule(route['rules'], (rule: JsonObject) => typeof rule['network_strategy'] === 'string');
}

function isPreservedRule(rule: Json, blockTags: Set<string>): boolean {
  if (!isObject(rule)) {
    return false;
  }
  const action = rule['action'];
  if (action === 'hijack-dns' || action === 'reject' || action === 'sniff' || action === 'resolve') {
    return true;
  }
  const outbound = rule['outbound'];
  if (typeof outbound === 'string' && blockTags.has(outbound)) {
    return true;
  }
  // Negating the whole predicate also matches ordinary, non-DNS traffic.
  if (rule['invert'] === true) {
    return false;
  }
  const protocol = rule['protocol'];
  if (protocol === 'dns' || (Array.isArray(protocol) && protocol.length === 1 && protocol[0] === 'dns')) {
    return true;
  }
  const port = rule['port'];
  // sing-box ORs destination ports with port ranges. A range can admit non-DNS traffic.
  const ranges = rule['port_range'];
  const noRanges = ranges === undefined || (Array.isArray(ranges) && ranges.length === 0);
  return noRanges && (port === 53 || (Array.isArray(port) && port.length === 1 && port[0] === 53));
}

function resolveDirectOutbound(root: JsonObject, directTags: string[], allTags: Set<string>,
  notes: string[], emitNote: boolean): string {
  if (directTags.indexOf('direct') >= 0) {
    return 'direct';
  }
  if (directTags.length > 0) {
    return directTags[0];
  }
  let tag = '__pp_direct';
  let suffix = 1;
  while (allTags.has(tag)) {
    tag = `__pp_direct_${suffix++}`;
  }
  const outbounds = arrayAt(root, 'outbounds', 'outbounds').slice();
  outbounds.push({ type: 'direct', tag: tag });
  root['outbounds'] = outbounds;
  if (emitNote) {
    notes.push('note:policy.direct_synthesized');
  }
  return tag;
}

function setSelectorDefaultOutbound(root: JsonObject, index: number, target: string): void {
  const outbounds = arrayAt(root, 'outbounds', 'outbounds').slice();
  const item = outbounds[index];
  if (!isObject(item)) {
    return;
  }
  const copy = copyObject(item);
  copy['default'] = target;
  outbounds[index] = copy as Json;
  root['outbounds'] = outbounds;
}

function rewriteExplicitGlobalRuleAt(rules: Json[], index: number, newOutbound: string): Json[] {
  return rules.map((rule: Json, i: number): Json => {
    if (i !== index || !isObject(rule)) {
      return rule;
    }
    const copy = copyObject(rule);
    copy['outbound'] = newOutbound;
    return copy as Json;
  });
}

function scopeRuleToClashMode(rule: JsonObject, mode: string): JsonObject {
  if (rule['invert'] === true) {
    const inner = copyObject(rule);
    const outer: JsonObject = {
      type: 'logical',
      mode: 'and',
      rules: [{ clash_mode: mode } as Json, inner as Json]
    };
    // v1.14.13 evaluates only the outer action of a logical rule.
    for (const key of Object.keys(inner)) {
      if (ROUTE_ACTION_FIELDS.includes(key)) {
        outer[key] = inner[key];
        delete inner[key];
      }
    }
    return outer;
  }
  if (rule['type'] === 'logical') {
    const copy = copyObject(rule);
    const existingRules = rule['rules'] !== undefined ? rule['rules'] as Json[] : [];
    if (rule['mode'] === 'and') {
      copy['rules'] = [{ clash_mode: mode } as Json].concat(existingRules);
    } else {
      const wrapped: JsonObject = {
        type: 'logical',
        mode: rule['mode'] !== undefined ? rule['mode'] : 'or',
        rules: existingRules
      };
      copy['mode'] = 'and';
      copy['rules'] = [{ clash_mode: mode } as Json, wrapped as Json];
    }
    return copy;
  }
  const copy = copyObject(rule);
  copy['clash_mode'] = mode;
  return copy;
}

function setExperimentalDefaultMode(root: JsonObject, mode: string): void {
  const existingExp = isObject(root['experimental']) ? copyObject(root['experimental'] as JsonObject) : {};
  const existingClash = isObject(existingExp['clash_api']) ? copyObject(existingExp['clash_api'] as JsonObject) : {};
  existingClash['default_mode'] = mode;
  existingExp['clash_api'] = existingClash;
  root['experimental'] = existingExp;
}

export function deriveRoute(root: JsonObject, tunTag: string, notes: string[], policy: SessionPolicy,
  plan: RoutingPlan): string {
  const classes = plan.classes;
  const globalSelectorTag = plan.globalSelectorTag;
  const requestedTarget = policy.routingMode === 'global' ? policy.globalOutbound : '';
  const route = objectAt(root, 'route', 'route') ?? {};
  ROUTE_REFUSED.forEach((key: string) => {
    if (route[key] !== undefined) {
      throw new DerivationError(`unsupported:route.${key}`);
    }
  });
  if (route['auto_detect_interface'] === false) {
    // The platform's per-socket protection is reached through interface control.
    throw new DerivationError('unsupported:route.auto_detect_interface');
  }
  route['auto_detect_interface'] = true;
  deriveProcessLookup(route, root['dns'], notes);
  if (usesNetworkSelection(root, route)) notes.push(NETWORK_SELECTION_UNAVAILABLE);
  let rules = arrayAt(route, 'rules', 'route.rules');
  const userRulesEmpty = rules.length === 0;
  if (!plan.explicitClash) {
    if (requestedTarget && !plan.globalCandidates.includes(requestedTarget)) {
      throw new DerivationError('unsupported:policy.global_outbound');
    }
    if (policy.routingMode === 'global' && !requestedTarget && !plan.defaultGlobalOutbound) {
      throw new DerivationError(plan.globalSupported ? 'unsupported:policy.global_ambiguous' : 'unsupported:policy.global_no_proxy');
    }
    const hotGlobalTarget = requestedTarget || plan.defaultGlobalOutbound || plan.globalCandidates[0] || '';

    const directTarget = resolveDirectOutbound(root, classes.directTags, classes.allTags, notes,
      policy.routingMode === 'direct');
    let hasRuleMode = false;
    const mapped: Json[] = [];
    rules.forEach((rule: Json) => {
      if (isPreservedRule(rule, classes.blockTags)) {
        mapped.push(rule);
      } else if (isObject(rule)) {
        hasRuleMode = true;
        mapped.push(scopeRuleToClashMode(rule, 'rule'));
      }
    });
    if (!hasRuleMode) {
      const outbounds = arrayAt(root, 'outbounds', 'outbounds');
      const firstOutbound = outbounds.length > 0 && isObject(outbounds[0]) ? outbounds[0] : undefined;
      const firstTag = firstOutbound !== undefined && typeof firstOutbound['tag'] === 'string' &&
        firstOutbound['tag'].length > 0 ? firstOutbound['tag'] : '0';
      const ruleFallback = typeof route['final'] === 'string' && route['final'].length > 0
        ? route['final']
        : firstTag;
      mapped.push({ clash_mode: 'rule', action: 'route', outbound: ruleFallback });
    }
    mapped.push({ clash_mode: 'direct', action: 'route', outbound: directTarget });
    if (hotGlobalTarget.length > 0) {
      if (plan.globalSelectorInternal) {
        const outbounds = arrayAt(root, 'outbounds', 'outbounds').slice();
        outbounds.push({
          type: 'selector',
          tag: globalSelectorTag,
          outbounds: plan.globalCandidates.slice(),
          default: hotGlobalTarget
        });
        root['outbounds'] = outbounds;
        mapped.push({ clash_mode: 'global', action: 'route', outbound: globalSelectorTag });
      } else {
        mapped.push({ clash_mode: 'global', action: 'route', outbound: hotGlobalTarget });
      }
    }
    rules = mapped;
    if (policy.routingMode === 'global') {
      notes.push('policy:routing_mode=global');
    } else if (policy.routingMode === 'direct') {
      notes.push('policy:routing_mode=direct');
    }
    setExperimentalDefaultMode(root, policy.routingMode);
  } else {
    if (policy.routingMode === 'direct' && !plan.directSupported) {
      throw new DerivationError('unsupported:policy.direct_mode');
    }
    if (policy.routingMode === 'global' && !plan.globalSupported) {
      throw new DerivationError(plan.globalReason === 'policy_global_unsupported'
        ? 'unsupported:policy.global_mode'
        : 'unsupported:policy.global_no_proxy');
    }

    if (policy.routingMode === 'global' && !requestedTarget && !plan.defaultGlobalOutbound) {
      throw new DerivationError('unsupported:policy.global_ambiguous');
    }
    if (requestedTarget && !plan.globalCandidates.includes(requestedTarget)) {
      throw new DerivationError('unsupported:policy.global_outbound');
    }
    if (plan.existingSelectorIndex >= 0 && requestedTarget) {
      setSelectorDefaultOutbound(root, plan.existingSelectorIndex, requestedTarget);
    } else if (plan.rewriteGlobalRuleIndex >= 0) {
      const defaultTarget = requestedTarget || plan.defaultGlobalOutbound || plan.globalCandidates[0];
      const outbounds = arrayAt(root, 'outbounds', 'outbounds').slice();
      outbounds.push({
        type: 'selector',
        tag: globalSelectorTag,
        outbounds: plan.globalCandidates.slice(),
        default: defaultTarget
      });
      root['outbounds'] = outbounds;
      rules = rewriteExplicitGlobalRuleAt(rules, plan.rewriteGlobalRuleIndex, globalSelectorTag);
    }

    const explicitRuleMode = findExplicitModeName(rules, 'rule');
    if (explicitRuleMode.length > 0) {
      const matchedMode = findExplicitModeName(rules, policy.routingMode);
      setExperimentalDefaultMode(root, matchedMode.length > 0 ? matchedMode : policy.routingMode);
    } else {
      // Preserve 'Rule' in sing-box clashMode.ModeList() even when user rules only list Global/Direct.
      const exp = isObject(root['experimental']) ? (root['experimental'] as JsonObject) : undefined;
      const clashApi = exp !== undefined && isObject(exp['clash_api']) ?
        (exp['clash_api'] as JsonObject) : undefined;
      const existingDefault = clashApi !== undefined && typeof clashApi['default_mode'] === 'string' ?
        clashApi['default_mode'] : '';
      const preservedRuleDefault = existingDefault.toLowerCase() === 'rule' ? existingDefault : 'Rule';
      setExperimentalDefaultMode(root, preservedRuleDefault);
    }
  }
  // The VPN DNS address is answered by the core; this rule precedes every profile rule.
  const hijack: JsonObject = { inbound: [tunTag], ip_cidr: [`${VPN_DNS}/32`], port: [53], action: 'hijack-dns' };
  route['rules'] = [hijack as Json].concat(rules);
  root['route'] = route;
  if (policy.routingMode === 'rule' && userRulesEmpty && route['final'] === undefined) {
    notes.push('default:route.final');
  }
  return globalSelectorTag;
}
