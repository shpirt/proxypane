import {
  CoreCapabilityEntry, CoreDescriptor, SessionPolicy, unavailableCoreDescriptor
} from '@proxypane/contract';
import {
  analyzeSingBoxGroups as analyzeProfileGroups, analyzeSingBoxRouting as analyzeProfileRouting,
  DerivationError, deriveSingBox as deriveProfile, SING_BOX_DIALECT, SING_BOX_FAMILY
} from './SingBoxProfile';
import { isProcessLookupNote, NETWORK_SELECTION_UNAVAILABLE } from './singbox/RouteDerivation';

// Bind once for this build. Keep the selected deriveProfile entry internal to the HAR.
// The Extension handles derivation errors directly to preserve its stage diagnostics.
export { analyzeProfileGroups, analyzeProfileRouting, DerivationError, deriveProfile };

/** Offline UI summary. Never expose the generated configuration through policy preflight. */
export interface ProfileCheck {
  ok: boolean;
  /** Diagnostic code when refused ('' when accepted); never profile content. */
  code: string;
  /** Compatibility notes and platform overrides as codes, never profile values. */
  notes: string[];
  nodeCount?: number;
  appScope?: 'all' | 'only' | 'except';
  appCount?: number;
}

/** The registered coreId (config/cores.json); names the core's per-profile working directory. */
export const CORE_ID = 'sing-box';
export const CORE_FAMILY = SING_BOX_FAMILY;
export const CORE_DIALECT = SING_BOX_DIALECT;
export const CORE_VERSION = 'v1.14.12';
export const CORE_REVISION = '68c269c0f816ab3740a29f8531ba544e56694506';
export const CORE_ABI = 'pp-box-8';

interface RawBridgeCoreInfo {
  version: number;
  coreId: string;
  familyId: string;
  abi: string;
  linked: boolean;
  bound: boolean;
  loadState: string;
}

export function buildCoreDescriptor(bridgeJson: string): CoreDescriptor {
  let parsed: RawBridgeCoreInfo;
  try {
    parsed = JSON.parse(bridgeJson) as RawBridgeCoreInfo;
  } catch (_error) {
    return unavailableCoreDescriptor('bridge_invalid_json');
  }
  if (parsed === null || typeof parsed !== 'object' || parsed.version !== 1 ||
    parsed.coreId !== CORE_ID || parsed.familyId !== CORE_FAMILY ||
    parsed.abi !== CORE_ABI || typeof parsed.linked !== 'boolean') {
    return unavailableCoreDescriptor('core_metadata_mismatch');
  }
  if (parsed.bound !== true || (parsed.loadState !== 'idle' && parsed.loadState !== 'loading' &&
    parsed.loadState !== 'ready' && parsed.loadState !== 'failed')) {
    return unavailableCoreDescriptor('core_binding_mismatch');
  }
  if (!parsed.linked || parsed.loadState === 'failed') {
    return unavailableCoreDescriptor('core_not_linked');
  }
  const capabilities: CoreCapabilityEntry[] = [
    { key: 'tunFd', support: 'supported', reason: 'platform_open_tun' },
    { key: 'egressBypass', support: 'supported', reason: 'per_socket_protect' },
    { key: 'tcp', support: 'supported', reason: 'verified_device_tcp' },
    { key: 'udp', support: 'supported', reason: 'verified_device_udp' },
    { key: 'ipv6', support: 'supported', reason: 'verified_device_ipv6_proxy_and_protect' },
    { key: 'dnsPolicy', support: 'supported', reason: 'policy_dns_strategy_derivation' },
    { key: 'routingModes', support: 'supported', reason: 'policy_rule_global_direct_derivation' },
    { key: 'groups', support: 'supported', reason: 'core_abi_pp_box_2_list_groups' },
    { key: 'nodeSelection', support: 'supported', reason: 'core_abi_pp_box_2_select_node' },
    { key: 'probe', support: 'supported', reason: 'core_abi_pp_box_2_urltest_probe' },
    { key: 'traffic', support: 'supported', reason: 'vpn_tun_1hz_counter' },
    { key: 'networkChange', support: 'supported', reason: 'core_abi_pp_box_8_update_network' },
    { key: 'connections', support: 'supported', reason: 'core_abi_pp_box_6_connections' }
  ];
  return {
    familyId: CORE_FAMILY,
    coreId: CORE_ID,
    coreVersion: CORE_VERSION,
    coreRevision: CORE_REVISION,
    bridgeAbiVersion: CORE_ABI,
    configDialect: CORE_DIALECT,
    linked: true,
    capabilities: capabilities
  };
}

function sanitizeCheckCode(code: string): string {
  const cleaned = code.replace(/[^a-z0-9_:.\[\]$+-]/gi, '_').slice(0, 96);
  return cleaned.length > 0 ? cleaned : 'invalid';
}

export interface DerivedProfileCheck extends ProfileCheck {
  config: string;
}

/** The same derivation the Extension runs at start; no network, no side effects. */
export function checkProfile(body: string, policy?: SessionPolicy, selfBundle?: string): ProfileCheck {
  const checked = deriveProfileCheck(body, policy, selfBundle);
  if (!checked.ok) {
    return { ok: false, code: checked.code, notes: checked.notes };
  }
  return {
    ok: true,
    code: checked.code,
    notes: checked.notes,
    nodeCount: checked.nodeCount,
    appScope: checked.appScope,
    appCount: checked.appCount
  };
}

export type ProfileCompatibilityIssue = 'process' | 'network' | 'managed' | 'ignored';

/** Inspect the saved profile independently of the active session and its temporary overrides. */
export function profileCompatibility(body: string): ProfileCompatibilityIssue[] | null {
  const checked = checkProfile(body);
  if (!checked.ok) return null;
  const issues: ProfileCompatibilityIssue[] = [];
  if (checked.notes.some(isProcessLookupNote)) issues.push('process');
  if (checked.notes.includes(NETWORK_SELECTION_UNAVAILABLE)) issues.push('network');
  if (checked.notes.some((note: string) => note.startsWith('overridden:'))) issues.push('managed');
  if (checked.notes.some((note: string) => note.startsWith('ignored:') && !isProcessLookupNote(note))) {
    issues.push('ignored');
  }
  return issues;
}

/** Derives the core config and returns it alongside validation metadata for native checkConfig. */
export function deriveProfileCheck(body: string, policy?: SessionPolicy, selfBundle?: string): DerivedProfileCheck {
  try {
    const derived = deriveProfile(body, policy, selfBundle);
    return {
      ok: true,
      code: '',
      notes: derived.notes,
      config: derived.config,
      nodeCount: derived.nodeCount,
      appScope: derived.plan.apps.mode,
      appCount: derived.plan.apps.bundles.length
    };
  } catch (error) {
    return {
      ok: false,
      code: error instanceof DerivationError ? sanitizeCheckCode(error.code) : 'invalid',
      notes: [],
      config: ''
    };
  }
}
