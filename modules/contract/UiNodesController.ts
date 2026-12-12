import { BatchProbeSummary, runBatchedProbe, StructuredLatency, toStructuredLatency } from './BatchProbe';
import { GroupMember, GroupsPage, NodeGroup, ProbeArgs, ProbeNodeResult, ProbePage, validProbeUrl } from './ControlProtocol';
import { CoreDescriptor, isControlEnabled } from './CoreDescriptor';
import { ProfileRoutingCapabilities } from './RoutingPolicy';
import { describeUserError, formatProbeDelay } from './UiFormat';
import { executeOnlineNodeSelection, OnlineSelectionIdentity } from './UiSessionController';

export type RuntimeGroupsState = 'idle' | 'loading' | 'loaded' | 'error';

export interface UiNodesState {
  nodeGroups: NodeGroup[];
  offlineNodeGroups: NodeGroup[];
  runtimeGroupsState: RuntimeGroupsState;
  memberTypeMap: Record<string, string>;
  nodeDelayMap: Record<string, string>;
  nodeLatencyMap: Record<string, StructuredLatency>;
  expandedGroupIds: string[];
  nodesBusy: boolean;
  nodesProbeBusy: boolean;
  probingGroupId: string;
}

export interface UiNodesClient {
  listGroups(offset: number, limit: number): Promise<GroupsPage>;
  selectNode(groupId: string, nodeId: string): Promise<void>;
  probeNodes(args: ProbeArgs): Promise<ProbePage>;
}

export interface UiNodesPorts {
  coreDescriptor: CoreDescriptor;
  client: UiNodesClient;
  isSessionConnected: () => boolean;
  getSelectedProfileId: () => string;
  getRunningProfileId: () => string;
  getRunningProfileRef: () => string;
  getOperationId: () => string;
  getEpoch: () => string;
  getSelectedRouting: () => ProfileRoutingCapabilities | undefined;
  getActiveRouting: () => ProfileRoutingCapabilities | undefined;
  getSavedNodeSelections: (profileId: string) => Record<string, string>;
  persistNodeSelection: (profileId: string, groupId: string, nodeId: string) => Promise<boolean | void>;
  onGlobalOutboundSelected: (nodeId: string, online: boolean) => void;
  onStateChange: (state: UiNodesState) => void;
  onToast: (message: string) => void;
  onLog: (message: string) => void;
}

function copyDelayMap(src: Record<string, string>): Record<string, string> {
  const next: Record<string, string> = {};
  Object.keys(src).forEach((key: string): void => {
    next[key] = src[key];
  });
  return next;
}

function copyLatencyMap(src: Record<string, StructuredLatency>): Record<string, StructuredLatency> {
  const next: Record<string, StructuredLatency> = {};
  Object.keys(src).forEach((key: string): void => {
    next[key] = src[key];
  });
  return next;
}

