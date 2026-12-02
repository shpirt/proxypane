/* ==================== RENDER TAB 2: NODES ==================== */
function getFilteredSortedNodes(nodes) {
  const q = state.nodeSearchQuery.trim().toLowerCase();
  let list = nodes.filter(function (n) {
    if (state.nodeSortMode === "hide_timeout" && typeof n.latency === "number" && n.latency < 0) return false;
    if (!q) return true;
    return n.name.toLowerCase().indexOf(q) !== -1 || n.protocol.toLowerCase().indexOf(q) !== -1;
  });
  if (state.nodeSortMode === "latency_asc") {
    list = list.slice().sort(function (a, b) {
      const la = typeof a.latency === "number" && a.latency >= 0 ? a.latency : (a.latency == null ? 99998 : 99999);
      const lb = typeof b.latency === "number" && b.latency >= 0 ? b.latency : (b.latency == null ? 99998 : 99999);
      return la - lb;
    });
  }
  return list;
}

function renderNodesTab() {
  const anyExpanded = state.groups.some(function (g) { return g.expanded; });
  const sortOrLayoutActive = state.nodeSortMode !== "default" || state.nodeLayout !== "grid";
  const headerActions =
    '<div class="app-bar-actions">' +
      '<button type="button" class="circle-btn-hit ' + (state.nodeSearchOpen ? "is-active" : "") + '" data-action="toggle-node-search" aria-label="搜索节点">' +
        '<span class="circle-btn-inner">' + ICONS.search + '</span>' +
      '</button>' +
      '<button type="button" class="circle-btn-hit ' + (sortOrLayoutActive ? "is-active" : "") + '" data-action="open-node-sort" aria-label="排序与视图">' +
        '<span class="circle-btn-inner">' + ICONS.sort + '</span>' +
      '</button>' +
      '<button type="button" class="circle-btn-hit" data-action="toggle-all-groups" aria-label="' + (anyExpanded ? "全部收起" : "全部展开") + '">' +
        '<span class="circle-btn-inner">' + (anyExpanded ? ICONS.collapseAll : ICONS.expandAll) + '</span>' +
      '</button>' +
    '</div>';

  if (state.profiles.length === 0) {
    return (
      '<header class="app-bar">' +
        '<h1 class="app-title">节点</h1>' +
      '</header>' +
      '<div class="page-scroll" data-scroll-key="tab-nodes">' +
        '<div class="hm-card empty-box">' +
          '<div class="empty-icon">' + ICONS.nodes + '</div>' +
          '<h2 class="empty-title">暂无可用节点</h2>' +
          '<p class="empty-desc">添加订阅链接或导入本地配置文件后，即可在此选择节点</p>' +
          '<button type="button" class="btn-capsule btn-primary" style="max-width:180px;" data-action="go-add-profile">添加配置</button>' +
        '</div>' +
      '</div>'
    );
  }

  if (state.groups.length === 0) {
    return (
      '<header class="app-bar">' +
        '<h1 class="app-title">节点</h1>' +
      '</header>' +
      '<div class="page-scroll" data-scroll-key="tab-nodes">' +
        '<div class="hm-card empty-box">' +
          '<div class="empty-icon">' + ICONS.nodes + '</div>' +
          '<h2 class="empty-title">当前配置未定义策略组</h2>' +
          '<p class="empty-desc">该配置将直接按内置出口运行，无需手动切换节点</p>' +
        '</div>' +
      '</div>'
    );
  }

  const searchHtml = state.nodeSearchOpen ? (
    '<div class="search-bar-wrap">' +
      '<span style="color:var(--text-muted);display:inline-flex;">' + ICONS.search + '</span>' +
      '<input type="text" data-input="node-search" placeholder="搜索节点名称或协议" value="' + escapeHtml(state.nodeSearchQuery) + '" aria-label="搜索节点名称或协议" />' +
      (state.nodeSearchQuery ? '<button type="button" class="search-clear-btn" data-action="clear-node-search" aria-label="清空搜索">' + ICONS.close + '</button>' : '') +
    '</div>'
  ) : '';

  const groupsHtml = state.groups.map(function (g) {
    const selNode = getSelectedNodeInGroup(g);
    const visibleNodes = getFilteredSortedNodes(g.nodes);
    const isProbing = state.probingGroupId === g.id;
    const isSelectable = g.selectable !== false;
    const autoTag = !isSelectable ? '<span class="group-auto-tag">自动</span>' : '';

    const collapsedSubHtml = !g.expanded && selNode
      ? '<div class="group-collapsed-sub">' +
          '<span>已选 ' + escapeHtml(selNode.name) + '</span>' +
          (selNode.latency != null
            ? '<span class="tabular" style="color:' + latencyColorVar(selNode.latency) + ';font-weight:500;">' + latencyLabel(selNode.latency) + '</span>'
            : '') +
        '</div>'
      : '';

    const headHtml =
      '<div class="group-head-bar">' +
        '<button type="button" class="group-toggle-main" data-action="toggle-group" data-group="' + g.id + '" aria-expanded="' + g.expanded + '">' +
          '<span class="group-title-wrap">' +
            '<span class="group-title">' + escapeHtml(g.name) + '</span>' +
            autoTag +
          '</span>' +
          collapsedSubHtml +
        '</button>' +
        '<div class="group-head-right">' +
          '<span class="group-count-pill tabular">' + g.nodes.length + '</span>' +
          '<button type="button" class="group-icon-btn" data-action="probe-group" data-group="' + g.id + '" ' + (state.probingGroupId !== null ? "disabled" : "") + ' aria-label="测试 ' + escapeHtml(g.name) + ' 延迟">' +
            '<span class="' + (isProbing ? "spin" : "") + '" style="display:inline-flex;">' + ICONS.gauge + '</span>' +
          '</button>' +
          '<button type="button" class="group-icon-btn" data-action="toggle-group" data-group="' + g.id + '" aria-label="' + (g.expanded ? "收起 " : "展开 ") + escapeHtml(g.name) + '">' +
            (g.expanded ? ICONS.chevronUp : ICONS.chevronDown) +
          '</button>' +
        '</div>' +
      '</div>';

    let nodesListHtml = "";
    if (g.expanded) {
      if (visibleNodes.length === 0) {
        nodesListHtml =
          '<div class="hm-divider"></div>' +
          '<div style="padding:18px 16px;font-size:calc(13px * var(--fs-scale));color:var(--text-muted);text-align:center;">未找到匹配的节点</div>';
      } else if (state.nodeLayout === "grid") {
        nodesListHtml = '<div class="node-grid">' + visibleNodes.map(function (n) {
          const isSel = n.id === g.selectedId;
          const latColor = latencyColorVar(n.latency);
          const latText = n.latency != null ? latencyLabel(n.latency) : "";
          const innerHtml =
            '<span class="tile-name">' + escapeHtml(n.name) + '</span>' +
            '<span class="tile-meta">' +
              '<span class="tile-proto">' + escapeHtml(n.protocol) + '</span>' +
              (latText ? '<span class="tile-latency tabular" style="color:' + latColor + ';">' + latText + '</span>' : '') +
            '</span>';

          if (!isSelectable) {
            return '<div class="node-tile readonly ' + (isSel ? "selected" : "") + '">' + innerHtml + '</div>';
          }
          return (
            '<button type="button" class="node-tile ' + (isSel ? "selected" : "") + '" data-action="select-node" data-group="' + g.id + '" data-node="' + n.id + '" aria-pressed="' + isSel + '">' +
              innerHtml +
            '</button>'
          );
        }).join("") + '</div>';
      } else {
        nodesListHtml = '<div class="hm-divider"></div>' + visibleNodes.map(function (n, idx) {
          const isSel = n.id === g.selectedId;
          const latColor = latencyColorVar(n.latency);
          const rowInner =
            '<span class="node-left">' +
              '<span class="node-check-slot" aria-hidden="true">' + (isSel ? ICONS.check : '') + '</span>' +
              '<span class="node-title-wrap">' +
                '<span class="node-name">' + escapeHtml(n.name) + '</span>' +
                '<span class="node-proto">' + escapeHtml(n.protocol) + '</span>' +
              '</span>' +
            '</span>' +
            '<span class="node-latency tabular" style="color:' + latColor + ';">' + latencyLabel(n.latency) + '</span>';

          if (!isSelectable) {
            return (
              (idx > 0 ? '<div class="hm-divider-node"></div>' : '') +
              '<div class="node-row readonly ' + (isSel ? "selected" : "") + '">' + rowInner + '</div>'
            );
          }

          return (
            (idx > 0 ? '<div class="hm-divider-node"></div>' : '') +
            '<button type="button" class="node-row ' + (isSel ? "selected" : "") + '" data-action="select-node" data-group="' + g.id + '" data-node="' + n.id + '" aria-pressed="' + isSel + '">' +
              rowInner +
            '</button>'
          );
        }).join("");
      }
    }

    return '<section class="hm-card" aria-label="' + escapeHtml(g.name) + '">' + headHtml + nodesListHtml + '</section>';
  }).join("");

  return (
    '<header class="app-bar">' +
      '<h1 class="app-title">节点</h1>' +
      headerActions +
    '</header>' +
    '<div class="page-scroll" data-scroll-key="tab-nodes">' +
      searchHtml +
      groupsHtml +
    '</div>'
  );
}
