/* Shared prototype state, placeholder data, and helpers */
function createDefaultProfiles() {
  return [
    {
      id: "prof-a",
      name: "示例订阅 A",
      kind: "subscription",
      host: "demo.example.com",
      url: "https://demo.example.com/sub/main.json",
      updatedText: "2小时前",
      nodeCount: 36,
      appScope: "全部应用",
      quota: { usedGB: 42.6, totalGB: 200, expiry: "2027-06-30" },
      hasBackup: true,
      status: "ok",
      storeStatus: "ok",
      skippedHint: false
    },
    {
      id: "prof-b",
      name: "示例订阅 B",
      kind: "subscription",
      host: "demo.example.com",
      url: "https://demo.example.com/sub/lite.json",
      updatedText: "昨天",
      nodeCount: 18,
      appScope: "全部应用",
      quota: null,
      hasBackup: false,
      status: "ok",
      storeStatus: "ok",
      skippedHint: false
    },
    {
      id: "prof-c",
      name: "示例订阅 C",
      kind: "subscription",
      host: "demo.example.com",
      url: "https://demo.example.com/sub/backup.json",
      updatedText: "3天前",
      nodeCount: 14,
      appScope: "全部应用",
      quota: { usedGB: 102.4, totalGB: 100, expiry: "2026-11-30" },
      hasBackup: true,
      status: "refresh_failed",
      storeStatus: "ok",
      skippedHint: false
    },
    {
      id: "prof-d",
      name: "本地配置",
      kind: "local",
      host: "",
      url: "",
      updatedText: "今天 09:15",
      nodeCount: 12,
      appScope: "仅指定 3 个应用",
      quota: null,
      hasBackup: false,
      status: "ok",
      storeStatus: "ok",
      skippedHint: true
    }
  ];
}

function createDefaultGroups() {
  return [
    {
      id: "select",
      name: "节点选择",
      type: "selector",
      selectable: true,
      expanded: true,
      selectedId: "n-hk-01",
      nodes: [
        { id: "n-hk-01", name: "香港-01", protocol: "VLESS", latency: 38 },
        { id: "n-hk-02", name: "香港-02", protocol: "Hysteria2", latency: 46 },
        { id: "n-jp-02", name: "东京-02", protocol: "Trojan", latency: 76 },
        { id: "n-sg-01", name: "新加坡-01", protocol: "VLESS", latency: 89 },
        { id: "n-us-01", name: "洛杉矶-01", protocol: "Shadowsocks", latency: 174 },
        { id: "n-de-01", name: "法兰克福-01", protocol: "Hysteria2", latency: -1 },
        { id: "n-auto-grp", name: "自动选择", protocol: "策略组", latency: 38 },
        { id: "n-direct", name: "直连", protocol: "直连", latency: null, nonProxy: true, probeable: false }
      ]
    },
    {
      id: "stream",
      name: "流媒体",
      type: "selector",
      selectable: true,
      expanded: false,
      selectedId: "n-sg-01",
      nodes: [
        { id: "n-hk-01", name: "香港-01", protocol: "VLESS", latency: 38 },
        { id: "n-jp-02", name: "东京-02", protocol: "Trojan", latency: 76 },
        { id: "n-sg-01", name: "新加坡-01", protocol: "VLESS", latency: 89 }
      ]
    },
    {
      id: "ai",
      name: "AI 服务",
      type: "selector",
      selectable: true,
      expanded: false,
      selectedId: "n-jp-02",
      nodes: [
        { id: "n-jp-02", name: "东京-02", protocol: "Trojan", latency: 76 },
        { id: "n-sg-01", name: "新加坡-01", protocol: "VLESS", latency: 89 },
        { id: "n-us-01", name: "洛杉矶-01", protocol: "Shadowsocks", latency: 174 }
      ]
    },
    {
      id: "auto",
      name: "自动选择",
      type: "urltest",
      selectable: false,
      expanded: false,
      selectedId: "n-hk-01",
      nodes: [
        { id: "n-hk-01", name: "香港-01", protocol: "VLESS", latency: 38 },
        { id: "n-hk-02", name: "香港-02", protocol: "Hysteria2", latency: 46 },
        { id: "n-jp-02", name: "东京-02", protocol: "Trojan", latency: 76 }
      ]
    }
  ];
}

function createDefaultLogs() {
  return [
    "[09:26:33] INFO  连接已建立，分流方式：规则",
    "[09:26:34] INFO  已接管 IPv4 / IPv6 默认网络路由",
    "[09:26:35] INFO  当前出口节点：香港-01 (VLESS)",
    "[09:38:10] INFO  网络切换已完成平滑重连（订阅地址已脱敏）"
  ];
}

const state = {
  viewMode: "single",
  theme: "light",
  themePref: "跟随系统",
  fontScale: "standard",
  activeTab: "home",
  connState: "connected",
  vpnPermissionGranted: true,
  routingMode: "rule",
  selectedProfileId: "prof-a",
  runningProfileId: "prof-a",
  globalExitId: "n-jp-02",
  durationSec: 868,
  downRateBytes: 2516582,
  upRateBytes: 348160,
  downTotalBytes: 1374389534,
  upTotalBytes: 195035136,
  trafficAvailable: true,
  globalSupported: true,
  profiles: createDefaultProfiles(),
  groups: createDefaultGroups(),
  nodeSearchOpen: false,
  nodeSearchQuery: "",
  nodeSortMode: "default",
  nodeLayout: "grid",
  probingGroupId: null,
  dnsStrategy: "默认（跟随配置）",
  probeUrl: "https://www.gstatic.com/generate_204",
  notifyEnabled: true,
  logAutoRefresh: true,
  logs: createDefaultLogs(),
  techInfoExpanded: false,
  subPage: null,
  sheet: null,
  dialog: null,
  toastMsg: null
};

