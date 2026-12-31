// Shared host wiring for the real session and node controllers. No device or network access.
require('./resolve.cjs');
const contract = require('@proxypane/contract');

function makeDescriptor() {
  const core = require('../../config/cores.json').cores.find(entry => entry.id === 'sing-box');
  return {
    familyId: 'sing-box',
    coreId: 'sing-box',
    coreVersion: core.version,
    coreRevision: core.revision,
    bridgeAbiVersion: core.build.abi,
    configDialect: 'sing-box-json',
    linked: true,
    capabilities: contract.ALL_CAPABILITY_KEYS.map((key) => ({ key, support: 'supported', reason: '' }))
  };
}

function makeSnapshot(phase, state, opId, error = 'none', reason = '') {
  return {
    version: 2,
    phase,
    reason,
    session: { state, operationId: opId, error }
  };
}

function makeRouting(tag = 'Proxy', internal = false, directSupported = true) {
  return {
    ruleSupported: true,
    globalSupported: true,
    globalReason: '',
    globalSelectorTag: tag,
    globalSelection: internal ? 'dedicated' : (tag ? 'shared' : 'none'),
    globalCandidates: ['hk-01', 'jp-01'],
    defaultGlobalOutbound: 'hk-01',
    directSupported,
    directReason: directSupported ? '' : 'policy.direct_unsupported',
    dnsStrategySupported: true,
    dnsReason: ''
  };
}

