import { tr } from './Localization';
import { BatchProbeSummary, runBatchedProbe, StructuredLatency, toStructuredLatency } from './BatchProbe';
import { GroupMember, GroupsPage, NodeGroup, ProbeArgs, ProbeNodeResult, ProbePage, validProbeUrl } from './ControlProtocol';
import { CoreDescriptor, isControlEnabled } from './CoreDescriptor';
import { ProfileRoutingCapabilities } from './RoutingPolicy';
import { describeUserError } from './UiFormat';
import {
  canSelectMember, dedicatedGroup, executeOnlineNodeSelection, hasMember, OnlineSelectionIdentity,
  savedGroupMember, sharedGroup
} from './NodeSelection';

export type RuntimeGroupsState = 'idle' | 'loading' | 'loaded' | 'error';

export interface UiNodesState {
  nodeGroups: NodeGroup[];
  offlineNodeGroups: NodeGroup[];
  runtimeGroupsState: RuntimeGroupsState;
  memberTypeMap: Record<string, string>;
  nodeLatencyMap: Record<string, StructuredLatency>;
  expandedGroupIds: string[];
  nodesBusy: boolean;
  nodesProbeBusy: boolean;
  probingGroupId: string;
}

export interface UiNodesClient {
  listGroups(offset: number, limit: number): Promise<GroupsPage>;
  selectNode(groupId: string, nodeId: string, expectedOp?: string): Promise<void>;
  probeNodes(args: ProbeArgs): Promise<ProbePage>;
}

interface StartupReplay {
  pending: Set<string>;
  writing?: string;
  result?: Promise<boolean>;
  handoff?: (valid: boolean) => void;
  current: () => boolean;
}

interface SelectionInFlight {
  groupId: string;
  nodeId: string;
  next?: string;
  handoff?: (valid: boolean) => void;
  current: () => boolean;
}

export interface UiNodesPorts {
  coreDescriptor: CoreDescriptor;
  client: UiNodesClient;
  isSessionConnected: () => boolean;
  getSelectedProfileId: () => string;
  getSelectedProfileRef: () => string;
  getRunningProfileId: () => string;
  getRunningProfileRef: () => string;
  getOperationId: () => string;
  getEpoch: () => string;
  getSelectedRouting: () => ProfileRoutingCapabilities | undefined;
  canSelectNode: () => boolean;
  isGlobalSelectionBusy: (groupId: string) => boolean;
  retryRunningRouting?: () => void;
  getActiveRouting: () => ProfileRoutingCapabilities | undefined;
  getSavedNodeSelections: (profileId: string) => Record<string, string>;
  persistNodeSelection: (profileId: string, groupId: string, nodeId: string) => Promise<boolean | void>;
  onGlobalOutboundSelected: (nodeId: string, online: boolean) => void;
  onStateChange: (state: UiNodesState) => void;
  onToast: (message: string) => void;
  onLog: (event: 'groups_loaded' | 'replay_failed' | 'probe_complete', count?: number) => void;
}

function outboundTypes(groups: NodeGroup[]): Record<string, string> {
  const types: Record<string, string> = Object.create(null);
  for (const group of groups) {
    types[group.id] = group.type;
    for (const member of group.members) {
      if (types[member.id] === undefined && member.type.length > 0) {
        types[member.id] = member.type;
      }
    }
  }
  return types;
}

function copyLatencyMap(src: Record<string, StructuredLatency>): Record<string, StructuredLatency> {
  const next: Record<string, StructuredLatency> = Object.create(null);
  Object.keys(src).forEach((key: string): void => {
    next[key] = src[key];
  });
  return next;
}