let lifecycleTimer = null;
let probeTimer = null;
let toastTimer = null;
let lastSubPageRendered = null;
let lastSheetRendered = null;
let nodeSearchComposing = false;

function clearLifecycleTimer() {
  if (lifecycleTimer) {
    clearTimeout(lifecycleTimer);
    lifecycleTimer = null;
  }
}

function clearAsyncTimers() {
  if (probeTimer) {
    clearTimeout(probeTimer);
    probeTimer = null;
  }
  state.probingGroupId = null;
}

function showToast(msg) {
  state.toastMsg = msg;
  if (toastTimer) clearTimeout(toastTimer);
  render();
  toastTimer = setTimeout(function () {
    state.toastMsg = null;
    render();
  }, 2200);
}

function escapeHtml(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDuration(sec) {
  const h = String(Math.floor(sec / 3600)).padStart(2, "0");
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return h + ":" + m + ":" + s;
}

function formatRate(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec <= 0) return "0 B/s";
  if (bytesPerSec >= 1048576) {
    return (bytesPerSec / 1048576).toFixed(1) + " MB/s";
  }
  if (bytesPerSec >= 1024) {
    return Math.round(bytesPerSec / 1024) + " KB/s";
  }
  return Math.round(bytesPerSec) + " B/s";
}

function formatTotalBytes(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes >= 1073741824) {
    return (bytes / 1073741824).toFixed(2) + " GB";
  }
  if (bytes >= 1048576) {
    return Math.round(bytes / 1048576) + " MB";
  }
  if (bytes >= 1024) {
    return Math.round(bytes / 1024) + " KB";
  }
  return Math.round(bytes) + " B";
}

function isSessionActive(st) {
  return st === "connected" || st === "connecting" || st === "stopping" || st === "syncing";
}

function isTransitionBusy() {
  return state.connState === "connecting" || state.connState === "stopping" || state.connState === "syncing";
}

function ensureProfiles() {
  if (state.profiles.length === 0) {
    state.profiles = createDefaultProfiles();
    state.selectedProfileId = "prof-a";
  }
}

function getSelectedProfile() {
  return state.profiles.find(function (p) { return p.id === state.selectedProfileId; }) || null;
}

function getRunningProfile() {
  return state.profiles.find(function (p) { return p.id === state.runningProfileId; }) || null;
}

function getDisplayProfile() {
  if (isSessionActive(state.connState) && getRunningProfile()) {
    return getRunningProfile();
  }
  return getSelectedProfile();
}

function getPrimaryGroup() {
  return state.groups[0] || null;
}

function getSelectedNodeInGroup(g) {
  if (!g || !g.nodes || g.nodes.length === 0) return null;
  return g.nodes.find(function (n) { return n.id === g.selectedId; }) || g.nodes[0];
}

function getAllUniqueNodes() {
  const seen = {};
  const list = [];
  state.groups.forEach(function (g) {
    g.nodes.forEach(function (n) {
      if (!seen[n.id]) {
        seen[n.id] = true;
        list.push(n);
      }
    });
  });
  return list;
}

function getGlobalExitCandidates() {
  return getAllUniqueNodes().filter(function (n) { return !n.nonProxy; });
}

function getGlobalExitNode() {
  const candidates = getGlobalExitCandidates();
  return candidates.find(function (n) { return n.id === state.globalExitId; }) || candidates[0] || null;
}

function latencyColorVar(ms) {
  if (ms == null) return "var(--text-muted)";
  if (ms < 0) return "var(--red)";
  if (ms < 120) return "var(--green)";
  return "var(--amber)";
}

function latencyLabel(ms) {
  if (ms == null) return "—";
  if (ms < 0) return "超时";
  return ms + " ms";
}

function getProbeShortLabel() {
  if (state.probeUrl.indexOf("gstatic.com") !== -1) return "gstatic";
  if (state.probeUrl.indexOf("cloudflare.com") !== -1) return "Cloudflare";
  return "自定义";
}

function syncWorkbenchButtons() {
  const isConnPending = state.connState === "connecting";
  const allowBtn = document.getElementById("wb-sim-auth-allow");
  const denyBtn = document.getElementById("wb-sim-auth-deny");
  const trafficBtn = document.getElementById("wb-sim-traffic-unavail");
  if (allowBtn) allowBtn.classList.toggle("highlight", isConnPending);
  if (denyBtn) denyBtn.classList.toggle("highlight", isConnPending);
  if (trafficBtn) trafficBtn.classList.toggle("highlight", !state.trafficAvailable);
}

function reconnectPolicy() {
  clearLifecycleTimer();
  state.connState = "stopping";
  render();
  lifecycleTimer = setTimeout(function () {
    state.connState = "connecting";
    render();
    lifecycleTimer = setTimeout(function () {
      state.connState = "connected";
      state.durationSec = 1;
      render();
    }, 650);
  }, 450);
}

function disconnectThen(fn) {
  clearLifecycleTimer();
  state.connState = "stopping";
  render();
  lifecycleTimer = setTimeout(function () {
    state.connState = "disconnected";
    state.runningProfileId = null;
    state.durationSec = 0;
    if (fn) fn();
    render();
  }, 450);
}

function switchProfileAndReconnect(targetId) {
  clearLifecycleTimer();
  state.selectedProfileId = targetId;
  state.connState = "stopping";
  render();
  lifecycleTimer = setTimeout(function () {
    state.connState = "connecting";
    state.runningProfileId = targetId;
    render();
    lifecycleTimer = setTimeout(function () {
      state.connState = "connected";
      state.durationSec = 1;
      render();
    }, 650);
  }, 450);
}
