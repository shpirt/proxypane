/* ==================== PHONE FRAME COMPOSER ==================== */
function renderPhoneScreen(tabId, isPrimaryFrame) {
  let tabBody = "";
  if (tabId === "home") tabBody = renderHomeTab();
  else if (tabId === "nodes") tabBody = renderNodesTab();
  else if (tabId === "profiles") tabBody = renderProfilesTab();
  else tabBody = renderSettingsTab();

  const vpnBadge = state.connState === "connected" ? '<span class="sb-vpn">VPN</span>' : '';

  const tabs = [
    { id: "home", label: "首页", icon: ICONS.home },
    { id: "nodes", label: "节点", icon: ICONS.nodes },
    { id: "profiles", label: "配置", icon: ICONS.profiles },
    { id: "settings", label: "设置", icon: ICONS.settings }
  ];

  const subPageEnter = isPrimaryFrame && state.subPage && state.subPage !== lastSubPageRendered;
  const sheetEnter = isPrimaryFrame && state.sheet && state.sheet.type !== lastSheetRendered;

  const overlaysHtml = isPrimaryFrame ? (
    renderSubPage(subPageEnter) +
    renderSheet(sheetEnter) +
    renderDialog() +
    (state.toastMsg ? '<div class="toast" role="status" aria-live="polite">' + escapeHtml(state.toastMsg) + '</div>' : '')
  ) : '';

  return (
    '<div class="phone-frame" data-frame-tab="' + tabId + '">' +
      '<div class="phone-screen">' +
        '<div class="status-bar">' +
          '<span class="sb-time tabular">09:41</span>' +
          '<span class="sb-camera-hole" aria-hidden="true"></span>' +
          '<span class="sb-right">' +
            vpnBadge +
            '<span class="sb-net">5G</span>' +
            ICONS.signal +
            ICONS.battery +
          '</span>' +
        '</div>' +
        tabBody +
        '<nav class="bottom-nav-wrap" aria-label="底部导航">' +
          '<div class="tab-bar" role="tablist" aria-label="主界面标签">' +
            tabs.map(function (t) {
              const isAct = t.id === tabId;
              return (
                '<button type="button" role="tab" aria-selected="' + isAct + '" class="tab-btn ' + (isAct ? "active" : "") + '" data-action="go-tab" data-tab="' + t.id + '">' +
                  t.icon +
                  '<span>' + t.label + '</span>' +
                '</button>'
              );
            }).join("") +
          '</div>' +
          '<div class="gesture-pill" aria-hidden="true"></div>' +
        '</nav>' +
        overlaysHtml +
      '</div>' +
    '</div>'
  );
}

/* ==================== MAIN RENDER WITH SCROLL PRESERVATION ==================== */
function render() {
  const stage = document.getElementById("stage");

  // Save scrollTop of any scrollable container before re-rendering
  const savedScroll = {};
  stage.querySelectorAll("[data-scroll-key]").forEach(function (el) {
    savedScroll[el.dataset.scrollKey] = el.scrollTop;
  });

  if (state.viewMode === "single") {
    stage.innerHTML = renderPhoneScreen(state.activeTab, true);
  } else {
    const order = [
      { id: "home", title: "1 · 首页" },
      { id: "nodes", title: "2 · 节点" },
      { id: "profiles", title: "3 · 配置" },
      { id: "settings", title: "4 · 设置" }
    ];
    stage.innerHTML =
      '<div class="overview-grid">' +
        order.map(function (item) {
          return (
            '<div class="phone-col">' +
              '<div class="overview-caption">' +
                '<span>' + item.title + '</span>' +
                '<button type="button" class="overview-focus-btn" data-action="focus-tab" data-tab="' + item.id + '">单屏交互</button>' +
              '</div>' +
              renderPhoneScreen(item.id, item.id === state.activeTab) +
            '</div>'
          );
        }).join("") +
      '</div>';
  }

  // Restore scrollTop
  stage.querySelectorAll("[data-scroll-key]").forEach(function (el) {
    const key = el.dataset.scrollKey;
    if (Object.prototype.hasOwnProperty.call(savedScroll, key)) {
      el.scrollTop = savedScroll[key];
    }
  });

  lastSubPageRendered = state.subPage;
  lastSheetRendered = state.sheet ? state.sheet.type : null;
  syncWorkbenchButtons();
}