// A successful probe of an outlet also supersedes older failures under its other names.
// Only use measurements that survived the selection checks on the follow-up read.
function recoverRetestedOutlets(groups: NodeGroup[], latencies: Record<string, StructuredLatency>,
  measured: Map<string, StructuredLatency>): void {
  const selected = new Map<string, string>();
  for (const group of groups) {
    selected.set(group.id, hasMember(group, group.selected) ? group.selected : '');
  }
  const outlet = (id: string): string => {
    for (let depth = 0; depth <= selected.size; depth++) {
      const next = selected.get(id);
      if (next === undefined) return id;
      id = next;
    }
    return ''; // Cyclic selection.
  };
  const successes = new Map<string, StructuredLatency>();
  measured.forEach((latency: StructuredLatency, id: string): void => {
    if (latency.status !== 'ok' || latencies[id] !== latency) return;
    const target = outlet(id);
    if (target) successes.set(target, latency);
  });
  if (!successes.size) return;
  Object.keys(latencies).forEach((id: string): void => {
    // An unresolved group or cancelled request is not a failure of the outlet.
    const code = latencies[id].errorCode;
    if (measured.has(id) || (code !== 'timeout' && code !== 'probe_failed')) return;
    const success = successes.get(outlet(id));
    if (success) latencies[id] = success;
  });
}

function nodeCommandError(command: 'select' | 'probe', code: string): string {
  if (code === 'busy' || code === 'ending' || code === 'not_running' || code === 'node_not_found') {
    return describeUserError(code);
  }
  if (command === 'probe') {
    return code === 'probe_busy' ? describeUserError(code) : tr('probe_failed');
  }
  if (code === 'group_not_found' || code === 'group_not_selectable') return describeUserError(code);
  return code === 'invalid_response' ? tr('node_switch_unconfirmed') : tr('node_switch_failed');
}

export class UiNodesController {
  private readonly ports: UiNodesPorts;
  private nodeGroups: NodeGroup[] = [];
  private offlineProfileRef: string = '';
  private offlineNodeGroups: NodeGroup[] = [];
  private runtimeGroupsState: RuntimeGroupsState = 'idle';
  private runtimeTypes: Record<string, string> | undefined;
  private memberTypeMap: Record<string, string> = Object.create(null);
  private nodeLatencyMap: Record<string, StructuredLatency> = Object.create(null);
  private expandedGroupIds: string[] = [];
  private refreshPending: boolean = false;
  private nodesBusy: boolean = false;
  private replay?: StartupReplay;
  private selection: SelectionInFlight | undefined = undefined;
  private disposed: boolean = false;
  private nodesProbeBusy: boolean = false;
  private probingGroupId: string = '';
  private nodesOpGen: number = 0;

  constructor(ports: UiNodesPorts) {
    this.ports = ports;
  }

  snapshot(): UiNodesState {
    return {
      nodeGroups: this.nodeGroups,
      offlineNodeGroups: this.offlineNodeGroups,
      runtimeGroupsState: this.runtimeGroupsState,
      memberTypeMap: this.runtimeTypes ?? this.memberTypeMap,
      nodeLatencyMap: this.nodeLatencyMap,
      expandedGroupIds: this.expandedGroupIds,
      nodesBusy: this.nodesBusy,
      nodesProbeBusy: this.nodesProbeBusy,
      probingGroupId: this.probingGroupId
    };
  }

  private emit(): void {
    if (this.disposed) return;
    this.ports.onStateChange(this.snapshot());
  }

  private syncDefaultExpandedGroups(groups: NodeGroup[], previous: NodeGroup[]): void {
    if (groups.length === 0) {
      this.expandedGroupIds = [];
      return;
    }
    const validIds = new Set<string>(groups.map((g: NodeGroup): string => g.id));
    // Preserve an explicit collapse while at least one group is still present.
    if (this.expandedGroupIds.length === 0 && previous.some((g: NodeGroup): boolean => validIds.has(g.id))) {
      return;
    }
    const kept = this.expandedGroupIds.filter((id: string): boolean => validIds.has(id));
    this.expandedGroupIds = kept.length > 0 ? kept : [groups[0].id];
  }

