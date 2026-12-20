import { GroupMember, NodeGroup } from './ControlProtocol';
import { ProfileRoutingCapabilities } from './RoutingPolicy';

export function dedicatedGroup(routing: ProfileRoutingCapabilities | undefined, groupId: string): boolean {
  return routing?.globalSelection === 'dedicated' && routing.globalSelectorTag === groupId;
}

export function sharedGroup(routing: ProfileRoutingCapabilities | undefined, groupId: string): boolean {
  return routing?.globalSelection === 'shared' && routing.globalSelectorTag === groupId;
}

export function hasMember(group: NodeGroup, member: string | undefined): boolean {
  return member !== undefined && group.members.some((item: GroupMember): boolean => item.id === member);
}

export function canSelectMember(group: NodeGroup, member: string | undefined): boolean {
  return group.selectable && hasMember(group, member);
}

export function savedGroupMember(group: NodeGroup, saved: Record<string, string>): string {
  const member = saved[group.id];
  return canSelectMember(group, member) ? member : '';
}

export function savedSharedMember(
  routing: ProfileRoutingCapabilities, groups: NodeGroup[], saved: Record<string, string>
): string {
  if (routing.globalSelection !== 'shared') return '';
  const group = groups.find((item: NodeGroup): boolean => item.id === routing.globalSelectorTag);
  return group ? savedGroupMember(group, saved) : '';
}

export interface OnlineSelectionIdentity {
  profileId: string;
  operationId: string;
}

export interface OnlineNodeSelectionOptions {
  groupId: string;
  nodeId: string;
  captured: OnlineSelectionIdentity;
  getCurrent: () => OnlineSelectionIdentity;
  selectNode: (groupId: string, nodeId: string) => Promise<void>;
  persist: (profileId: string, groupId: string, nodeId: string) => Promise<boolean | void>;
  onApplied?: (captured: OnlineSelectionIdentity, persistedOk: boolean) => Promise<void>;
}

export function canPersistOnlineSelection(
  captured: OnlineSelectionIdentity,
  current: OnlineSelectionIdentity
): boolean {
  return captured.profileId.length > 0 &&
    captured.profileId === current.profileId &&
    captured.operationId.length > 0 &&
    captured.operationId === current.operationId;
}

export function resolveOnlineProfileId(runningProfileId: string): string {
  return runningProfileId;
}

export async function executeOnlineNodeSelection(options: OnlineNodeSelectionOptions): Promise<boolean> {
  await options.selectNode(options.groupId, options.nodeId);
  if (!canPersistOnlineSelection(options.captured, options.getCurrent())) {
    return false;
  }
  let persistedOk = true;
  try {
    const res = await options.persist(options.captured.profileId, options.groupId, options.nodeId);
    if (res === false) {
      persistedOk = false;
    }
  } catch (_error) {
    persistedOk = false;
  }
  if (options.onApplied !== undefined) {
    await options.onApplied(options.captured, persistedOk);
  }
  return true;
}
