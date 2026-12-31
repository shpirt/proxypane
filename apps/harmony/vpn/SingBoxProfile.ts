import { MAX_CONFIG_BYTES, DerivationError, JsonObject, parseProfile } from './singbox/ProfileSchema';
import { checkPaths, checkFilePaths, checkDial } from './singbox/ProfileValidation';
import { deriveInbound, singBoxTunnelPlan } from './singbox/InboundDerivation';
import { deriveDns } from './singbox/DnsDerivation';
import { countProxyNodes, analyzeSingBoxGroups } from './singbox/OutboundGraph';
import { planSingBoxRouting } from './singbox/RoutingPlan';
import { deriveRoute } from './singbox/RouteDerivation';
import {
  AppPolicy, checkAppPolicyWithSelf, checkTunnelPlan, DEFAULT_SESSION_POLICY, DnsStrategy, isLogMode, LogMode,
  ProfileRoutingCapabilities, resolveTrustedBundles, RoutingMode, SessionPolicy, TunnelPlan, utf8Length, validDnsStrategy,
  validSessionPolicy
} from '@proxypane/contract';

export { analyzeSingBoxGroups, DerivationError, MAX_CONFIG_BYTES, singBoxTunnelPlan };

/** sing-box profile derivation (docs/architecture.md, CoreAdapter start and TunnelPlan).
 * A profile is a sing-box JSON configuration. Derivation runs without network access and yields
 * the TunnelPlan the platform creates plus the configuration the core receives. Everything the
 * platform owns (the TUN interface, its routes and DNS, socket binding and protection) is set
 * here; profile fields that would contradict it are refused, never dropped silently. Fields this
 * adapter overrides are reported as notes. The core still validates the result when it starts.
 */
export const SING_BOX_FAMILY = 'sing-box';
export const SING_BOX_DIALECT = 'sing-box-json';

// This envelope is private to the native adapter. Keep launch intent separate
// from sing-box defaults, which also control which modes can be selected later.
interface StartPolicy {
  mode: RoutingMode;
  selector?: string;
  outbound?: string;
}

interface BoxConfig {
  options: JsonObject;
  policy: StartPolicy;
}

export interface SingBoxDerivation {
  plan: TunnelPlan;
  config: string;
  profileDnsStrategy?: DnsStrategy;
  /** Compatibility notes and platform overrides, e.g. 'overridden:inbounds[0].auto_route'. */
  notes: string[];
  globalSelectorTag: string;
  sharedGlobalSelector: boolean;
  nodeCount: number;
  logMode?: LogMode;
}

/** Offline capability analysis for routing modes and DNS policy on one sing-box profile. */
export function analyzeSingBoxRouting(body: string): ProfileRoutingCapabilities {
  try {
    const profileApps = deriveSingBox(body).plan.apps;
    const root = JSON.parse(body) as JsonObject;
    const plan = planSingBoxRouting(root);
    return {
      profileApps: profileApps,
      ruleSupported: true,
      globalSupported: plan.globalSupported,
      globalReason: plan.globalReason,
      globalCandidates: plan.globalCandidates,
      defaultGlobalOutbound: plan.defaultGlobalOutbound,
      globalSelectorTag: plan.globalSelectorTag,
      globalSelection: plan.globalSelectorInternal ? 'dedicated' : (plan.globalSelectorTag ? 'shared' : 'none'),
      directSupported: plan.directSupported,
      directReason: plan.directReason,
      dnsStrategySupported: true,
      dnsReason: 'ok'
    };
  } catch (error) {
    const code = error instanceof DerivationError ? error.code : 'invalid';
    return {
      ruleSupported: false,
      globalSupported: false,
      globalReason: code,
      globalCandidates: [],
      defaultGlobalOutbound: '',
      globalSelectorTag: '',
      globalSelection: 'none',
      directSupported: false,
      directReason: code,
      dnsStrategySupported: false,
      dnsReason: code
    };
  }
}

// Mirror log.ParseLevel aliases only for reporting. The core still validates the input.
function logMode(log?: JsonObject): LogMode | undefined {
  if (log?.['disabled'] === true) return 'disabled';
  const level = log?.['level'] ?? '';
  if (level === '') return 'info';
  if (level === 'warning') return 'warn';
  return isLogMode(level) && level !== 'disabled' ? level : undefined;
}

/** Throws DerivationError for anything the platform cannot honour or the input cannot be read as. */
export function deriveSingBox(body: string, policy?: SessionPolicy, selfBundle?: string): SingBoxDerivation {
  const effectivePolicy = policy ?? DEFAULT_SESSION_POLICY;
  if (!validSessionPolicy(effectivePolicy)) {
    throw new DerivationError('invalid:policy');
  }
  const notes: string[] = [];
  const root = parseProfile(body, notes);
  const inbound = deriveInbound(root, notes);
  checkPaths(root, '$');
  checkFilePaths(root);
  checkDial(root, '');
  const profileDnsStrategy = (root['dns'] as JsonObject | undefined)?.['strategy'];
  deriveDns(root, notes, effectivePolicy);
  const nodeCount = countProxyNodes(root);
  const routingPlan = planSingBoxRouting(root);
  const globalSelectorTag = deriveRoute(root, inbound.tag, notes, effectivePolicy, routingPlan);
  const startup: StartPolicy = { mode: effectivePolicy.routingMode };
  if (startup.mode === 'global' && globalSelectorTag && effectivePolicy.globalOutbound) {
    startup.selector = globalSelectorTag;
    startup.outbound = effectivePolicy.globalOutbound;
  }
  const request: BoxConfig = { options: root, policy: startup };
  const config = JSON.stringify(request);
  if (utf8Length(config) > MAX_CONFIG_BYTES) {
    throw new DerivationError('too_large:config');
  }
  const appMode = effectivePolicy.appProxyMode ?? 'profile';
  let effectiveApps: AppPolicy = inbound.apps;
  if (appMode === 'all') {
    if (inbound.apps.mode !== 'all') {
      notes.push('overridden:apps.policy_all');
    }
    effectiveApps = { mode: 'all', bundles: [] };
  } else if (appMode === 'except' || appMode === 'only') {
    const policyBundles = effectivePolicy.appProxyBundles ?? [];
    effectiveApps = policyBundles.length > 0 ?
      { mode: appMode, bundles: policyBundles.slice().sort() } :
      { mode: 'all', bundles: [] };
  }
  if (selfBundle !== undefined) {
    const selfIssue = checkAppPolicyWithSelf(effectiveApps, selfBundle);
    if (selfIssue !== '') {
      throw new DerivationError(selfIssue);
    }
    // Reload compares the effective platform scope. Offline previews keep the original list.
    if (effectiveApps.mode === 'only') {
      effectiveApps = { mode: 'only', bundles: resolveTrustedBundles(effectiveApps.bundles, selfBundle).sort() };
    }
  }
  const plan = singBoxTunnelPlan(effectiveApps);
  checkTunnelPlan(plan);
  return { plan: plan, config: config, notes: notes, globalSelectorTag: globalSelectorTag, nodeCount: nodeCount,
    sharedGlobalSelector: globalSelectorTag.length > 0 && !routingPlan.globalSelectorInternal,
    profileDnsStrategy: validDnsStrategy(profileDnsStrategy) ? profileDnsStrategy as DnsStrategy : undefined,
    logMode: logMode(root['log'] as JsonObject) };
}