  projectOfflineGroups(
    parsedGroups: NodeGroup[],
    caps: ProfileRoutingCapabilities,
    savedSelections: Record<string, string>
  ): void {
    const visibleOffline: NodeGroup[] = [];
    for (let i = 0; i < parsedGroups.length; i++) {
      const g = parsedGroups[i];
      if (dedicatedGroup(caps, g.id)) {
        continue;
      }
      visibleOffline.push({
        id: g.id,
        type: g.type,
        selectable: g.selectable,
        selected: savedGroupMember(g, savedSelections) || g.selected,
        members: g.members
      });
    }
    this.memberTypeMap = outboundTypes(visibleOffline);
    if (!this.ports.isSessionConnected()) {
      this.syncDefaultExpandedGroups(visibleOffline, this.offlineNodeGroups);
    }
    this.offlineProfileRef = this.ports.getSelectedProfileRef();
    this.offlineNodeGroups = visibleOffline;
    this.emit();
  }

  clearOfflineGroups(): void {
    if (!this.ports.isSessionConnected()) this.selection = undefined;
    this.offlineProfileRef = '';
    this.offlineNodeGroups = [];
    this.memberTypeMap = Object.create(null);
    this.emit();
  }

  clearRuntime(): void {
    this.replay = undefined;
    this.refreshPending = false;
    this.selection = undefined;
    this.nodesOpGen++;
    this.nodeGroups = [];
    this.runtimeTypes = undefined;
    this.runtimeGroupsState = 'idle';
    this.nodeLatencyMap = Object.create(null);
    this.probingGroupId = '';
    this.emit();
  }

  dispose(): void {
    this.replay = undefined;
    this.disposed = true;
    this.selection = undefined;
    this.cancelProbe();
  }

  cancelProbe(): void {
    if (this.probingGroupId.length > 0) {
      // Cancel the probe, without invalidating a follow-up list read already in flight.
      this.probingGroupId = '';
      this.emit();
    }
  }

  toggleGroupExpanded(groupId: string): void {
    if (this.expandedGroupIds.indexOf(groupId) >= 0) {
      this.expandedGroupIds = this.expandedGroupIds.filter((id: string): boolean => id !== groupId);
    } else {
      this.expandedGroupIds = this.expandedGroupIds.concat([groupId]);
    }
    this.emit();
  }

  toggleAllGroupsExpanded(groups: NodeGroup[]): void {
    const visible = new Set<string>(groups.map((group: NodeGroup): string => group.id));
    const hidden = this.expandedGroupIds.filter((id: string): boolean => !visible.has(id));
    this.expandedGroupIds = hidden.length === this.expandedGroupIds.length ?
      hidden.concat(Array.from(visible)) : hidden;
    this.emit();
  }

  setRoutingReadState(state: 'loading' | 'error'): void {
    if (this.disposed) return;
    this.runtimeGroupsState = state;
    this.emit();
  }

  runLoadGroups(ifEmptyOnly: boolean = false): void {
    if (this.disposed || (ifEmptyOnly && (this.nodeGroups.length > 0 || this.runtimeGroupsState === 'loading'))) return;
    if (this.ports.isSessionConnected() && this.ports.getRunningProfileRef() && !this.ports.getActiveRouting()) {
      if (this.runtimeGroupsState === 'error') this.ports.retryRunningRouting?.();
      return;
    }
    // Coalesce reads, never supersede a selector write or its pending tap.
    if (this.nodesBusy || this.nodesProbeBusy) {
      this.refreshPending = true;
      if (!this.nodesProbeBusy) this.nodesOpGen++;
      return;
    }
    this.runNodes((): Promise<void> => this.loadGroups());
  }

  // Home supersedes a queued tap. A settings edit or profile reload needs its final result.
  takeOverSelection(groupId: string, preservePending: boolean): Promise<boolean> | undefined {
    const active = this.selection;
    if (!active || active.groupId !== groupId || !active.current()) {
      const replay = this.replay;
      if (preservePending && replay?.current() && replay.pending.has(groupId)) {
        return new Promise<boolean>((resolve): void => { replay.handoff = resolve; });
      }
      return this.claimReplay(groupId);
    }
    if (!preservePending) active.next = undefined;
    return new Promise<boolean>((resolve): void => { active.handoff = resolve; });
  }

