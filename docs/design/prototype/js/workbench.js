/* ==================== THEME & FONT HELPERS ==================== */
function applyTheme(val) {
  state.theme = val;
  document.documentElement.setAttribute("data-theme", val);
  document.querySelectorAll("#wb-theme-group .wb-btn").forEach(function (b) {
    b.classList.toggle("active", b.dataset.themeVal === val);
  });
}

function applyFontScale(scale) {
  state.fontScale = scale;
  document.documentElement.classList.toggle("large-font", scale === "large");
  document.querySelectorAll("#wb-font-group .wb-btn").forEach(function (b) {
    b.classList.toggle("active", b.dataset.font === scale);
  });
}

/* ==================== WORKBENCH LISTENERS ==================== */
document.getElementById("wb-view-group").addEventListener("click", function (e) {
  const btn = e.target.closest("[data-view]");
  if (!btn) return;
  state.viewMode = btn.dataset.view;
  document.querySelectorAll("#wb-view-group .wb-btn").forEach(function (b) {
    b.classList.toggle("active", b === btn);
  });
  render();
});

document.getElementById("wb-theme-group").addEventListener("click", function (e) {
  const btn = e.target.closest("[data-theme-val]");
  if (!btn) return;
  state.themePref = btn.dataset.themeVal === "dark" ? "深色" : "浅色";
  applyTheme(btn.dataset.themeVal);
  render();
});

document.getElementById("wb-font-group").addEventListener("click", function (e) {
  const btn = e.target.closest("[data-font]");
  if (!btn) return;
  applyFontScale(btn.dataset.font);
  render();
});

document.getElementById("wb-scenario-group").addEventListener("click", function (e) {
  const btn = e.target.closest("[data-scenario]");
  if (!btn) return;
  clearLifecycleTimer();
  clearAsyncTimers();
  const sc = btn.dataset.scenario;
  document.querySelectorAll("#wb-scenario-group .wb-btn").forEach(function (b) {
    b.classList.toggle("active", b === btn);
  });

  state.sheet = null;
  state.dialog = null;
  state.subPage = null;

  if (sc === "empty") {
    state.profiles = [];
    state.selectedProfileId = null;
    state.runningProfileId = null;
    state.connState = "disconnected";
    state.activeTab = "home";
    render();
    return;
  }

  ensureProfiles();
  if (!state.selectedProfileId) state.selectedProfileId = state.profiles[0].id;

  if (sc === "connected_rule") {
    state.connState = "connected";
    state.vpnPermissionGranted = true;
    state.routingMode = "rule";
    state.runningProfileId = state.selectedProfileId;
    state.durationSec = 868;
  } else if (sc === "connected_global") {
    state.connState = "connected";
    state.vpnPermissionGranted = true;
    state.routingMode = "global";
    state.runningProfileId = state.selectedProfileId;
    state.durationSec = 868;
  } else if (sc === "connected_direct") {
    state.connState = "connected";
    state.vpnPermissionGranted = true;
    state.routingMode = "direct";
    state.runningProfileId = state.selectedProfileId;
    state.durationSec = 868;
  } else if (sc === "disconnected") {
    state.connState = "disconnected";
    state.runningProfileId = null;
  } else if (sc === "auth_denied") {
    state.connState = "auth_denied";
    state.vpnPermissionGranted = false;
    state.runningProfileId = null;
    state.activeTab = "home";
  } else if (sc === "vpn_conflict") {
    state.connState = "vpn_conflict";
    state.runningProfileId = null;
    state.activeTab = "home";
  } else if (sc === "connecting") {
    state.connState = "connecting";
    state.vpnPermissionGranted = false;
    state.runningProfileId = state.selectedProfileId;
    state.activeTab = "home";
  } else if (sc === "stopping") {
    state.connState = "stopping";
    state.runningProfileId = state.selectedProfileId;
    state.activeTab = "home";
  } else if (sc === "syncing") {
    state.connState = "syncing";
    state.runningProfileId = state.selectedProfileId;
    state.activeTab = "home";
  } else if (sc === "config_error") {
    state.connState = "config_error";
    state.runningProfileId = null;
    state.activeTab = "home";
  } else if (sc === "service_ended") {
    state.connState = "service_ended";
    state.runningProfileId = null;
    state.activeTab = "home";
  }
  render();
});

// External OS Consent & Fault Simulation Controls (outside phone frame)
document.getElementById("wb-sim-auth-allow").addEventListener("click", function () {
  ensureProfiles();
  clearLifecycleTimer();
  clearAsyncTimers();
  state.vpnPermissionGranted = true;
  state.activeTab = "home";
  state.subPage = null;
  state.sheet = null;
  state.connState = "connecting";
  state.runningProfileId = state.selectedProfileId || state.profiles[0].id;
  render();
  lifecycleTimer = setTimeout(function () {
    state.connState = "connected";
    state.durationSec = 1;
    render();
  }, 600);
});

document.getElementById("wb-sim-auth-deny").addEventListener("click", function () {
  ensureProfiles();
  clearLifecycleTimer();
  clearAsyncTimers();
  state.vpnPermissionGranted = false;
  state.activeTab = "home";
  state.subPage = null;
  state.sheet = null;
  state.connState = "auth_denied";
  state.runningProfileId = null;
  render();
});

document.getElementById("wb-sim-err-format").addEventListener("click", function () {
  ensureProfiles();
  state.activeTab = "profiles";
  state.subPage = null;
  state.sheet = {
    type: "add_profile",
    draftUrl: "https://demo.example.com/sub/clash.yaml",
    errorMsg: "不支持 Clash (YAML) 格式，请导入 sing-box JSON 格式的订阅或配置文件"
  };
  showToast("不支持该配置格式");
});

document.getElementById("wb-sim-err-net").addEventListener("click", function () {
  ensureProfiles();
  state.activeTab = "profiles";
  state.subPage = null;
  state.sheet = null;
  const sub = state.profiles.find(function (p) { return p.kind === "subscription"; });
  if (sub) {
    sub.status = "refresh_failed";
    sub.hasBackup = true;
  }
  showToast("更新失败，已保留原配置");
});

document.getElementById("wb-sim-traffic-unavail").addEventListener("click", function () {
  ensureProfiles();
  clearLifecycleTimer();
  state.trafficAvailable = !state.trafficAvailable;
  if (state.connState !== "connected") {
    state.connState = "connected";
    state.vpnPermissionGranted = true;
    state.runningProfileId = state.selectedProfileId || state.profiles[0].id;
    state.durationSec = 868;
  }
  state.activeTab = "home";
  state.subPage = null;
  state.sheet = null;
  render();
});

document.getElementById("wb-quick-pills").addEventListener("click", function (e) {
  const btn = e.target.closest("[data-jump]");
  if (!btn) return;
  const j = btn.dataset.jump;
  state.dialog = null;
  if (j === "add_profile") {
    state.activeTab = "profiles";
    state.subPage = null;
    state.sheet = { type: "add_profile" };
  } else if (j === "global_exit") {
    ensureProfiles();
    state.activeTab = "home";
    state.routingMode = "global";
    state.subPage = null;
    state.sheet = { type: "global_exit" };
  } else if (j === "logs") {
    state.activeTab = "settings";
    state.sheet = null;
    state.subPage = "logs";
  } else if (j === "about") {
    state.activeTab = "settings";
    state.sheet = null;
    state.subPage = "about";
  }
  render();
});
