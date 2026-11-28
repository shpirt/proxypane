import {
  CoreCapabilityEntry, CoreDescriptor, ProfileRoutingCapabilities, SessionPolicy, unavailableCoreDescriptor
} from '@proxypane/contract';
import {
  analyzeSingBoxRouting, DerivationError, deriveSingBox, SING_BOX_DIALECT, SING_BOX_FAMILY
} from './SingBoxProfile';

/** The package's compiled-in core as the UI may see it: identity and the offline profile check.
 * This is the only core-specific surface the UI imports; sessions go through the control channel.
 */
export interface ProfileCheck {
  ok: boolean;
  /** Diagnostic code when refused ('' when accepted); never profile content. */
  code: string;
  /** Profile fields the platform will override, as codes. */
  notes: string[];
}

/** The registered coreId (config/cores.json); names the core's per-profile working directory. */
export const CORE_ID = 'sing-box';
export const CORE_FAMILY = SING_BOX_FAMILY;
export const CORE_DIALECT = SING_BOX_DIALECT;
export const CORE_VERSION = 'v1.14.0-beta.17';
export const CORE_REVISION = 'c82b9b8dc92e1495968a1e0835644e4ad6fc303b';
export const CORE_ABI = 'pp-box-2';

interface RawBridgeCoreInfo {
  version: number;
  coreId: string;
  familyId: string;
  abi: string;
  linked: boolean;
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
  if (!parsed.linked) {
    return unavailableCoreDescriptor('core_not_linked');
  }
  const capabilities: CoreCapabilityEntry[] = [
    { key: 'tunFd', support: 'supported', reason: 'platform_open_tun' },
    { key: 'egressBypass', support: 'supported', reason: 'per_socket_protect' },
    { key: 'tcp', support: 'supported', reason: 'verified_device_tcp' },
    { key: 'udp', support: 'supported', reason: 'verified_device_udp' },
    { key: 'ipv6', support: 'unverified', reason: 'tunnel_declared_ipv6_traffic_unverified' },
    { key: 'dnsPolicy', support: 'supported', reason: 'policy_dns_strategy_derivation' },
    { key: 'routingModes', support: 'supported', reason: 'policy_rule_global_direct_derivation' },
    { key: 'groups', support: 'supported', reason: 'core_abi_pp_box_2_list_groups' },
    { key: 'nodeSelection', support: 'supported', reason: 'core_abi_pp_box_2_select_node' },
    { key: 'probe', support: 'supported', reason: 'core_abi_pp_box_2_urltest_probe' },
    { key: 'traffic', support: 'supported', reason: 'vpn_tun_1hz_counter' },
    { key: 'networkChange', support: 'unverified', reason: 'cellular_switch_unverified' }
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

/** The same derivation the Extension runs at start; no network, no side effects. */
export function checkProfile(body: string, policy?: SessionPolicy): ProfileCheck {
  try {
    const derived = deriveSingBox(body, policy);
    return { ok: true, code: '', notes: derived.notes };
  } catch (error) {
    return {
      ok: false,
      code: error instanceof DerivationError ? sanitizeCheckCode(error.code) : 'invalid',
      notes: []
    };
  }
}

export function analyzeProfileRouting(body: string): ProfileRoutingCapabilities {
  return analyzeSingBoxRouting(body);
}
