export type CapabilitySupport = 'supported' | 'unsupported' | 'unverified';

export type CapabilityKey =
  | 'tunFd'
  | 'egressBypass'
  | 'tcp'
  | 'udp'
  | 'ipv6'
  | 'dnsPolicy'
  | 'routingModes'
  | 'groups'
  | 'nodeSelection'
  | 'probe'
  | 'traffic'
  | 'networkChange'
  | 'connections';

export const ALL_CAPABILITY_KEYS: CapabilityKey[] = [
  'tunFd',
  'egressBypass',
  'tcp',
  'udp',
  'ipv6',
  'dnsPolicy',
  'routingModes',
  'groups',
  'nodeSelection',
  'probe',
  'traffic',
  'networkChange',
  'connections'
];

export interface CoreCapabilityEntry {
  key: CapabilityKey;
  support: CapabilitySupport;
  reason: string;
}

export interface CoreDescriptor {
  familyId: string;
  coreId: string;
  coreVersion: string;
  coreRevision: string;
  bridgeAbiVersion: string;
  configDialect: string;
  linked: boolean;
  capabilities: CoreCapabilityEntry[];
}

export function capabilityOf(descriptor: CoreDescriptor, key: CapabilityKey): CoreCapabilityEntry {
  for (let i = 0; i < descriptor.capabilities.length; i++) {
    if (descriptor.capabilities[i].key === key) {
      return descriptor.capabilities[i];
    }
  }
  return { key: key, support: 'unsupported', reason: 'not_declared' };
}

/** Only linked cores with explicitly 'supported' capability may enable product controls. */
export function isControlEnabled(descriptor: CoreDescriptor, key: CapabilityKey): boolean {
  if (!descriptor.linked) {
    return false;
  }
  return capabilityOf(descriptor, key).support === 'supported';
}

export function unavailableCoreDescriptor(reason: string): CoreDescriptor {
  const safeReason = reason.replace(/[^a-z0-9_.:-]/gi, '_').slice(0, 64) || 'core_unavailable';
  const capabilities: CoreCapabilityEntry[] = [];
  for (let i = 0; i < ALL_CAPABILITY_KEYS.length; i++) {
    capabilities.push({
      key: ALL_CAPABILITY_KEYS[i],
      support: 'unsupported',
      reason: safeReason
    });
  }
  return {
    familyId: 'unknown',
    coreId: 'unknown',
    coreVersion: '',
    coreRevision: '',
    bridgeAbiVersion: '',
    configDialect: '',
    linked: false,
    capabilities: capabilities
  };
}