function setupHarness(overrides = {}) {
  const calls = [];
  const persistedNodes = [];
  const persistedPolicies = [];
  const toasts = [];
  const logs = [];
  const unexpectedLogs = [];
  let selectedRef = 'prof-a:r1';
  let currentOpSeq = 0;
  let globalExitRequested = false;

  const client = {
    connected: false,
    connectionStatus: 'disconnected',
    epoch: 'epoch-1',
    isConnected() { return client.connected; },
    getConnectionStatus() { return client.connectionStatus; },
    getCurrentEpoch() { return client.epoch; },
    attachResult: undefined,
    stopErrors: [],
    stopResult: { ended: true, snapshot: makeSnapshot('ending', 'Idle', 'op-1') },
    reloadError: null,
    reloadResult: undefined,
    selectNodeError: null,
    setModeError: null,
    groupsPages: [
      {
        groups: [{
          id: 'Proxy',
          type: 'selector',
          selectable: true,
          selected: 'hk-01',
          members: [
            { id: 'hk-01', type: 'vless', delayMs: 42 },
            { id: 'jp-01', type: 'vless', delayMs: null },
            { id: 'block-out', type: 'block', delayMs: null }
          ]
        }],
        hasMore: false,
        nextOffset: 0
      }
    ],
    probePage: { results: [{ id: 'hk-01', ok: true, delayMs: 38, errorCode: '' }], busy: false },
    async attach(ep, rev) {
      calls.push(['attach', ep, rev]);
      return client.attachResult;
    },
    cancelConnectRetry() {},
    async connectWithRetry(ep, rev, deadline) {
      calls.push(['connectWithRetry', ep, rev, deadline]);
      client.connected = true;
      client.connectionStatus = 'connected';
    },
    async subscribe(args) {
      calls.push(['subscribe', args]);
    },
    async start(op, ref, policy) {
      calls.push(['start', op, ref, policy]);
      const snap = makeSnapshot('session', 'Connected', op);
      if (overrides.authoritativeStart) Object.assign(snap, { profileRef: ref, policy });
      client.connected = true;
      client.connectionStatus = 'connected';
      session.observeStatus('connected');
      // Simulate a legacy initial event. Controlled replacements must confirm the full revision.
      if (session.snapshot().connectBusy || session.snapshot().policyRestarting) snap.profileRef = ref;
      session.observeSnapshot(snap);
      return { ...snap, profileRef: ref };
    },
    async reload(op, ref, policy) {
      calls.push(['reload', op, ref, policy]);
      if (client.reloadError !== null) {
        throw client.reloadError;
      }
      if (client.reloadResult) return client.reloadResult;
      const snap = { ...makeSnapshot('session', 'Connected', op), profileRef: ref, policy };
      session.observeSnapshot(snap);
      return snap;
    },
    async stop(ep, rev) {
      calls.push(['stop', ep, rev]);
      if (client.stopErrors.length > 0) {
        throw client.stopErrors.shift();
      }
      client.connected = false;
      client.connectionStatus = 'service_ended';
      return client.stopResult;
    },
    async listGroups(offset, limit) {
      calls.push(['listGroups', offset, limit]);
      return client.groupsPages[0];
    },
    async selectNode(gId, nId) {
      calls.push(['selectNode', gId, nId]);
      if (client.selectNodeError !== null) {
        throw client.selectNodeError;
      }
      if (overrides.onSelectNode) {
        await overrides.onSelectNode(gId, nId);
      }
      const group = client.groupsPages[0].groups.find(g => g.id === gId);
      if (group) group.selected = nId;
      return makeSnapshot('session', 'Connected', session.getOperationId());
    },
    async setMode(mode) {
      calls.push(['setMode', mode]);
      if (client.setModeError !== null) {
        throw client.setModeError;
      }
    },
    async probeNodes(args) {
      calls.push(['probeNodes', args]);
      return client.probePage;
    }
  };

  let nodesCtrl;
  const session = new contract.UiSessionCoordinator({
    coreDescriptor: makeDescriptor(),
    client,
    getEndpoint: () => '/data/control.sock',
    getRevision: () => overrides.revision ?? 'rev-1',
    getSelectedProfileRef: () => selectedRef,
    startVpnExtension: async (attempt) => {
      calls.push(['startVpnExtension', attempt]);
      if (overrides.startVpnExtension) {
        await overrides.startVpnExtension(attempt, session);
      }
    },
    validateProfilePolicy: async (policy, ref) => {
      calls.push(['validateProfilePolicy', policy, ref]);
      return overrides.validate ? overrides.validate() : (overrides.validateError ?? '');
    },
    persistPolicy: overrides.persistPolicy ?? (async policy => { persistedPolicies.push(policy); }),
    persistNodeSelection: overrides.persistNodeSelection ?? (async (pId, gId, nId) => { persistedNodes.push({ pId, gId, nId }); }),
    generateOperationId: overrides.generateOperationId ?? (() => `op-${++currentOpSeq}`),
    delay: overrides.delay ?? (async () => {}),
    onStateChange: overrides.onStateChange ?? (() => {}),
    onPolicyError: key => toasts.push(contract.tr(key)),
    onShow: (kind, text) => { logs.push(`${kind}:${text}`); },
    onNotificationSync: overrides.onNotificationSync ?? (() => {}),
    onNotificationReconcileStartup: () => { calls.push(['reconcileStartup']); },
    onResetLogs: () => { calls.push(['resetLogs']); },
    onProcessEvent: (attempt, kind, epoch) => {
      if (kind === 'interrupted') unexpectedLogs.push(kind);
      overrides.onProcessEvent?.(attempt, kind, epoch);
    },
    onAutoLogSync: () => {},
    onRoutingRead: state => nodesCtrl?.setRoutingReadState(state),
    onNodesRefresh: (ifEmptyOnly) => {
      nodesCtrl?.runLoadGroups(ifEmptyOnly);
    },
    reflectSelection: (group, node, online) => nodesCtrl.reflectSelection(group, node, online),
    takeOverSelection: overrides.takeOverSelection ?? ((group, preserve) => nodesCtrl?.takeOverSelection(group, preserve)),
    onNodesClear: () => { nodesCtrl?.clearRuntime(); },
    onReplaySavedNodes: (opId, profileId, profileRef, epoch, policySelector) => {
      nodesCtrl?.replaySavedSelections(opId, profileId, profileRef, epoch, policySelector);
    },
    onRequestGlobalExitSheet: () => { globalExitRequested = true; },
    resolveProfileRouting: overrides.resolveProfileRouting,
    loadProfileRouting: overrides.loadProfileRouting,
    isProfileOperationBusy: overrides.isProfileOperationBusy,
    connectDeadlineMs: 1000,
    launchReadiness: overrides.launchReadiness ?? (() => 'ok')
  });

  const savedSelections = overrides.savedSelections ?? {};
  nodesCtrl = new contract.UiNodesController({
    coreDescriptor: makeDescriptor(),
    client,
    isSessionConnected: () => session.isSessionConnected(),
    getSelectedProfileRef: () => selectedRef,
    getSelectedProfileId: () => session.getSelectedProfileId(),
    getRunningProfileId: () => session.getRunningProfileId(),
    getRunningProfileRef: () => session.getRunningProfileRef(),
    getOperationId: () => session.getOperationId(),
    getEpoch: () => session.getEpoch(),
    getSelectedRouting: () => session.getSelectedRouting(),
    canSelectNode: () => session.canSelectNode(),
    isGlobalSelectionBusy: group => session.isGlobalSelectionBusy(group),
    retryRunningRouting: () => session.retryRunningRouting(),
    getActiveRouting: () => session.activeProfileRouting(),
    getSavedNodeSelections: (pId) => savedSelections[pId] ?? {},
    persistNodeSelection: async (pId, gId, nId) => {
      persistedNodes.push({ pId, gId, nId });
      if (overrides.onPersistNode) await overrides.onPersistNode();
    },
    onGlobalOutboundSelected: (nodeId, online) => { session.onGlobalOutboundSelected(nodeId, online); },
    onStateChange: () => {},
    onToast: (msg) => { toasts.push(msg); },
    onLog: (msg) => { logs.push(msg); }
  });

  return {
    session,
    nodesCtrl,
    client,
    calls,
    persistedNodes,
    persistedPolicies,
    toasts,
    logs,
    unexpectedLogs,
    setSelectedRef: (ref) => { selectedRef = ref; },
    wasGlobalExitRequested: () => globalExitRequested
  };
}

module.exports = { makeDescriptor, makeRouting, makeSnapshot, setupHarness };
