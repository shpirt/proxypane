import { GroupMember, NodeGroup, UiNodesState } from '@proxypane/contract';

// The controller returns a new snapshot with shared collections. Never mutate those collections.
export function nodeSample(state: UiNodesState, phase: string): UiNodesState {
  if (phase === 'grid' || phase === 'list') {
    const grid = phase === 'grid';
    state.offlineNodeGroups = state.offlineNodeGroups.map((group: NodeGroup): NodeGroup => {
      const members = group.members.map((member: GroupMember): GroupMember => {
        if (member.id !== 'Atlas') return member;
        return { id: member.id, type: grid ? 'http' : 'tls', delayMs: grid ? 33 : 26 };
      });
      return { id: group.id, type: group.type, selectable: group.selectable, selected: group.selected, members: members };
    });
  } else if (phase === 'probe') {
    state.nodeLatencyMap = { Atlas: { status: 'ok', delayMs: 5, errorCode: '' } };
  } else if (phase === 'type' || phase === 'delay') {
    state.memberTypeMap = { Atlas: 'http' };
    if (phase === 'delay') state.nodeLatencyMap = { Atlas: { status: 'ok', delayMs: 17, errorCode: '' } };
  } else {
    throw new Error('Unknown node sample');
  }
  return state;
}