  // A profile reload blocks new taps while it waits for the admitted selection.
  private canFinishSelection(active: SelectionInFlight | undefined): boolean {
    return this.ports.canSelectNode() || (active?.handoff !== undefined && active === this.selection &&
      active.current() && this.ports.isGlobalSelectionBusy(active.groupId));
  }

  runSelectNode(groupId: string, nodeId: string): void {
    if (this.disposed) return;
    if (!this.ports.canSelectNode() || this.ports.isGlobalSelectionBusy(groupId)) {
      this.ports.onToast(tr('node_operation_pending'));
      return;
    }
    // Serialize writes. Only a newer choice for the same selector can replace
    // the pending one, and only while its original profile/session still exists.
    if (this.nodesBusy || this.nodesProbeBusy) {
      const active = this.selection;
      if (active && active.groupId === groupId && active.current()) {
        active.next = nodeId === active.nodeId ? undefined : nodeId;
      } else {
        this.ports.onToast(tr('node_operation_pending'));
      }
      return;
    }
    const active: SelectionInFlight = { groupId, nodeId, current: this.sessionGuard() };
    this.selection = active;
    this.runNodes((): Promise<void> => this.applySelection(active.groupId, active.nodeId, active));
  }

  private sessionGuard(): () => boolean {
    if (this.ports.isSessionConnected()) {
      const op = this.ports.getOperationId();
      const ref = this.ports.getRunningProfileRef();
      const epoch = this.ports.getEpoch();
      return (): boolean => !this.disposed && this.matchesSessionIdentity(op, ref, epoch);
    }
    const ref = this.offlineProfileRef;
    return (): boolean => !this.disposed && !this.ports.isSessionConnected() && ref.length > 0 &&
      this.ports.getSelectedProfileRef() === ref;
  }

  runProbeGroup(group: NodeGroup, probeUrl: string): void {
    if (this.disposed) return;
    if (this.nodesProbeBusy || this.nodesBusy) {
      this.ports.onToast(tr('node_operation_pending'));
      return;
    }
    this.nodesProbeBusy = true;
    this.emit();
    const current = this.sessionGuard();
    this.probeGroup(group, probeUrl).catch((error: Error): void => {
      if (!current()) return;
      this.ports.onToast(nodeCommandError('probe', error?.message));
    }).finally((): void => {
      this.nodesProbeBusy = false;
      this.finishOperation();
    });
  }

  private finishOperation(): void {
    if (this.refreshPending && !this.disposed) {
      this.runLoadGroups();
    } else {
      this.emit();
    }
  }

  private runNodes(action: () => Promise<void>): void {
    if (this.disposed || this.nodesBusy || this.nodesProbeBusy) {
      return;
    }
    this.nodesBusy = true;
    this.emit();
    const active = this.selection;
    action().catch((error: Error): void => {
      // List reads only need recovery UI when no groups can be displayed.
      if (!active || active !== this.selection || !active.current()) return;
      this.ports.onToast(nodeCommandError('select', error?.message));
    }).finally((): void => {
      const valid = active !== undefined && active === this.selection && active.current();
      this.nodesBusy = false;
      // An already admitted tap keeps its original session guard and handoff.
      if (valid && active && active.next !== undefined && this.canFinishSelection(active)) {
        active.nodeId = active.next;
        active.next = undefined;
        this.runNodes((): Promise<void> => this.applySelection(active.groupId, active.nodeId, active));
        return;
      }
      this.selection = undefined;
      active?.handoff?.(valid);
      if (this.disposed) return;
      this.finishOperation();
    });
  }

  loadGroups(): Promise<void> {
    return this.readGroups('reject');
  }