export class UiNodesController {
  private readonly ports: UiNodesPorts;
  private nodeGroups: NodeGroup[] = [];
  private offlineNodeGroups: NodeGroup[] = [];
  private runtimeGroupsState: RuntimeGroupsState = 'idle';
  private memberTypeMap: Record<string, string> = {};
  private nodeDelayMap: Record<string, string> = {};
  private nodeLatencyMap: Record<string, StructuredLatency> = {};
  private expandedGroupIds: string[] = [];
  private nodesBusy: boolean = false;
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
      memberTypeMap: this.memberTypeMap,
      nodeDelayMap: this.nodeDelayMap,
      nodeLatencyMap: this.nodeLatencyMap,
      expandedGroupIds: this.expandedGroupIds,
      nodesBusy: this.nodesBusy,
      nodesProbeBusy: this.nodesProbeBusy,
      probingGroupId: this.probingGroupId
    };
  }

  private emit(): void {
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
    const nextTypeMap: Record<string, string> = {};
    const visibleOffline: NodeGroup[] = [];
    for (let i = 0; i < parsedGroups.length; i++) {
      const g = parsedGroups[i];
      for (let j = 0; j < g.members.length; j++) {
        const m = g.members[j];
        if (nextTypeMap[m.id] === undefined && m.type.length > 0) {
          nextTypeMap[m.id] = m.type;
        }
      }
      if (caps.globalSelectorInternal && caps.globalSelectorTag.length > 0 && g.id === caps.globalSelectorTag) {
        continue;
      }
      let selectedMember = g.selected;
      const savedNode = savedSelections[g.id];
      if (g.type === 'selector' && savedNode !== undefined &&
        g.members.some((m: GroupMember): boolean => m.id === savedNode)) {
        selectedMember = savedNode;
      }
      visibleOffline.push({
        id: g.id,
        type: g.type,
        selectable: g.selectable,
        selected: selectedMember,
        members: g.members
      });
    }
    this.memberTypeMap = nextTypeMap;
    if (!this.ports.isSessionConnected()) {
      this.syncDefaultExpandedGroups(visibleOffline, this.offlineNodeGroups);
    }
    this.offlineNodeGroups = visibleOffline;
    this.emit();
  }

  clearOfflineGroups(): void {
    this.offlineNodeGroups = [];
    this.memberTypeMap = {};
    this.emit();
  }

  clearRuntime(): void {
    this.nodesOpGen++;
    this.nodeGroups = [];
    this.runtimeGroupsState = 'idle';
    this.nodeDelayMap = {};
    this.nodeLatencyMap = {};
    this.probingGroupId = '';
    this.emit();
  }

  cancelProbe(): void {
    if (this.probingGroupId.length > 0) {
      this.nodesOpGen++;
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
    const anyExpanded = groups.some((g: NodeGroup): boolean => this.expandedGroupIds.indexOf(g.id) >= 0);
    this.expandedGroupIds = anyExpanded ? [] : groups.map((g: NodeGroup): string => g.id);
    this.emit();
  }

  runLoadGroups(): void {
    this.runNodes((): Promise<void> => this.loadGroups());
  }

  runSelectNode(groupId: string, nodeId: string): void {
    this.runNodes((): Promise<void> => this.selectNode(groupId, nodeId));
  }

  runProbeGroup(group: NodeGroup, probeUrl: string): void {
    if (this.nodesProbeBusy || this.nodesBusy) {
      return;
    }
    this.nodesProbeBusy = true;
    this.emit();
    this.probeGroup(group, probeUrl).catch((error: Error): void => {
      const code = error?.message ?? 'core_error';
      this.ports.onToast(describeUserError(code));
    }).finally((): void => {
      this.nodesProbeBusy = false;
      this.emit();
    });
  }

  private runNodes(action: () => Promise<void>): void {
    if (this.nodesBusy || this.nodesProbeBusy) {
      return;
    }
    this.nodesBusy = true;
    this.emit();
    action().catch((error: Error): void => {
      const code = error?.message ?? 'core_error';
      this.ports.onToast(describeUserError(code));
    }).finally((): void => {
      this.nodesBusy = false;
      this.emit();
    });
  }

  async loadGroups(): Promise<void> {
    if (!isControlEnabled(this.ports.coreDescriptor, 'groups') || !this.ports.isSessionConnected()) {
      this.clearRuntime();
      return;
    }
    const gen = ++this.nodesOpGen;
    const previousGroups = this.runtimeGroupsState === 'idle' ? this.offlineNodeGroups : this.nodeGroups;
    this.runtimeGroupsState = 'loading';
    this.emit();
    const collected: NodeGroup[] = [];
    const activeRouting = this.ports.getActiveRouting();
    const internalGlobalTag = activeRouting?.globalSelectorInternal ?
      (activeRouting?.globalSelectorTag ?? '') : '';
    try {
      let offset = 0;
      for (let pageIdx = 0; pageIdx < 16; pageIdx++) {
        const page = await this.ports.client.listGroups(offset, 16);
        if (gen !== this.nodesOpGen || !this.ports.isSessionConnected()) {
          return;
        }
        page.groups.forEach((group: NodeGroup): void => {
          if (internalGlobalTag.length === 0 || group.id !== internalGlobalTag) {
            collected.push(group);
          }
        });
        if (!page.hasMore || page.nextOffset <= offset) {
          break;
        }
        offset = page.nextOffset;
      }
    } catch (error) {
      if (gen === this.nodesOpGen && this.ports.isSessionConnected()) {
        this.runtimeGroupsState = 'error';
        this.emit();
      }
      throw error as Error;
    }
    const nextMap = copyDelayMap(this.nodeDelayMap);
    const nextLatMap = copyLatencyMap(this.nodeLatencyMap);
    collected.forEach((group: NodeGroup): void => {
      group.members.forEach((member: GroupMember): void => {
        if (member.delayMs !== null) {
          nextMap[member.id] = formatProbeDelay(member.delayMs);
          nextLatMap[member.id] = { status: 'ok', delayMs: Math.floor(member.delayMs), errorCode: '' };
        }
      });
    });
    this.nodeDelayMap = nextMap;
    this.nodeLatencyMap = nextLatMap;
    this.syncDefaultExpandedGroups(collected, previousGroups);
    this.nodeGroups = collected;
    this.runtimeGroupsState = 'loaded';
    this.emit();
    this.ports.onLog(`nodes: loaded ${collected.length} group(s)`);
  }

  private matchesReplayIdentity(opId: string, profileRef: string, epoch: string): boolean {
    return this.ports.isSessionConnected() &&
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
    const saved = this.ports.getSavedNodeSelections(profileId);
    const savedGroupIds = Object.keys(saved);
    if (savedGroupIds.length === 0) {
      return;
    }
    const activeRouting = this.ports.getActiveRouting();
    const internalGlobalTag = activeRouting?.globalSelectorInternal ?
      (activeRouting?.globalSelectorTag ?? '') : '';
    let offset = 0;
    let replayed = false;
    for (let pageIdx = 0; pageIdx < 4; pageIdx++) {
      if (!this.matchesReplayIdentity(opId, profileRef, epoch)) {
        return;
      }
      const page = await this.ports.client.listGroups(offset, 16);
      if (!this.matchesReplayIdentity(opId, profileRef, epoch)) {
        return;
      }
      for (let i = 0; i < page.groups.length; i++) {
        const group = page.groups[i];
        if (group.id === policySelector || group.id === internalGlobalTag) {
          continue;
        }
        const targetNode = saved[group.id];
        if (group.type !== 'selector' || targetNode === undefined || group.selected === targetNode) {
          continue;
        }
        const exists = group.members.some((m: GroupMember): boolean => m.id === targetNode);
        if (!exists) {
          continue;
        }
        if (!this.matchesReplayIdentity(opId, profileRef, epoch)) {
          return;
        }
        try {
          await this.ports.client.selectNode(group.id, targetNode);
          replayed = true;
        } catch (_error) {
          // Best-effort replay; ignore transient mismatch.
        }
      }
      if (!page.hasMore || page.nextOffset <= offset) {
        break;
      }
      offset = page.nextOffset;
    }
    if (replayed && this.matchesReplayIdentity(opId, profileRef, epoch)) {
      this.runLoadGroups();
    }
  }

  async selectNode(groupId: string, nodeId: string): Promise<void> {
    if (!isControlEnabled(this.ports.coreDescriptor, 'nodeSelection')) {
      return;
    }
    if (!this.ports.isSessionConnected()) {
      let changed = false;
      const updated: NodeGroup[] = this.offlineNodeGroups.map((g: NodeGroup): NodeGroup => {
        if (g.id !== groupId || !g.selectable) {
          return g;
        }
        const exists = g.members.some((m: GroupMember): boolean => m.id === nodeId);
        if (!exists) {
          return g;
        }
        changed = true;
        return {
          id: g.id,
          type: g.type,
          selectable: g.selectable,
          selected: nodeId,
          members: g.members
        };
      });
      if (!changed) {
        return;
      }
      this.offlineNodeGroups = updated;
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
      const selectedRouting = this.ports.getSelectedRouting();
      if (!selectedRouting?.globalSelectorInternal && groupId === (selectedRouting?.globalSelectorTag ?? '')) {
        this.ports.onGlobalOutboundSelected(nodeId, false);
      }
      this.emit();
      this.ports.onToast(persistedOk ? '已预选节点，连接后生效' : '已预选节点，但偏好保存失败，下次不保留');
      return;
    }
    const runtimeGroup = this.nodeGroups.find((g: NodeGroup): boolean => g.id === groupId);
    if (runtimeGroup === undefined || !runtimeGroup.selectable ||
      !runtimeGroup.members.some((m: GroupMember): boolean => m.id === nodeId)) {
      return;
    }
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
        profileId: this.ports.getRunningProfileId(),
        operationId: this.ports.getOperationId()
      }),
      selectNode: (gId: string, nId: string): Promise<void> => this.ports.client.selectNode(gId, nId),
      persist: (pId: string, gId: string, nId: string): Promise<boolean | void> =>
        this.ports.persistNodeSelection(pId, gId, nId),
      onApplied: async (_captured: OnlineSelectionIdentity, persistedOk: boolean): Promise<void> => {
        if (!capturedRouting?.globalSelectorInternal && groupId === (capturedRouting?.globalSelectorTag ?? '')) {
          this.ports.onGlobalOutboundSelected(nodeId, true);
        }
        await this.loadGroups();
        this.ports.onToast(persistedOk ? '已切换节点' : '已切换节点，但保存失败，重启后不保留');
      }
    });
    if (!persisted && this.ports.isSessionConnected()) {
      await this.loadGroups();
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
      this.ports.onToast('测速 URL 必须为有效的 https:// 地址（不含凭据）');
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
      this.ports.onToast('该策略组暂无可测节点');
      return;
    }
    const gen = ++this.nodesOpGen;
    this.probingGroupId = runtimeGroup.id;
    this.emit();
    try {
      const summary: BatchProbeSummary = await runBatchedProbe({
        nodeIds: nodeIds,
        url: url,
        timeoutMs: 5000,
        probeBatch: (ids: string[], targetUrl: string, timeoutMs: number): Promise<ProbePage> =>
          this.ports.client.probeNodes({ nodeIds: ids, url: targetUrl, timeoutMs: timeoutMs }),
        isCancelled: (): boolean => gen !== this.nodesOpGen || !this.ports.isSessionConnected(),
        onBatch: (batchResults: ProbeNodeResult[]): void => {
          if (gen !== this.nodesOpGen || !this.ports.isSessionConnected()) {
            return;
          }
          const nextDelay = copyDelayMap(this.nodeDelayMap);
          const nextLat = copyLatencyMap(this.nodeLatencyMap);
          for (let i = 0; i < batchResults.length; i++) {
            const res = batchResults[i];
            nextDelay[res.id] = formatProbeDelay(res.delayMs, res.errorCode);
            nextLat[res.id] = toStructuredLatency(res);
          }
          this.nodeDelayMap = nextDelay;
          this.nodeLatencyMap = nextLat;
          this.emit();
        }
      });
      if (summary.busy) {
        this.ports.onToast(describeUserError('probe_busy'));
        return;
      }
      if (summary.cancelled || gen !== this.nodesOpGen || !this.ports.isSessionConnected()) {
        return;
      }
      let okCount = 0;
      for (let i = 0; i < summary.results.length; i++) {
        if (summary.results[i].ok) {
          okCount++;
        }
      }
      await this.loadGroups();
      this.ports.onToast(`测速完成：${okCount}/${summary.results.length} 可达`);
      this.ports.onLog(`nodes: probe ${okCount}/${summary.results.length} ok`);
    } finally {
      if (this.probingGroupId === group.id) {
        this.probingGroupId = '';
        this.emit();
      }
    }
  }
}
