/* ==================== BOTTOM SHEETS ==================== */
function renderSheet(animateEnter) {
  if (!state.sheet) return "";
  const s = state.sheet;
  const animClass = animateEnter ? " anim-enter" : "";

  const closeBtn =
    '<button type="button" class="circle-btn-hit" data-action="close-sheet" aria-label="关闭弹窗">' +
      '<span class="circle-btn-inner">' + ICONS.close + '</span>' +
    '</button>';

  let innerHtml = "";

  if (s.type === "global_exit") {
    const nodes = getGlobalExitCandidates();
    innerHtml =
      '<div class="sheet-head"><h3 class="sheet-title">选择全局节点</h3>' + closeBtn + '</div>' +
      '<div class="sheet-list-group">' +
        nodes.map(function (n, idx) {
          const isSel = n.id === state.globalExitId;
          return (
            (idx > 0 ? '<div class="hm-divider-inset"></div>' : '') +
            '<button type="button" class="sheet-row" data-action="pick-global-exit" data-node="' + n.id + '">' +
              '<span class="node-left">' +
                '<span class="node-check-slot" aria-hidden="true">' + (isSel ? ICONS.check : '') + '</span>' +
                '<span class="node-title-wrap">' +
                  '<span class="node-name" style="' + (isSel ? "font-weight:600;" : "") + '">' + escapeHtml(n.name) + '</span>' +
                  '<span class="node-proto">' + escapeHtml(n.protocol) + '</span>' +
                '</span>' +
              '</span>' +
              '<span class="node-latency tabular" style="color:' + latencyColorVar(n.latency) + ';">' + latencyLabel(n.latency) + '</span>' +
            '</button>'
          );
        }).join("") +
      '</div>';
  } else if (s.type === "switch_profile") {
    const sessionActive = isSessionActive(state.connState);
    innerHtml =
      '<div class="sheet-head"><h3 class="sheet-title">切换配置</h3>' + closeBtn + '</div>' +
      '<div class="sheet-list-group">' +
        state.profiles.map(function (p, idx) {
          const isSel = p.id === state.selectedProfileId;
          const isRunning = sessionActive && p.id === state.runningProfileId;
          const isPending = sessionActive && isSel && p.id !== state.runningProfileId;
          const statusNote = isRunning
            ? ' <span style="color:var(--green);font-size:calc(12px * var(--fs-scale));font-weight:500;">使用中</span>'
            : (isPending ? ' <span style="color:var(--amber);font-size:calc(12px * var(--fs-scale));font-weight:500;">待重连</span>' : '');
          const metaLine = (p.kind === "local" ? "本地文件 · " : "") + p.nodeCount + " 个节点 · " + p.updatedText + (p.kind === "local" ? "导入" : "更新");
          return (
            (idx > 0 ? '<div class="hm-divider-inset"></div>' : '') +
            '<button type="button" class="sheet-row" data-action="pick-profile-quick" data-profile="' + p.id + '">' +
              '<span class="sheet-row-main">' +
                '<span class="sheet-row-title" style="' + (isSel ? "font-weight:600;" : "") + '">' + escapeHtml(p.name) + statusNote + '</span>' +
                '<span class="sheet-row-hint">' + escapeHtml(metaLine) + '</span>' +
              '</span>' +
              '<span class="node-check-slot">' + (isSel ? ICONS.check : '') + '</span>' +
            '</button>'
          );
        }).join("") +
      '</div>' +
      '<button type="button" class="btn-capsule btn-secondary" data-action="go-tab" data-tab="profiles">管理配置</button>';
  } else if (s.type === "node_sort") {
    const layoutOpts = [
      { id: "grid", label: "双列卡片" },
      { id: "list", label: "单列列表" }
    ];
    const opts = [
      { id: "default", label: "默认顺序" },
      { id: "latency_asc", label: "按延迟从低到高" },
      { id: "hide_timeout", label: "隐藏超时" }
    ];
    innerHtml =
      '<div class="sheet-head"><h3 class="sheet-title">排序与视图</h3>' + closeBtn + '</div>' +
      '<div class="form-label" style="margin-bottom:6px;">显示方式</div>' +
      '<div class="sheet-list-group" style="margin-bottom:14px;">' +
        layoutOpts.map(function (lo, idx) {
          const isSel = state.nodeLayout === lo.id;
          return (
            (idx > 0 ? '<div class="hm-divider-inset"></div>' : '') +
            '<button type="button" class="sheet-row" data-action="set-node-layout" data-layout="' + lo.id + '">' +
              '<span class="sheet-row-title">' + lo.label + '</span>' +
              '<span class="node-check-slot">' + (isSel ? ICONS.check : '') + '</span>' +
            '</button>'
          );
        }).join("") +
      '</div>' +
      '<div class="form-label" style="margin-bottom:6px;">排序与筛选</div>' +
      '<div class="sheet-list-group">' +
        opts.map(function (o, idx) {
          const isSel = state.nodeSortMode === o.id;
          return (
            (idx > 0 ? '<div class="hm-divider-inset"></div>' : '') +
            '<button type="button" class="sheet-row" data-action="set-node-sort" data-sort="' + o.id + '">' +
              '<span class="sheet-row-title">' + o.label + '</span>' +
              '<span class="node-check-slot">' + (isSel ? ICONS.check : '') + '</span>' +
            '</button>'
          );
        }).join("") +
      '</div>';
  } else if (s.type === "add_profile") {
    innerHtml =
      '<div class="sheet-head"><h3 class="sheet-title">添加配置</h3>' + closeBtn + '</div>' +
      (s.errorMsg ? '<div class="sheet-error" role="alert">' + escapeHtml(s.errorMsg) + '</div>' : '') +
      '<div class="form-group">' +
        '<label class="form-label" for="sub-url-input">订阅链接</label>' +
        '<div class="input-action-row">' +
          '<div class="input-pill-box">' +
            '<input id="sub-url-input" type="url" placeholder="https://..." value="' + escapeHtml(s.draftUrl || "") + '" />' +
          '</div>' +
          '<button type="button" class="sec-paste-btn" data-action="paste-sub-url" aria-label="安全粘贴剪贴板中的订阅链接" title="HarmonyOS PasteButton 独立安全胶囊控件">' + ICONS.paste + '<span>粘贴</span></button>' +
        '</div>' +
      '</div>' +
      '<div class="form-group">' +
        '<label class="form-label" for="sub-name-input">名称（选填）</label>' +
        '<div class="input-pill-box">' +
          '<input id="sub-name-input" type="text" placeholder="留空则自动识别" value="' + escapeHtml(s.draftName || "") + '" />' +
        '</div>' +
      '</div>' +
      '<button type="button" class="btn-capsule btn-primary" data-action="submit-add-sub">添加订阅</button>' +
      '<div class="or-line">或</div>' +
      '<button type="button" class="btn-capsule btn-secondary" data-action="import-local-json">从本地文件导入 (.json)</button>' +
      '<p class="sheet-footnote">' + (isSessionActive(state.connState) ? '支持 sing-box JSON 格式；连接状态下添加订阅需先断开连接' : '支持 sing-box JSON 格式的订阅链接或配置文件') + '</p>';
  } else if (s.type === "more_profile") {
    const p = state.profiles.find(function (x) { return x.id === s.profileId; });
    if (!p) return "";
    innerHtml =
      '<div class="sheet-head"><h3 class="sheet-title">' + escapeHtml(p.name) + '</h3>' + closeBtn + '</div>' +
      '<div class="sheet-list-group">' +
        (p.kind === "subscription" ? (
          '<button type="button" class="sheet-row" data-action="open-edit-profile" data-profile="' + p.id + '">' +
            '<span class="sheet-row-title">编辑名称与链接</span>' +
            '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
          '</button>'
        ) : (
          '<button type="button" class="sheet-row" data-action="open-edit-profile" data-profile="' + p.id + '">' +
            '<span class="sheet-row-title">重命名</span>' +
            '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
          '</button>' +
          '<div class="hm-divider-inset"></div>' +
          '<button type="button" class="sheet-row" data-action="reimport-local" data-profile="' + p.id + '">' +
            '<span class="sheet-row-title">重新导入本地文件</span>' +
            '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
          '</button>'
        )) +
        '<div class="hm-divider-inset"></div>' +
        '<button type="button" class="sheet-row" data-action="open-profile-info" data-profile="' + p.id + '">' +
          '<span class="sheet-row-title">配置信息</span>' +
          '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
        '</button>' +
        '<div class="hm-divider-inset"></div>' +
        '<button type="button" class="sheet-row" data-action="rollback-profile" data-profile="' + p.id + '" ' + (!p.hasBackup ? "disabled" : "") + '>' +
          '<span class="sheet-row-main">' +
            '<span class="sheet-row-title">恢复上次可用配置</span>' +
            (!p.hasBackup ? '<span class="sheet-row-hint">暂无可恢复的历史版本</span>' : '') +
          '</span>' +
        '</button>' +
        '<div class="hm-divider-inset"></div>' +
        '<button type="button" class="sheet-row" data-action="ask-delete-profile" data-profile="' + p.id + '">' +
          '<span class="sheet-row-title danger">删除配置</span>' +
        '</button>' +
      '</div>';
  } else if (s.type === "edit_profile") {
    const p = state.profiles.find(function (x) { return x.id === s.profileId; });
    if (!p) return "";
    const urlPlaceholder = p.storeStatus === "url_unreadable"
      ? "原链接不可读，请重新输入 https://..."
      : ("留空保持原链接（" + (p.host || "已加密保存") + "）");
    innerHtml =
      '<div class="sheet-head"><h3 class="sheet-title">' + (p.kind === "subscription" ? "编辑名称与链接" : "重命名") + '</h3>' + closeBtn + '</div>' +
      (s.errorMsg ? '<div class="sheet-error" role="alert">' + escapeHtml(s.errorMsg) + '</div>' : '') +
      '<div class="form-group">' +
        '<label class="form-label" for="edit-prof-name">配置名称</label>' +
        '<div class="input-pill-box">' +
          '<input id="edit-prof-name" type="text" maxlength="64" value="' + escapeHtml(s.draftName != null ? s.draftName : p.name) + '" />' +
        '</div>' +
      '</div>' +
      (p.kind === "subscription" ? (
        '<div class="form-group">' +
          '<label class="form-label" for="edit-prof-url">新订阅链接' + (p.storeStatus === "url_unreadable" ? "（必填）" : "（选填）") + '</label>' +
          '<div class="input-action-row">' +
            '<div class="input-pill-box">' +
              '<input id="edit-prof-url" type="url" placeholder="' + escapeHtml(urlPlaceholder) + '" value="' + escapeHtml(s.draftUrl || "") + '" />' +
            '</div>' +
            '<button type="button" class="sec-paste-btn" data-action="paste-edit-url" aria-label="安全粘贴新的订阅链接" title="HarmonyOS PasteButton 独立安全胶囊控件">' + ICONS.paste + '<span>粘贴</span></button>' +
          '</div>' +
        '</div>'
      ) : '') +
      '<button type="button" class="btn-capsule btn-primary" data-action="save-edit-profile" data-profile="' + p.id + '">保存</button>';
  } else if (s.type === "profile_info") {
    const p = state.profiles.find(function (x) { return x.id === s.profileId; });
    if (!p) return "";
    innerHtml =
      '<div class="sheet-head"><h3 class="sheet-title">配置信息</h3>' + closeBtn + '</div>' +
      '<div class="sheet-list-group">' +
        '<div class="info-kv-row"><span class="info-k">名称</span><span class="info-v">' + escapeHtml(p.name) + '</span></div>' +
        '<div class="hm-divider-inset"></div>' +
        '<div class="info-kv-row"><span class="info-k">来源</span><span class="info-v">' + (p.kind === "subscription" ? "订阅链接" : "本地 JSON 文件") + '</span></div>' +
        '<div class="hm-divider-inset"></div>' +
        '<div class="info-kv-row"><span class="info-k">节点数量</span><span class="info-v">' + p.nodeCount + ' 个</span></div>' +
        '<div class="hm-divider-inset"></div>' +
        '<div class="info-kv-row"><span class="info-k">最近更新</span><span class="info-v" style="' + (p.status === "refresh_failed" ? "color:var(--amber);font-weight:500;" : "") + '">' + (p.status === "refresh_failed" ? ('上次更新失败，已保留原配置（' + escapeHtml(p.updatedText) + '）') : (escapeHtml(p.updatedText) + (p.kind === "local" ? "导入" : "更新"))) + '</span></div>' +
        '<div class="hm-divider-inset"></div>' +
        '<div class="info-kv-row"><span class="info-k">应用范围</span><span class="info-v">' + escapeHtml(p.appScope || "全部应用") + '</span></div>' +
        '<div class="hm-divider-inset"></div>' +
        '<div class="info-kv-row"><span class="info-k">兼容说明</span><span class="info-v">' + (p.skippedHint ? "部分其他客户端专用项已自动跳过，不影响正常连接" : "配置项均正常生效") + '</span></div>' +
      '</div>';
  } else if (s.type === "dns_strategy") {
    const opts = [
      { val: "默认（跟随配置）", hint: "按当前配置文件中的规则解析域名" },
      { val: "优先 IPv4", hint: "同时支持双栈时优先连接 IPv4 地址" },
      { val: "仅 IPv4", hint: "只解析并使用 IPv4 地址" },
      { val: "优先 IPv6", hint: "同时支持双栈时优先连接 IPv6 地址" },
      { val: "仅 IPv6", hint: "只解析并使用 IPv6 地址" }
    ];
    innerHtml =
      '<div class="sheet-head"><h3 class="sheet-title">DNS 解析</h3>' + closeBtn + '</div>' +
      '<div class="sheet-list-group">' +
        opts.map(function (o, idx) {
          const isSel = state.dnsStrategy === o.val;
          return (
            (idx > 0 ? '<div class="hm-divider-inset"></div>' : '') +
            '<button type="button" class="sheet-row" data-action="set-dns" data-val="' + escapeHtml(o.val) + '">' +
              '<span class="sheet-row-main">' +
                '<span class="sheet-row-title">' + escapeHtml(o.val) + '</span>' +
                '<span class="sheet-row-hint">' + escapeHtml(o.hint) + '</span>' +
              '</span>' +
              '<span class="node-check-slot">' + (isSel ? ICONS.check : '') + '</span>' +
            '</button>'
          );
        }).join("") +
      '</div>' +
      (state.connState === "connected"
        ? '<p class="sheet-footnote" style="text-align:left;margin:2px 2px 0;">修改 DNS 解析策略后将短暂重连以生效</p>'
        : '');
  } else if (s.type === "probe_url") {
    const presets = [
      { label: "默认测速地址 (gstatic)", url: "https://www.gstatic.com/generate_204" },
      { label: "Cloudflare", url: "https://cp.cloudflare.com/generate_204" }
    ];
    innerHtml =
      '<div class="sheet-head"><h3 class="sheet-title">延迟测速地址</h3>' + closeBtn + '</div>' +
      (s.errorMsg ? '<div class="sheet-error" role="alert">' + escapeHtml(s.errorMsg) + '</div>' : '') +
      '<div class="sheet-list-group">' +
        presets.map(function (pr, idx) {
          const isSel = state.probeUrl === pr.url;
          return (
            (idx > 0 ? '<div class="hm-divider-inset"></div>' : '') +
            '<button type="button" class="sheet-row" data-action="pick-probe-preset" data-url="' + escapeHtml(pr.url) + '">' +
              '<span class="sheet-row-main">' +
                '<span class="sheet-row-title">' + escapeHtml(pr.label) + '</span>' +
                '<span class="sheet-row-hint">' + escapeHtml(pr.url) + '</span>' +
              '</span>' +
              '<span class="node-check-slot">' + (isSel ? ICONS.check : '') + '</span>' +
            '</button>'
          );
        }).join("") +
      '</div>' +
      '<div class="form-group">' +
        '<label class="form-label" for="probe-url-input">自定义测速地址 (HTTPS)</label>' +
        '<div class="input-pill-box">' +
          '<input id="probe-url-input" type="url" value="' + escapeHtml(s.draftUrl != null ? s.draftUrl : state.probeUrl) + '" />' +
        '</div>' +
      '</div>' +
      '<button type="button" class="btn-capsule btn-primary" data-action="save-probe-url">保存</button>';
  } else if (s.type === "theme") {
    const opts = ["跟随系统", "浅色", "深色"];
    innerHtml =
      '<div class="sheet-head"><h3 class="sheet-title">深色模式</h3>' + closeBtn + '</div>' +
      '<div class="sheet-list-group">' +
        opts.map(function (label, idx) {
          const isSel = state.themePref === label;
          return (
            (idx > 0 ? '<div class="hm-divider-inset"></div>' : '') +
            '<button type="button" class="sheet-row" data-action="set-theme-pref" data-val="' + label + '">' +
              '<span class="sheet-row-title">' + label + '</span>' +
              '<span class="node-check-slot">' + (isSel ? ICONS.check : '') + '</span>' +
            '</button>'
          );
        }).join("") +
      '</div>';
  } else if (s.type === "notify") {
    innerHtml =
      '<div class="sheet-head"><h3 class="sheet-title">状态栏与通知</h3>' + closeBtn + '</div>' +
      '<div class="sheet-list-group">' +
        '<div class="info-kv-row">' +
          '<span class="info-k">系统通知权限</span>' +
          '<span class="info-v" style="color:' + (state.notifyEnabled ? 'var(--green)' : 'var(--amber)') + ';font-weight:500;">' + (state.notifyEnabled ? "已开启" : "未开启") + '</span>' +
        '</div>' +
      '</div>' +
      '<p class="sheet-footnote" style="text-align:left;margin:2px 2px 4px;">开启后，连接期间将在系统通知栏展示运行状态；若之前拒绝过授权，将前往系统通知设置。</p>' +
      '<button type="button" class="btn-capsule ' + (state.notifyEnabled ? 'btn-secondary' : 'btn-primary') + '" data-action="toggle-notify">' +
        (state.notifyEnabled ? "前往系统通知设置" : "开启通知权限") +
      '</button>';
  }

  return (
    '<div class="sheet-backdrop' + animClass + '" data-action="close-sheet-backdrop">' +
      '<div class="sheet-panel" role="dialog" aria-modal="true" aria-label="操作面板" data-scroll-key="sheet-' + s.type + '">' +
        '<div class="sheet-handle" aria-hidden="true"></div>' +
        innerHtml +
      '</div>' +
    '</div>'
  );
}

/* ==================== CENTER DIALOG ==================== */
function renderDialog() {
  if (!state.dialog) return "";
  const d = state.dialog;
  return (
    '<div class="dialog-backdrop" data-action="close-dialog-backdrop">' +
      '<div class="dialog-box" role="dialog" aria-modal="true" aria-label="' + escapeHtml(d.title) + '">' +
        '<h3 class="dialog-title">' + escapeHtml(d.title) + '</h3>' +
        '<p class="dialog-body">' + escapeHtml(d.body) + '</p>' +
        '<div class="dialog-actions">' +
          '<button type="button" class="btn-capsule btn-neutral" data-action="cancel-dialog">' + escapeHtml(d.cancelText || "取消") + '</button>' +
          '<button type="button" class="btn-capsule ' + (d.danger ? "btn-danger-soft" : "btn-primary") + '" data-action="confirm-dialog">' + escapeHtml(d.confirmText || "确定") + '</button>' +
        '</div>' +
      '</div>' +
    '</div>'
  );
}