  // A failed follow-up read cannot undo a confirmed command or change its outcome.
  private async readGroups(failure: 'reject' | 'inline', measured?: Map<string, StructuredLatency>): Promise<void> {
    this.refreshPending = false;
    if (!isControlEnabled(this.ports.coreDescriptor, 'groups') || !this.ports.isSessionConnected()) {
      this.clearRuntime();
      return;
    }
    // A manual tab refresh can race the initial read of the running revision.
    if (this.ports.getRunningProfileRef() && !this.ports.getActiveRouting()) return;
    const gen = ++this.nodesOpGen;
    const previousGroups = this.runtimeGroupsState === 'idle' ? this.offlineNodeGroups : this.nodeGroups;
    this.runtimeGroupsState = 'loading';
    this.emit();
    const op = this.ports.getOperationId();
    const ref = this.ports.getRunningProfileRef();
    const epoch = this.ports.getEpoch();
    const collected: NodeGroup[] = [];
    const activeRouting = this.ports.getActiveRouting();
    try {
      let offset = 0;
      for (let pageIdx = 0; pageIdx < 16; pageIdx++) {
        const page = await this.ports.client.listGroups(offset, 16);
        if (gen !== this.nodesOpGen || !this.matchesSessionIdentity(op, ref, epoch)) {
          return;
        }
        page.groups.forEach((group: NodeGroup): void => {
          if (!dedicatedGroup(activeRouting, group.id)) {
            collected.push(group);
          }
        });
        if (!page.hasMore || page.nextOffset <= offset) {
          break;
        }
        offset = page.nextOffset;
      }
    } catch (error) {
      if (gen !== this.nodesOpGen || !this.matchesSessionIdentity(op, ref, epoch)) return;
      this.runtimeGroupsState = 'error';
      this.emit();
      if (failure === 'reject') throw error as Error;
      return;
    }
    const nextLatMap = this.latenciesForGroups(collected);
    collected.forEach((group: NodeGroup): void => {
      group.members.forEach((member: GroupMember): void => {
        // A cached successful delay from the group cannot clear a later failed probe.
        const previous = nextLatMap[member.id];
        if (previous && previous === measured?.get(member.id)) return;
        if (member.delayMs !== null && (!previous || previous.status === 'ok' || previous.status === 'unprobed')) {
          nextLatMap[member.id] = { status: 'ok', delayMs: Math.floor(member.delayMs), errorCode: '' };
        }
      });
    });
    if (measured) recoverRetestedOutlets(collected, nextLatMap, measured);
    this.nodeLatencyMap = nextLatMap;
    this.syncDefaultExpandedGroups(collected, previousGroups);
    this.nodeGroups = collected;
    this.runtimeTypes = outboundTypes(collected);
    this.runtimeGroupsState = 'loaded';
    const routing = this.ports.getActiveRouting();
    if (routing?.globalSelection === 'shared') {
      const selector = collected.find((group: NodeGroup) => group.id === routing.globalSelectorTag);
      if (selector && hasMember(selector, selector.selected) && routing.globalCandidates.includes(selector.selected)) {
        this.ports.onGlobalOutboundSelected(selector.selected, true);
      }
    }
    this.emit();
    this.ports.onLog('groups_loaded', collected.length);
  }

  private matchesSessionIdentity(opId: string, profileRef: string, epoch: string): boolean {
    return !this.disposed && this.ports.isSessionConnected() &&
      this.ports.getEpoch() === epoch &&
      this.ports.getOperationId() === opId &&
      this.ports.getRunningProfileRef() === profileRef;
  }

