/* ==================== RENDER TAB 1: HOME ==================== */
function renderHomeTab() {
  const selProf = getSelectedProfile();
  const runProf = getRunningProfile();
  const displayProf = getDisplayProfile();
  const hasProfiles = state.profiles.length > 0;
  const busy = isTransitionBusy();

  if (!hasProfiles) {
    return (
      '<header class="app-bar">' +
        '<h1 class="app-title">ProxyPane</h1>' +
      '</header>' +
      '<div class="page-scroll" data-scroll-key="tab-home">' +
        '<section class="hm-card home-empty-card" aria-label="开始使用">' +
          '<div class="home-empty-mark" aria-hidden="true">' + ICONS.shieldMark + '</div>' +
          '<h2 class="home-empty-title">尚未添加配置</h2>' +
          '<p class="home-empty-desc">添加 sing-box JSON 订阅链接或导入本地文件后即可连接。本应用不内置节点，配置仅加密保存在本机。</p>' +
          '<div class="home-empty-actions">' +
            '<button type="button" class="btn-capsule btn-primary" data-action="open-add-profile">添加订阅链接</button>' +
            '<button type="button" class="btn-capsule btn-secondary" data-action="import-local-json">从本地文件导入 (.json)</button>' +
          '</div>' +
        '</section>' +
      '</div>'
    );
  }

  const profileMismatch = isSessionActive(state.connState) && selProf && runProf && selProf.id !== runProf.id;

  let alertHtml = "";
  if (profileMismatch) {
    alertHtml =
      '<div class="alert-card amber" role="region" aria-label="配置待生效提示">' +
        '<div class="alert-card-text">已选择「' + escapeHtml(selProf.name) + '」，重连后生效</div>' +
        '<button type="button" class="alert-action-hit" data-action="reconnect-selected" aria-label="立即重连切换配置">' +
          '<span class="alert-action-pill">立即重连</span>' +
        '</button>' +
      '</div>';
  } else if (state.connState === "service_ended") {
    alertHtml =
      '<div class="alert-card red" role="region" aria-label="连接中断提示">' +
        '<div class="alert-card-text">后台连接已被系统停止</div>' +
        '<button type="button" class="alert-action-hit" data-action="open-logs-direct" aria-label="查看运行日志">' +
          '<span class="alert-action-pill">查看日志</span>' +
        '</button>' +
      '</div>';
  }

  let dotClass = "";
  let statusTitle = "未连接";
  let statusSub = selProf ? ("已选 " + escapeHtml(selProf.name)) : "请选择一个配置后开始连接";
  let ctaLabel = selProf ? "连接" : "选择配置";
  let ctaClass = "btn-primary";
  let ctaDisabled = false;

  if (state.connState === "connected") {
    dotClass = "connected";
    statusTitle = "已连接";
    statusSub = '已持续连接 <span class="tabular" data-live="duration">' + formatDuration(state.durationSec) + '</span>';
    ctaLabel = "断开连接";
    ctaClass = "btn-neutral";
  } else if (state.connState === "auth_denied") {
    dotClass = "warn";
    statusTitle = "未开启 VPN 权限";
    statusSub = "系统授权已被拒绝，请重新连接并在弹窗中点击允许";
    ctaLabel = "重新连接";
    ctaClass = "btn-primary";
  } else if (state.connState === "vpn_conflict") {
    dotClass = "warn";
    statusTitle = "已有其他 VPN 运行";
    statusSub = "请先断开其他应用的 VPN 后再试";
    ctaLabel = "重试连接";
    ctaClass = "btn-primary";
  } else if (state.connState === "connecting") {
    dotClass = "busy";
    statusTitle = "正在连接…";
    statusSub = !state.vpnPermissionGranted ? "首次连接请在系统弹窗中点击允许" : "正在建立连接…";
    ctaLabel = "取消连接";
    ctaClass = "btn-neutral";
  } else if (state.connState === "stopping") {
    dotClass = "busy";
    statusTitle = "正在断开…";
    statusSub = "正在恢复系统默认网络…";
    ctaLabel = "正在断开…";
    ctaClass = "btn-neutral";
    ctaDisabled = true;
  } else if (state.connState === "syncing") {
    dotClass = "busy";
    statusTitle = "正在恢复状态…";
    statusSub = "正在同步连接状态，如长时间未恢复可点击停止";
    ctaLabel = "停止连接";
    ctaClass = "btn-neutral";
    ctaDisabled = false;
  } else if (state.connState === "config_error") {
    dotClass = "error";
    statusTitle = "当前配置无法使用";
    statusSub = "配置中包含不支持的参数，请检查或更换配置";
    ctaLabel = "前往配置查看";
    ctaClass = "btn-primary";
  } else if (state.connState === "service_ended") {
    dotClass = "error";
    statusTitle = "连接已中断";
    statusSub = "后台运行被系统停止，点击下方按钮可重新连接";
    ctaLabel = "重新连接";
    ctaClass = "btn-primary";
  }

  let trafficHtml = "";
  if (state.connState === "connected") {
    const downRateDisplay = state.trafficAvailable ? formatRate(state.downRateBytes) : "—";
    const downTotalDisplay = state.trafficAvailable ? formatTotalBytes(state.downTotalBytes) : "—";
    const upRateDisplay = state.trafficAvailable ? formatRate(state.upRateBytes) : "—";
    const upTotalDisplay = state.trafficAvailable ? formatTotalBytes(state.upTotalBytes) : "—";
    trafficHtml =
      '<div class="hm-divider"></div>' +
      '<div class="traffic-strip">' +
        '<div class="traffic-col left">' +
          '<span class="traffic-label">下行</span>' +
          '<span class="traffic-rate tabular" data-live="down-rate">' + downRateDisplay + '</span>' +
          '<span class="traffic-total">本次 <span class="tabular" data-live="down-total">' + downTotalDisplay + '</span></span>' +
        '</div>' +
        '<div class="traffic-v-line"></div>' +
        '<div class="traffic-col right">' +
          '<span class="traffic-label">上行</span>' +
          '<span class="traffic-rate tabular" data-live="up-rate">' + upRateDisplay + '</span>' +
          '<span class="traffic-total">本次 <span class="tabular" data-live="up-total">' + upTotalDisplay + '</span></span>' +
        '</div>' +
      '</div>';
  }

  let routingCardHtml = "";
  if (displayProf) {
    let modeBottomHtml = "";
    if (state.routingMode === "rule") {
      const primaryGroup = getPrimaryGroup();
      const activeNode = primaryGroup ? getSelectedNodeInGroup(primaryGroup) : null;
      if (activeNode) {
        const latColor = latencyColorVar(activeNode.latency);
        modeBottomHtml =
          '<button type="button" class="hm-row" data-action="go-tab" data-tab="nodes" ' + (busy ? "disabled" : "") + ' aria-label="当前节点 ' + escapeHtml(activeNode.name) + '，点击前往节点列表">' +
            '<span class="hm-row-label">当前节点</span>' +
            '<span class="hm-row-right">' +
              '<span class="hm-row-val" style="color:var(--text-primary);font-weight:500;">' + escapeHtml(activeNode.name) + '</span>' +
              '<span class="tabular" style="color:' + latColor + ';font-weight:500;flex-shrink:0;">' + latencyLabel(activeNode.latency) + '</span>' +
              '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
            '</span>' +
          '</button>';
      } else {
        modeBottomHtml =
          '<div class="direct-hint-row">当前配置未定义策略组，将按默认出口路由</div>';
      }
    } else if (state.routingMode === "global") {
      const globalNode = getGlobalExitNode();
      if (globalNode) {
        const latColor = latencyColorVar(globalNode.latency);
        modeBottomHtml =
          '<button type="button" class="hm-row" data-action="open-global-exit" ' + (busy ? "disabled" : "") + ' aria-label="全局节点 ' + escapeHtml(globalNode.name) + '，点击选择全局出口节点">' +
            '<span class="hm-row-label">全局节点</span>' +
            '<span class="hm-row-right">' +
              '<span class="hm-row-val" style="color:var(--accent);font-weight:500;">' + escapeHtml(globalNode.name) + '</span>' +
              '<span class="tabular" style="color:' + latColor + ';font-weight:500;flex-shrink:0;">' + latencyLabel(globalNode.latency) + '</span>' +
              '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
            '</span>' +
          '</button>';
      } else {
        modeBottomHtml =
          '<div class="direct-hint-row">当前配置未包含可用的全局代理节点</div>';
      }
    } else {
      modeBottomHtml =
        '<div class="direct-hint-row">所有网络请求直接连接，不经过代理节点；断开后恢复系统默认网络</div>';
    }

    const globalDisabled = busy || !state.globalSupported;
    routingCardHtml =
      '<section class="hm-card" aria-label="分流方式与节点">' +
        '<div class="seg-wrap">' +
          '<div class="seg-track" role="radiogroup" aria-label="分流方式">' +
            '<button type="button" role="radio" aria-checked="' + (state.routingMode === "rule") + '" class="seg-btn ' + (state.routingMode === "rule" ? "active" : "") + '" data-action="set-mode" data-mode="rule" ' + (busy ? "disabled" : "") + '>规则</button>' +
            '<button type="button" role="radio" aria-checked="' + (state.routingMode === "global") + '" class="seg-btn ' + (state.routingMode === "global" ? "active" : "") + '" data-action="set-mode" data-mode="global" ' + (globalDisabled ? "disabled" : "") + '>全局</button>' +
            '<button type="button" role="radio" aria-checked="' + (state.routingMode === "direct") + '" class="seg-btn ' + (state.routingMode === "direct" ? "active" : "") + '" data-action="set-mode" data-mode="direct" ' + (busy ? "disabled" : "") + '>直连</button>' +
          '</div>' +
        '</div>' +
        '<div class="hm-divider"></div>' +
        modeBottomHtml +
      '</section>';
  }

  let profileCardHtml = "";
  if (hasProfiles && displayProf) {
    profileCardHtml =
      '<section class="hm-card" aria-label="当前配置">' +
        '<button type="button" class="hm-row" data-action="open-switch-profile" ' + (busy ? "disabled" : "") + ' aria-label="当前配置 ' + escapeHtml(displayProf.name) + '，点击快速切换配置">' +
          '<span class="hm-row-label">当前配置</span>' +
          '<span class="hm-row-right">' +
            '<span class="hm-row-val">' + escapeHtml(displayProf.name) + '</span>' +
            '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
          '</span>' +
        '</button>' +
      '</section>';
  }

  return (
    '<header class="app-bar">' +
      '<h1 class="app-title">ProxyPane</h1>' +
    '</header>' +
    '<div class="page-scroll" data-scroll-key="tab-home">' +
      alertHtml +
      '<section class="hm-card" aria-label="连接状态">' +
        '<div class="hero-body">' +
          '<div class="hero-status-head">' +
            '<div class="hero-title-row">' +
              '<span class="status-dot ' + dotClass + '" aria-hidden="true"></span>' +
              '<h2 class="hero-title">' + statusTitle + '</h2>' +
            '</div>' +
            '<p class="hero-subtitle">' + statusSub + '</p>' +
          '</div>' +
          '<button type="button" class="btn-capsule ' + ctaClass + '" data-action="home-cta" ' + (ctaDisabled ? "disabled" : "") + '>' +
            ctaLabel +
          '</button>' +
        '</div>' +
        trafficHtml +
      '</section>' +
      routingCardHtml +
      profileCardHtml +
    '</div>'
  );
}
