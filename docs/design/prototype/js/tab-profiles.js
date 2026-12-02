/* ==================== RENDER TAB 3: PROFILES ==================== */
function renderProfilesTab() {
  const hasSub = state.profiles.some(function (p) { return p.kind === "subscription"; });
  const headerActions =
    '<div class="app-bar-actions">' +
      (hasSub ? (
        '<button type="button" class="circle-btn-hit" data-action="update-all-profiles" aria-label="全部更新订阅">' +
          '<span class="circle-btn-inner">' + ICONS.refresh + '</span>' +
        '</button>'
      ) : '') +
      '<button type="button" class="add-capsule-hit" data-action="open-add-profile" aria-label="添加配置">' +
        '<span class="add-capsule-inner">' + ICONS.plus + '<span>添加</span></span>' +
      '</button>' +
    '</div>';

  if (state.profiles.length === 0) {
    return (
      '<header class="app-bar">' +
        '<h1 class="app-title">配置</h1>' +
        headerActions +
      '</header>' +
      '<div class="page-scroll" data-scroll-key="tab-profiles">' +
        '<div class="hm-card empty-box">' +
          '<div class="empty-icon">' + ICONS.profiles + '</div>' +
          '<h2 class="empty-title">暂无配置</h2>' +
          '<p class="empty-desc">添加订阅链接或导入本地配置文件后即可连接</p>' +
          '<button type="button" class="btn-capsule btn-primary" style="max-width:180px;" data-action="open-add-profile">添加配置</button>' +
        '</div>' +
      '</div>'
    );
  }

  const sessionActive = isSessionActive(state.connState);

  const cardsHtml = state.profiles.map(function (p) {
    const isSelected = p.id === state.selectedProfileId;
    const isRunning = sessionActive && p.id === state.runningProfileId;
    const isPendingReconnect = sessionActive && isSelected && p.id !== state.runningProfileId;

    let statusSpan = "";
    if (p.storeStatus === "unreadable") {
      statusSpan = '<span class="profile-state-text" style="color:var(--red);">需重新导入</span>';
    } else if (p.storeStatus === "url_unreadable") {
      statusSpan = '<span class="profile-state-text" style="color:var(--amber);">需修复链接</span>';
    } else if (isRunning) {
      statusSpan = '<span class="profile-state-text" style="color:var(--green);">使用中</span>';
    } else if (isPendingReconnect) {
      statusSpan = '<span class="profile-state-text" style="color:var(--amber);">待重连</span>';
    }

    const metaLine = (p.kind === "local" ? "本地文件 · " : "") + p.nodeCount + " 个节点 · " + p.updatedText + (p.kind === "local" ? "导入" : "更新");

    let quotaHtml = "";
    if (p.quota) {
      const hasLimit = typeof p.quota.totalGB === "number" && p.quota.totalGB > 0;
      const isExceeded = hasLimit && p.quota.usedGB >= p.quota.totalGB;
      const pct = hasLimit ? Math.min(100, Math.max(2, Math.round((p.quota.usedGB / p.quota.totalGB) * 100))) : 0;
      const usageText = hasLimit ? ("已用 " + p.quota.usedGB + " / " + p.quota.totalGB + " GB") : ("已用 " + p.quota.usedGB + " GB");
      const expiryHtml = p.quota.expiry ? ('<span style="color:var(--text-muted);">' + escapeHtml(p.quota.expiry) + ' 到期</span>') : '';
      quotaHtml =
        '<div class="profile-quota-wrap">' +
          '<div class="profile-quota-row tabular">' +
            '<span style="' + (isExceeded ? "color:var(--red);font-weight:500;" : "") + '">' + usageText + '</span>' +
            expiryHtml +
          '</div>' +
          (hasLimit ? '<div class="quota-track"><div class="quota-fill ' + (isExceeded ? "exceeded" : "") + '" style="width:' + pct + '%;"></div></div>' : '') +
        '</div>';
    }

    return (
      '<div class="hm-card profile-card">' +
        '<button type="button" class="profile-select-area" role="radio" aria-checked="' + isSelected + '" data-action="switch-profile" data-profile="' + p.id + '" aria-label="选择配置 ' + escapeHtml(p.name) + '">' +
          '<span class="hm-radio ' + (isSelected ? "checked" : "") + '" aria-hidden="true"></span>' +
          '<span class="profile-mid">' +
            '<span class="profile-line1">' +
              '<span class="profile-name">' + escapeHtml(p.name) + '</span>' +
              statusSpan +
            '</span>' +
            '<span class="profile-line2">' + escapeHtml(metaLine) + '</span>' +
            quotaHtml +
          '</span>' +
        '</button>' +
        '<div class="profile-actions">' +
          (p.kind === "subscription" ? (
            '<button type="button" class="prof-icon-btn" data-action="update-profile" data-profile="' + p.id + '" aria-label="更新 ' + escapeHtml(p.name) + '">' +
              ICONS.refresh +
            '</button>'
          ) : '') +
          '<button type="button" class="prof-icon-btn" data-action="more-profile" data-profile="' + p.id + '" aria-label="' + escapeHtml(p.name) + ' 更多操作">' +
            ICONS.more +
          '</button>' +
        '</div>' +
      '</div>'
    );
  }).join("");

  return (
    '<header class="app-bar">' +
      '<h1 class="app-title">配置</h1>' +
      headerActions +
    '</header>' +
    '<div class="page-scroll" role="radiogroup" aria-label="配置列表" data-scroll-key="tab-profiles">' +
      cardsHtml +
    '</div>'
  );
}