  async replaySavedSelections(opId: string, profileId: string, profileRef: string, epoch: string,
    policySelector: string): Promise<void> {
    if (opId.length === 0 ||
      profileId.length === 0 ||
      profileRef.length === 0 ||
      !isControlEnabled(this.ports.coreDescriptor, 'nodeSelection') ||
      !isControlEnabled(this.ports.coreDescriptor, 'groups')) {
      return;
    }
    if (profileId !== this.ports.getRunningProfileId() ||
      !this.matchesSessionIdentity(opId, profileRef, epoch) || this.replay?.current()) return;
    const saved = this.ports.getSavedNodeSelections(profileId);
    const pending = new Set<string>(Object.keys(saved));
    pending.delete(policySelector);
    if (this.selection?.current()) pending.delete(this.selection.groupId);
    if (pending.size === 0) return;
    const replay: StartupReplay = {
      pending: pending,
      current: (): boolean => this.replay === replay && this.matchesSessionIdentity(opId, profileRef, epoch)
    };
    this.replay = replay;
    const routing = this.ports.getActiveRouting();
    let offset = 0;
    let replayed = false;
    try {
      for (let pageIdx = 0; pageIdx < 4; pageIdx++) {
        const page = await this.ports.client.listGroups(offset, 16);
        if (!replay.current()) return;
        for (const group of page.groups) {
          if (!pending.delete(group.id) || dedicatedGroup(routing, group.id) ||
            (!replay.handoff && this.ports.isGlobalSelectionBusy(group.id))) continue;
          const member = savedGroupMember(group, saved);
          if (!member || group.selected === member) continue;
          replay.writing = group.id;
          replay.result = this.writeReplay(replay, group.id, member, routing);
          if (await replay.result) replayed = true;
          replay.writing = undefined;
          if (!replay.current()) return;
        }
        if (!page.hasMore || page.nextOffset <= offset || pending.size === 0) break;
        offset = page.nextOffset;
      }
    } finally {
      replay.handoff?.(replay.current());
      const refresh = replayed && replay.current();
      if (this.replay === replay) this.replay = undefined;
      if (refresh) this.runLoadGroups();
    }
  }

  private async writeReplay(
    replay: StartupReplay, groupId: string, member: string, routing: ProfileRoutingCapabilities | undefined
  ): Promise<boolean> {
    try {
      await this.ports.client.selectNode(groupId, member, this.ports.getOperationId());
    } catch (_error) {
      if (replay.current()) this.ports.onLog('replay_failed');
      return false;
    }
    if (!replay.current()) return false;
    // Discard lists captured before this write, even if another group is
    // still replaying. Probes share the generation but never publish a list.
    if (!this.nodesProbeBusy) this.nodesOpGen++;
    if (sharedGroup(routing, groupId)) this.ports.onGlobalOutboundSelected(member, true);
    this.reflectSelection(groupId, member, true);
    return true;
  }

  // Both pages supersede unread preferences. An RPC already sent must settle
  // before the user writes, even if it fails. No second queue of user taps.
  private claimReplay(groupId: string): Promise<boolean> | undefined {
    const replay = this.replay;
    if (!replay?.current()) return undefined;
    replay.pending.delete(groupId);
    if (replay.writing !== groupId || !replay.result) return undefined;
    const current = this.sessionGuard();
    return replay.result.then((): boolean => current());
  }

  reflectSelection(groupId: string, nodeId: string, online: boolean): void {
    if (this.disposed) return;
    if (!online) {
      if (this.updateOfflineSelection(groupId, nodeId)) this.emit();
      return;
    }
    // A probe's follow-up list can predate a write from Home or startup replay.
    // Invalidate that read without cancelling a probe that is still measuring.
    if (this.nodesProbeBusy && this.runtimeGroupsState === 'loading') this.nodesOpGen++;
    const updated = this.withSelection(this.nodeGroups, groupId, nodeId);
    if (!updated) return;
    this.nodeLatencyMap = this.latenciesForGroups(updated);
    this.nodeGroups = updated;
    this.emit();
  }

  // A probe of a group measures its selected outlet, possibly through other groups.
  // Reset only the aliases whose selection path changed, even before a list reread.
  private latenciesForGroups(groups: NodeGroup[]): Record<string, StructuredLatency> {
    const next = copyLatencyMap(this.nodeLatencyMap);
    if (this.nodeGroups.length === 0) return next;
    const previous = new Map<string, string>();
    this.nodeGroups.forEach((group: NodeGroup): void => { previous.set(group.id, group.selected); });
    const changed = new Set<string>();
    groups.forEach((group: NodeGroup): void => {
      if (previous.get(group.id) !== group.selected) changed.add(group.id);
    });
    if (changed.size === 0) return next;
    // At most one addition per group, including for a cyclic graph.
    let size: number;
    do {
      size = changed.size;
      groups.forEach((group: NodeGroup): void => {
        if (changed.has(group.selected)) changed.add(group.id);
      });
    } while (changed.size !== size);
    changed.forEach((id: string): void => {
      next[id] = { status: 'unprobed', delayMs: null, errorCode: '' };
    });
    return next;
  }