/* ==================== IN-APP DELEGATED INTERACTIONS ==================== */
document.getElementById("stage").addEventListener("click", function (e) {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const act = el.dataset.action;

  if (state.viewMode === "overview" && act !== "focus-tab") {
    const frame = el.closest("[data-frame-tab]");
    if (frame && frame.dataset.frameTab && frame.dataset.frameTab !== state.activeTab) {
      state.activeTab = frame.dataset.frameTab;
    }
  }

  if (act === "close-sheet-backdrop") {
    if (e.target === el) {
      state.sheet = null;
      render();
    }
    return;
  }

  if (act === "close-dialog-backdrop") {
    if (e.target === el) {
      state.dialog = null;
      render();
    }
    return;
  }

  if (act === "close-sheet") {
    state.sheet = null;
    render();
    return;
  }

  if (act === "cancel-dialog") {
    const fn = state.dialog && state.dialog.onCancel;
    state.dialog = null;
    if (fn) fn();
    render();
    return;
  }

  if (act === "confirm-dialog") {
    const fn = state.dialog && state.dialog.onConfirm;
    state.dialog = null;
    if (fn) fn();
    render();
    return;
  }

  if (act === "focus-tab") {
    state.viewMode = "single";
    state.activeTab = el.dataset.tab;
    document.querySelectorAll("#wb-view-group .wb-btn").forEach(function (b) {
      b.classList.toggle("active", b.dataset.view === "single");
    });
    render();
    return;
  }

  if (act === "go-tab") {
    state.activeTab = el.dataset.tab;
    state.subPage = null;
    state.sheet = null;
    render();
    return;
  }

  if (act === "go-add-profile") {
    state.activeTab = "profiles";
    state.subPage = null;
    state.sheet = { type: "add_profile" };
    render();
    return;
  }

  if (act === "home-cta") {
    const selProf = getSelectedProfile();
    if (!selProf) {
      state.sheet = state.profiles.length > 0 ? { type: "switch_profile" } : { type: "add_profile" };
      render();
      return;
    }
    if (state.connState === "config_error") {
      state.activeTab = "profiles";
      render();
      return;
    }
    if (state.connState === "connected" || state.connState === "syncing") {
      clearLifecycleTimer();
      clearAsyncTimers();
      state.connState = "stopping";
      render();
      lifecycleTimer = setTimeout(function () {
        state.connState = "disconnected";
        state.runningProfileId = null;
        state.durationSec = 0;
        render();
      }, 550);
      return;
    }
    if (state.connState === "connecting") {
      clearLifecycleTimer();
      clearAsyncTimers();
      state.connState = "disconnected";
      state.runningProfileId = null;
      render();
      return;
    }
    if (state.connState === "auth_denied" || !state.vpnPermissionGranted) {
      clearLifecycleTimer();
      state.connState = "connecting";
      state.runningProfileId = selProf.id;
      render();
      return;
    }
    clearLifecycleTimer();
    state.connState = "connecting";
    state.runningProfileId = selProf.id;
    render();
    lifecycleTimer = setTimeout(function () {
      state.connState = "connected";
      state.durationSec = 1;
      render();
    }, 650);
    return;
  }

  if (act === "reconnect-selected") {
    if (state.selectedProfileId) {
      switchProfileAndReconnect(state.selectedProfileId);
    }
    return;
  }

  if (act === "open-logs-direct") {
    state.activeTab = "settings";
    state.subPage = "logs";
    render();
    return;
  }

  if (act === "set-mode") {
    if (isTransitionBusy()) return;
    state.routingMode = el.dataset.mode;
    render();
    return;
  }

  if (act === "open-global-exit") {
    if (isTransitionBusy()) return;
    state.sheet = { type: "global_exit" };
    render();
    return;
  }

  if (act === "open-switch-profile") {
    if (isTransitionBusy()) return;
    state.sheet = { type: "switch_profile" };
    render();
    return;
  }

  if (act === "pick-global-exit") {
    state.globalExitId = el.dataset.node;
    state.sheet = null;
    render();
    return;
  }

  if (act === "toggle-node-search") {
    state.nodeSearchOpen = !state.nodeSearchOpen;
    if (!state.nodeSearchOpen) state.nodeSearchQuery = "";
    render();
    if (state.nodeSearchOpen) {
      const inp = document.querySelector('[data-input="node-search"]');
      if (inp) inp.focus();
    }
    return;
  }

  if (act === "clear-node-search") {
    state.nodeSearchQuery = "";
    render();
    const inp = document.querySelector('[data-input="node-search"]');
    if (inp) inp.focus();
    return;
  }

  if (act === "open-node-sort") {
    state.sheet = { type: "node_sort" };
    render();
    return;
  }

  if (act === "set-node-sort") {
    state.nodeSortMode = el.dataset.sort;
    state.sheet = null;
    render();
    return;
  }

  if (act === "set-node-layout") {
    state.nodeLayout = el.dataset.layout;
    state.sheet = null;
    render();
    return;
  }

  if (act === "toggle-all-groups") {
    const anyExpanded = state.groups.some(function (g) { return g.expanded; });
    state.groups.forEach(function (g) { g.expanded = !anyExpanded; });
    render();
    return;
  }

  if (act === "toggle-group") {
    const g = state.groups.find(function (x) { return x.id === el.dataset.group; });
    if (g) g.expanded = !g.expanded;
    render();
    return;
  }

  if (act === "probe-group") {
    if (state.connState !== "connected") {
      showToast("连接后可测延迟");
      return;
    }
    if (state.probingGroupId !== null) {
      showToast("测速正在进行中");
      return;
    }
    const gid = el.dataset.group;
    const g = state.groups.find(function (x) { return x.id === gid; });
    if (!g) return;
    state.probingGroupId = gid;
    render();
    probeTimer = setTimeout(function () {
      probeTimer = null;
      g.nodes.forEach(function (n) {
        if (n.probeable === false) return;
        n.latency = Math.random() < 0.08 ? -1 : (26 + Math.floor(Math.random() * 135));
      });
      state.probingGroupId = null;
      render();
    }, 550);
    return;
  }

  if (act === "select-node") {
    const g = state.groups.find(function (x) { return x.id === el.dataset.group; });
    if (g && g.selectable !== false) g.selectedId = el.dataset.node;
    render();
    return;
  }

  if (act === "update-all-profiles") {
    const doUpdateAll = function () {
      state.profiles.forEach(function (p) {
        if (p.kind === "subscription") {
          p.updatedText = "刚刚";
          p.status = "ok";
        }
      });
      showToast("订阅已更新");
    };
    if (isSessionActive(state.connState)) {
      state.dialog = {
        title: "更新订阅需先断开连接",
        body: "当前正在运行 VPN，更新全部订阅需要先断开当前连接。",
        cancelText: "取消",
        confirmText: "断开并更新",
        danger: false,
        onConfirm: function () {
          disconnectThen(doUpdateAll);
        }
      };
      render();
      return;
    }
    doUpdateAll();
    return;
  }

  if (act === "open-add-profile") {
    state.sheet = { type: "add_profile" };
    render();
    return;
  }

  if (act === "paste-sub-url") {
    const urlInput = document.getElementById("sub-url-input");
    const nameInput = document.getElementById("sub-name-input");
    if (state.sheet && state.sheet.type === "add_profile") {
      state.sheet.draftUrl = "https://demo.example.com/sub/new.json";
      state.sheet.draftName = nameInput ? nameInput.value : "";
      state.sheet.errorMsg = null;
    }
    if (urlInput) urlInput.value = "https://demo.example.com/sub/new.json";
    showToast("已粘贴");
    return;
  }

  if (act === "submit-add-sub") {
    const urlEl = document.getElementById("sub-url-input");
    const nameEl = document.getElementById("sub-name-input");
    const rawUrl = urlEl ? urlEl.value.trim() : "";
    const rawName = nameEl ? nameEl.value.trim() : "";

    if (!rawUrl || rawUrl.indexOf("https://") !== 0) {
      state.sheet = {
        type: "add_profile",
        draftUrl: rawUrl,
        draftName: rawName,
        errorMsg: "请输入以 https:// 开头的订阅链接"
      };
      render();
      return;
    }
    if (/\.ya?ml(\?|$)/i.test(rawUrl)) {
      state.sheet = {
        type: "add_profile",
        draftUrl: rawUrl,
        draftName: rawName,
        errorMsg: "不支持 Clash (YAML) 格式，请导入 sing-box JSON 格式的订阅链接"
      };
      render();
      return;
    }

    const newId = "prof-" + Date.now();
    const newProf = {
      id: newId,
      name: rawName || "示例订阅",
      kind: "subscription",
      url: rawUrl,
      updatedText: "刚刚",
      nodeCount: 20,
      quota: null,
      hasBackup: false,
      status: "ok",
      skippedHint: false
    };
    state.sheet = null;

    if (isSessionActive(state.connState)) {
      state.dialog = {
        title: "添加订阅需先断开连接",
        body: "当前正在运行 VPN，拉取并校验新订阅需要先断开当前连接。",
        cancelText: "取消",
        confirmText: "断开并添加",
        danger: false,
        onConfirm: function () {
          disconnectThen(function () {
            state.profiles.unshift(newProf);
            state.selectedProfileId = newId;
            showToast("已添加订阅");
          });
        }
      };
    } else {
      state.profiles.unshift(newProf);
      state.selectedProfileId = newId;
      if (state.connState === "config_error") state.connState = "disconnected";
    }
    render();
    return;
  }

  if (act === "import-local-json") {
    const newId = "prof-" + Date.now();
    const newProf = {
      id: newId,
      name: "本地配置",
      kind: "local",
      url: "",
      updatedText: "刚刚",
      nodeCount: 12,
      quota: null,
      hasBackup: false,
      status: "ok",
      skippedHint: false
    };
    state.profiles.unshift(newProf);
    state.sheet = null;

    if (isSessionActive(state.connState)) {
      state.selectedProfileId = newId;
      state.dialog = {
        title: "已导入本地配置",
        body: "是否立即断开当前连接并切换到「" + newProf.name + "」？",
        cancelText: "稍后重连",
        confirmText: "立即重连",
        danger: false,
        onConfirm: function () {
          switchProfileAndReconnect(newId);
        }
      };
    } else {
      state.selectedProfileId = newId;
      if (state.connState === "config_error") state.connState = "disconnected";
    }
    render();
    return;
  }

  if (act === "switch-profile" || act === "pick-profile-quick") {
    const pid = el.dataset.profile;
    const target = state.profiles.find(function (p) { return p.id === pid; });
    if (!target) return;
    if (act === "pick-profile-quick") {
      state.sheet = null;
    }

    if (isSessionActive(state.connState)) {
      state.selectedProfileId = pid;
      if (pid === state.runningProfileId) {
        render();
        return;
      }
      const runProf = getRunningProfile();
      state.dialog = {
        title: "切换配置",
        body: "当前正在使用「" + (runProf ? runProf.name : "当前配置") + "」，切换到「" + target.name + "」需要重新连接。",
        cancelText: "稍后重连",
        confirmText: "立即重连",
        danger: false,
        onConfirm: function () {
          switchProfileAndReconnect(pid);
        }
      };
      render();
    } else {
      state.selectedProfileId = pid;
      if (state.connState === "config_error") state.connState = "disconnected";
      render();
    }
    return;
  }

  if (act === "update-profile") {
    const pid = el.dataset.profile;
    const doUpdateOne = function () {
      const p = state.profiles.find(function (x) { return x.id === pid; });
      if (p) {
        p.updatedText = "刚刚";
        p.status = "ok";
      }
      showToast("订阅已更新");
    };
    if (isSessionActive(state.connState)) {
      state.dialog = {
        title: "更新订阅需先断开连接",
        body: "当前正在运行 VPN，更新订阅需要先断开当前连接。",
        cancelText: "取消",
        confirmText: "断开并更新",
        danger: false,
        onConfirm: function () {
          disconnectThen(doUpdateOne);
        }
      };
      render();
      return;
    }
    doUpdateOne();
    return;
  }

  if (act === "more-profile") {
    state.sheet = { type: "more_profile", profileId: el.dataset.profile };
    render();
    return;
  }

  if (act === "open-edit-profile") {
    state.sheet = { type: "edit_profile", profileId: el.dataset.profile };
    render();
    return;
  }

  if (act === "paste-edit-url") {
    const urlInput = document.getElementById("edit-prof-url");
    const nameInput = document.getElementById("edit-prof-name");
    if (state.sheet && state.sheet.type === "edit_profile") {
      state.sheet.draftUrl = "https://demo.example.com/sub/updated.json";
      state.sheet.draftName = nameInput ? nameInput.value : "";
      state.sheet.errorMsg = null;
    }
    if (urlInput) urlInput.value = "https://demo.example.com/sub/updated.json";
    showToast("已粘贴");
    return;
  }

  if (act === "save-edit-profile") {
    const p = state.profiles.find(function (x) { return x.id === el.dataset.profile; });
    const nEl = document.getElementById("edit-prof-name");
    const uEl = document.getElementById("edit-prof-url");
    const rawName = nEl ? nEl.value.trim() : "";
    const rawUrl = uEl ? uEl.value.trim() : "";
    if (!p) return;
    if (!rawName || rawName.length > 64) {
      state.sheet = {
        type: "edit_profile",
        profileId: p.id,
        draftName: rawName,
        draftUrl: rawUrl,
        errorMsg: "请输入 1–64 个字符的配置名称"
      };
      render();
      return;
    }
    if (p.kind === "subscription") {
      if (p.storeStatus === "url_unreadable" && !rawUrl) {
        state.sheet = {
          type: "edit_profile",
          profileId: p.id,
          draftName: rawName,
          draftUrl: rawUrl,
          errorMsg: "原订阅链接不可读，请重新输入 https:// 开头的订阅链接"
        };
        render();
        return;
      }
      if (rawUrl) {
        if (rawUrl.indexOf("https://") !== 0 || /[\s#]/.test(rawUrl)) {
          state.sheet = {
            type: "edit_profile",
            profileId: p.id,
            draftName: rawName,
            draftUrl: rawUrl,
            errorMsg: "请输入有效的 https:// 订阅链接"
          };
          render();
          return;
        }
        if (/\.ya?ml(\?|$)/i.test(rawUrl)) {
          state.sheet = {
            type: "edit_profile",
            profileId: p.id,
            draftName: rawName,
            draftUrl: rawUrl,
            errorMsg: "不支持 Clash (YAML) 格式，请导入 sing-box JSON 格式的订阅链接"
          };
          render();
          return;
        }
        p.url = rawUrl;
        const mHost = /^https:\/\/([^/:?#]+)/i.exec(rawUrl);
        if (mHost) p.host = mHost[1].toLowerCase();
        p.storeStatus = "ok";
      }
    }
    p.name = rawName;
    state.sheet = null;
    render();
    return;
  }

  if (act === "reimport-local") {
    const pid = el.dataset.profile;
    const doReimport = function () {
      const p = state.profiles.find(function (x) { return x.id === pid; });
      if (p) {
        p.updatedText = "刚刚";
        p.storeStatus = "ok";
      }
      showToast("本地配置已更新");
    };
    state.sheet = null;
    if (isSessionActive(state.connState)) {
      state.dialog = {
        title: "重新导入需先断开连接",
        body: "当前正在运行 VPN，覆盖重新导入本地配置需要先断开当前连接。",
        cancelText: "取消",
        confirmText: "断开并重导",
        danger: false,
        onConfirm: function () {
          disconnectThen(doReimport);
        }
      };
      render();
      return;
    }
    doReimport();
    return;
  }

  if (act === "open-profile-info") {
    state.sheet = { type: "profile_info", profileId: el.dataset.profile };
    render();
    return;
  }

  if (act === "rollback-profile") {
    const pid = el.dataset.profile;
    const p = state.profiles.find(function (x) { return x.id === pid; });
    if (!p || !p.hasBackup) return;
    const doRollback = function () {
      const target = state.profiles.find(function (x) { return x.id === pid; });
      if (target) {
        target.status = "ok";
        target.updatedText = "已恢复历史版本";
      }
      showToast("已恢复上次可用配置");
    };
    state.sheet = null;
    if (isSessionActive(state.connState)) {
      state.dialog = {
        title: "恢复历史版本需先断开连接",
        body: "当前正在运行 VPN，恢复上次可用配置需要先断开当前连接。",
        cancelText: "取消",
        confirmText: "断开并恢复",
        danger: false,
        onConfirm: function () {
          disconnectThen(doRollback);
        }
      };
      render();
      return;
    }
    doRollback();
    return;
  }

  if (act === "ask-delete-profile") {
    const pid = el.dataset.profile;
    const sessionActive = isSessionActive(state.connState);
    const isRunning = sessionActive && pid === state.runningProfileId;
    state.sheet = null;
    state.dialog = {
      title: "删除配置",
      body: isRunning
        ? "该配置正在使用中，删除后将同时断开当前连接，且不会自动切换到其他配置。"
        : (sessionActive
          ? "当前正在运行 VPN，删除配置需先断开当前连接。确定要断开并删除吗？"
          : "删除后无法恢复该配置记录，确定要删除吗？"),
      cancelText: "取消",
      confirmText: sessionActive ? "断开并删除" : "删除",
      danger: true,
      onConfirm: function () {
        const doDelete = function () {
          state.profiles = state.profiles.filter(function (x) { return x.id !== pid; });
          if (isRunning) {
            state.selectedProfileId = null;
          } else if (state.selectedProfileId === pid) {
            state.selectedProfileId = state.profiles[0] ? state.profiles[0].id : null;
          }
          showToast("配置已删除");
        };
        if (sessionActive) {
          disconnectThen(doDelete);
        } else {
          doDelete();
        }
      }
    };
    render();
    return;
  }

  if (act === "open-dns-sheet") {
    state.sheet = { type: "dns_strategy" };
    render();
    return;
  }

  if (act === "set-dns") {
    if (isTransitionBusy()) return;
    const changed = el.dataset.val !== state.dnsStrategy;
    state.dnsStrategy = el.dataset.val;
    state.sheet = null;
    if (changed && state.connState === "connected") {
      reconnectPolicy();
    } else {
      render();
    }
    return;
  }

  if (act === "open-probe-url-sheet") {
    state.sheet = { type: "probe_url" };
    render();
    return;
  }

  if (act === "pick-probe-preset") {
    state.probeUrl = el.dataset.url;
    state.sheet = null;
    render();
    return;
  }

  if (act === "save-probe-url") {
    const uEl = document.getElementById("probe-url-input");
    const rawUrl = uEl ? uEl.value.trim() : "";
    if (!rawUrl || rawUrl.indexOf("https://") !== 0 || /[\s#@\u0000-\u001f\u007f]/.test(rawUrl)) {
      state.sheet = {
        type: "probe_url",
        draftUrl: rawUrl,
        errorMsg: "请输入有效的 https:// 测速地址（不能包含空格、# 或 @）"
      };
      render();
      return;
    }
    state.probeUrl = rawUrl;
    state.sheet = null;
    render();
    return;
  }

  if (act === "open-theme-sheet") {
    state.sheet = { type: "theme" };
    render();
    return;
  }

  if (act === "set-theme-pref") {
    state.themePref = el.dataset.val;
    if (state.themePref === "深色") {
      applyTheme("dark");
    } else if (state.themePref === "浅色") {
      applyTheme("light");
    } else {
      const sysDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
      applyTheme(sysDark ? "dark" : "light");
    }
    state.sheet = null;
    render();
    return;
  }

  if (act === "open-notify-sheet") {
    state.sheet = { type: "notify" };
    render();
    return;
  }

  if (act === "toggle-notify") {
    state.notifyEnabled = !state.notifyEnabled;
    state.sheet = null;
    showToast(state.notifyEnabled ? "已开启通知权限" : "已在系统设置中关闭通知");
    return;
  }

  if (act === "open-subpage") {
    state.subPage = el.dataset.subpage;
    render();
    return;
  }

  if (act === "close-subpage") {
    clearAsyncTimers();
    state.subPage = null;
    render();
    return;
  }

  if (act === "copy-diag") {
    showToast("已复制诊断信息");
    return;
  }

  if (act === "toggle-log-refresh") {
    state.logAutoRefresh = !state.logAutoRefresh;
    render();
    return;
  }

  if (act === "refresh-logs") {
    if (state.connState === "connected") {
      state.logs.push("[09:41:12] INFO  手动拉取日志完成（当前运行正常）");
    }
    render();
    return;
  }

  if (act === "clear-logs") {
    state.logs = [];
    render();
    return;
  }

  if (act === "toggle-tech-info") {
    state.techInfoExpanded = !state.techInfoExpanded;
    render();
    return;
  }
});

document.getElementById("stage").addEventListener("compositionstart", function (e) {
  if (e.target.dataset.input === "node-search") {
    nodeSearchComposing = true;
  }
});

document.getElementById("stage").addEventListener("compositionend", function (e) {
  if (e.target.dataset.input === "node-search") {
    nodeSearchComposing = false;
    state.nodeSearchQuery = e.target.value;
    render();
    const inp = document.querySelector('[data-input="node-search"]');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }
});

document.getElementById("stage").addEventListener("input", function (e) {
  if (e.target.dataset.input === "node-search") {
    if (nodeSearchComposing) return;
    state.nodeSearchQuery = e.target.value;
    render();
    const inp = document.querySelector('[data-input="node-search"]');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }
});

/* ==================== 1-HZ IN-PLACE LIVE METRICS (NEVER CALLS render()) ==================== */
setInterval(function () {
  if (state.connState !== "connected") return;

  state.durationSec += 1;
  const durText = formatDuration(state.durationSec);
  document.querySelectorAll('[data-live="duration"]').forEach(function (el) {
    el.textContent = durText;
  });

  if (!state.trafficAvailable) {
    document.querySelectorAll('[data-live="down-rate"], [data-live="down-total"], [data-live="up-rate"], [data-live="up-total"]').forEach(function (el) {
      el.textContent = "—";
    });
    return;
  }

  state.downRateBytes = 1450000 + Math.floor(Math.random() * 1950000);
  state.upRateBytes = 180000 + Math.floor(Math.random() * 320000);
  state.downTotalBytes += state.downRateBytes;
  state.upTotalBytes += state.upRateBytes;

  const downRateText = formatRate(state.downRateBytes);
  const downTotalText = formatTotalBytes(state.downTotalBytes);
  const upRateText = formatRate(state.upRateBytes);
  const upTotalText = formatTotalBytes(state.upTotalBytes);

  document.querySelectorAll('[data-live="down-rate"]').forEach(function (el) {
    el.textContent = downRateText;
  });
  document.querySelectorAll('[data-live="down-total"]').forEach(function (el) {
    el.textContent = downTotalText;
  });
  document.querySelectorAll('[data-live="up-rate"]').forEach(function (el) {
    el.textContent = upRateText;
  });
  document.querySelectorAll('[data-live="up-total"]').forEach(function (el) {
    el.textContent = upTotalText;
  });
}, 1000);

applyTheme("light");
render();