  private updateOfflineSelection(groupId: string, nodeId: string): boolean {
    const updated = this.withSelection(this.offlineNodeGroups, groupId, nodeId);
    if (!updated) return false;
    this.offlineNodeGroups = updated;
    return true;
  }

  private withSelection(groups: NodeGroup[], groupId: string, nodeId: string): NodeGroup[] | undefined {
    const index = groups.findIndex((group: NodeGroup): boolean => group.id === groupId);
    if (index < 0 || !canSelectMember(groups[index], nodeId)) return undefined;
    const group = groups[index];
    const updated = groups.slice();
    updated[index] = {
      id: group.id, type: group.type, selectable: group.selectable, selected: nodeId, members: group.members
    };
    return updated;
  }

  selectNode(groupId: string, nodeId: string): Promise<void> {
    if (this.selection || this.ports.isGlobalSelectionBusy(groupId)) return Promise.resolve();
    return this.applySelection(groupId, nodeId);
  }

  private async applySelection(groupId: string, nodeId: string, active?: SelectionInFlight): Promise<void> {
    if (this.disposed || !this.canFinishSelection(active)) return;
    if (!isControlEnabled(this.ports.coreDescriptor, 'nodeSelection')) {
      return;
    }
    const current = active?.current ?? this.sessionGuard();
    const isCurrent = (): boolean => this.selection === active && current();
    if (!this.ports.isSessionConnected()) {
      if (!isCurrent() || !this.updateOfflineSelection(groupId, nodeId)) return;
      let persistedOk = true;
      const selectedProfileId = this.ports.getSelectedProfileId();
      if (selectedProfileId.length > 0) {
        try {
          const res = await this.ports.persistNodeSelection(selectedProfileId, groupId, nodeId);
          if (res === false) {
            persistedOk = false;
          }
        } catch (_error) {
          persistedOk = false;
        }
      }
      if (!isCurrent()) return;
      const selectedRouting = this.ports.getSelectedRouting();
      if (sharedGroup(selectedRouting, groupId)) {
        this.ports.onGlobalOutboundSelected(nodeId, false);
      }
      this.emit();
      if (!persistedOk) this.ports.onToast(tr('preselection_not_saved'));
      return;
    }
    const runtimeGroup = this.nodeGroups.find((g: NodeGroup): boolean => g.id === groupId);
    if (!runtimeGroup || !canSelectMember(runtimeGroup, nodeId)) {
      return;
    }
    const pending = this.claimReplay(groupId);
    if (pending && (!await pending || !isCurrent() || !this.canFinishSelection(active))) return;
    const captured: OnlineSelectionIdentity = {
      profileId: this.ports.getRunningProfileId(),
      operationId: this.ports.getOperationId()
    };
    const capturedRouting = this.ports.getActiveRouting();
    const persisted = await executeOnlineNodeSelection({
      groupId: groupId,
      nodeId: nodeId,
      captured: captured,
      getCurrent: (): OnlineSelectionIdentity => ({
        profileId: isCurrent() ? this.ports.getRunningProfileId() : '',
        operationId: this.ports.getOperationId()
      }),
      selectNode: (gId: string, nId: string): Promise<void> => this.ports.client.selectNode(gId, nId, captured.operationId),
      persist: (pId: string, gId: string, nId: string): Promise<boolean | void> =>
        this.ports.persistNodeSelection(pId, gId, nId),
      onApplied: async (_captured: OnlineSelectionIdentity, persistedOk: boolean): Promise<void> => {
        if (!isCurrent()) return;
        if (sharedGroup(capturedRouting, groupId)) {
          this.ports.onGlobalOutboundSelected(nodeId, true);
        }
        // Keep the confirmed selection visible even if the subsequent list read fails.
        this.reflectSelection(groupId, nodeId, true);
        if (!persistedOk) this.ports.onToast(tr('node_not_saved'));
        await this.readGroups('inline');
      }
    });
    if (!persisted && isCurrent()) {
      await this.readGroups('inline');
    }
  }

  async probeGroup(group: NodeGroup, probeUrl: string): Promise<void> {
    if (!isControlEnabled(this.ports.coreDescriptor, 'probe') || !this.ports.isSessionConnected()) {
      return;
    }
    const runtimeGroup = this.nodeGroups.find((g: NodeGroup): boolean => g.id === group.id);
    if (runtimeGroup === undefined) {
      return;
    }
    const url = probeUrl.trim();
    if (!validProbeUrl(url)) {
      this.ports.onToast(tr('invalid_probe_url'));
      return;
    }
    const nodeIds: string[] = [];
    const preLatMap = copyLatencyMap(this.nodeLatencyMap);
    for (let i = 0; i < runtimeGroup.members.length; i++) {
      const m = runtimeGroup.members[i];
      if (m.type === 'block' || m.type === 'dns') {
        preLatMap[m.id] = { status: 'unsupported', delayMs: null, errorCode: 'unsupported_outbound' };
      } else {
        nodeIds.push(m.id);
      }
    }
    this.nodeLatencyMap = preLatMap;
    if (nodeIds.length === 0) {
      this.emit();
      this.ports.onToast(tr('no_testable_nodes'));
      return;
    }
    const gen = ++this.nodesOpGen;
    const sameSession = this.sessionGuard();
    const cancelled = (): boolean => this.probingGroupId !== runtimeGroup.id || gen !== this.nodesOpGen || !sameSession();
    this.probingGroupId = runtimeGroup.id;
    this.emit();
    try {
      const measured = new Map<string, StructuredLatency>();
      let atSend = this.nodeLatencyMap;
      const summary: BatchProbeSummary = await runBatchedProbe({
        nodeIds: nodeIds,
        url: url,
        timeoutMs: 5000,
        probeBatch: (ids: string[], targetUrl: string, timeoutMs: number): Promise<ProbePage> => {
          atSend = this.nodeLatencyMap;
          return this.ports.client.probeNodes({ nodeIds: ids, url: targetUrl, timeoutMs: timeoutMs });
        },
        isCancelled: cancelled,
        onBatch: (batchResults: ProbeNodeResult[]): void => {
          if (cancelled()) {
            return;
          }
          const nextLat = copyLatencyMap(this.nodeLatencyMap);
          for (let i = 0; i < batchResults.length; i++) {
            const res = batchResults[i];
            // Home can switch an outlet while this batch is still measuring it.
            if (nextLat[res.id] !== atSend[res.id]) continue;
            const latency = toStructuredLatency(res);
            measured.set(res.id, latency);
            nextLat[res.id] = latency;
          }
          this.nodeLatencyMap = nextLat;
          this.emit();
        }
      });
      if (summary.cancelled || cancelled()) return;
      if (summary.busy) {
        this.ports.onToast(describeUserError('probe_busy'));
        return;
      }
      await this.readGroups('inline', measured);
      if (this.probingGroupId !== runtimeGroup.id || !sameSession()) return;
      // A later batch or the follow-up read may have revealed another outlet change.
      let okCount = 0;
      let total = 0;
      measured.forEach((latency: StructuredLatency, id: string): void => {
        if (this.nodeLatencyMap[id] !== latency) return;
        total++;
        if (latency.status === 'ok') okCount++;
      });
      if (okCount < total) {
        this.ports.onToast(tr('probe_result', [String(okCount), String(total)]));
      }
      this.ports.onLog('probe_complete', okCount);
    } catch (error) {
      if (!cancelled()) throw error as Error;
    } finally {
      if (this.probingGroupId === group.id) {
        this.probingGroupId = '';
        this.emit();
      }
    }
  }
}
