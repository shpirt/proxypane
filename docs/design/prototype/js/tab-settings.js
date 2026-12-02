/* ==================== RENDER TAB 4: SETTINGS ==================== */
function renderSettingsTab() {
  return (
    '<header class="app-bar">' +
      '<h1 class="app-title">设置</h1>' +
    '</header>' +
    '<div class="page-scroll" data-scroll-key="tab-settings">' +
      '<div class="section-header">网络</div>' +
      '<section class="hm-card" aria-label="网络设置">' +
        '<button type="button" class="hm-row" data-action="open-dns-sheet">' +
          '<span class="hm-row-label">DNS 解析</span>' +
          '<span class="hm-row-right">' +
            '<span class="hm-row-val">' + escapeHtml(state.dnsStrategy) + '</span>' +
            '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
          '</span>' +
        '</button>' +
        '<div class="hm-divider-inset"></div>' +
        '<button type="button" class="hm-row" data-action="open-probe-url-sheet">' +
          '<span class="hm-row-label">延迟测速地址</span>' +
          '<span class="hm-row-right">' +
            '<span class="hm-row-val">' + escapeHtml(getProbeShortLabel()) + '</span>' +
            '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
          '</span>' +
        '</button>' +
      '</section>' +

      '<div class="section-header">通用</div>' +
      '<section class="hm-card" aria-label="通用设置">' +
        '<button type="button" class="hm-row" data-action="open-theme-sheet">' +
          '<span class="hm-row-label">深色模式</span>' +
          '<span class="hm-row-right">' +
            '<span class="hm-row-val">' + escapeHtml(state.themePref) + '</span>' +
            '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
          '</span>' +
        '</button>' +
        '<div class="hm-divider-inset"></div>' +
        '<button type="button" class="hm-row" data-action="open-notify-sheet">' +
          '<span class="hm-row-label">状态栏与通知</span>' +
          '<span class="hm-row-right">' +
            '<span class="hm-row-val">' + (state.notifyEnabled ? "已开启" : "未开启") + '</span>' +
            '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
          '</span>' +
        '</button>' +
      '</section>' +

      '<div class="section-header">支持与关于</div>' +
      '<section class="hm-card" aria-label="支持与关于">' +
        '<button type="button" class="hm-row" data-action="open-subpage" data-subpage="logs">' +
          '<span class="hm-row-label">运行日志</span>' +
          '<span class="hm-row-right">' +
            '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
          '</span>' +
        '</button>' +
        '<div class="hm-divider-inset"></div>' +
        '<button type="button" class="hm-row" data-action="open-subpage" data-subpage="about">' +
          '<span class="hm-row-label">关于</span>' +
          '<span class="hm-row-right">' +
            '<span>v1.0.0</span>' +
            '<span class="hm-chevron">' + ICONS.chevronRight + '</span>' +
          '</span>' +
        '</button>' +
      '</section>' +
    '</div>'
  );
}

/* ==================== SUB-PAGES ==================== */
function renderSubPage(animateEnter) {
  if (!state.subPage) return "";
  const animClass = animateEnter ? " anim-enter" : "";

  if (state.subPage === "logs") {
    let logContentHtml = "";
    if (state.connState !== "connected" && state.connState !== "service_ended") {
      logContentHtml = '<div class="log-empty">连接开启后将在此显示运行日志</div>';
    } else if (state.connState === "service_ended") {
      logContentHtml =
        '<div class="log-area">' +
          '[09:40:12] INFO  连接稳定运行中\n' +
          '[09:41:00] WARN  后台连接服务被系统回收停止\n' +
          '[09:41:00] INFO  已清理残留状态，重开应用不会自动连接' +
        '</div>';
    } else if (state.logs.length === 0) {
      logContentHtml = '<div class="log-empty">日志已清空</div>';
    } else {
      logContentHtml = '<div class="log-area">' + escapeHtml(state.logs.join("\n")) + '</div>';
    }

    const techDetailsHtml = state.techInfoExpanded ? (
      '<div class="hm-divider"></div>' +
      '<div class="tech-body">' +
        '<div class="tech-version">sing-box 1.14.7 · 接口 pp-box-4</div>' +
        '<div class="tech-cap-list">' +
          '<div class="tech-cap-item"><span>规则 / 全局 / 直连分流</span><span style="color:var(--green);">支持</span></div>' +
          '<div class="tech-cap-item"><span>IPv4 / IPv6 双栈接管</span><span style="color:var(--green);">支持</span></div>' +
          '<div class="tech-cap-item"><span>本地与加密 DNS 解析</span><span style="color:var(--green);">支持</span></div>' +
          '<div class="tech-cap-item"><span>节点延迟并发测速</span><span style="color:var(--green);">支持</span></div>' +
          '<div class="tech-cap-item"><span>配置离线校验与版本恢复</span><span style="color:var(--green);">支持</span></div>' +
        '</div>' +
      '</div>'
    ) : '';

    return (
      '<div class="subpage-overlay' + animClass + '" role="region" aria-label="运行日志">' +
        '<header class="subpage-header">' +
          '<button type="button" class="subpage-back-btn" data-action="close-subpage" aria-label="返回设置">' + ICONS.back + '</button>' +
          '<h2 class="subpage-title">运行日志</h2>' +
        '</header>' +
        '<div class="subpage-scroll" data-scroll-key="sub-logs">' +
          '<section class="hm-card">' +
            '<div class="log-card-head">' +
              '<h3 class="card-sec-title">内核日志</h3>' +
              '<div class="log-controls">' +
                '<span class="log-ctrl-label">自动刷新</span>' +
                '<button type="button" class="hm-switch-hit" role="switch" aria-checked="' + state.logAutoRefresh + '" aria-label="自动刷新日志" data-action="toggle-log-refresh">' +
                  '<span class="hm-switch ' + (state.logAutoRefresh ? "on" : "") + '"></span>' +
                '</button>' +
                '<button type="button" class="text-hit-btn" data-action="refresh-logs">刷新</button>' +
                '<button type="button" class="text-hit-btn" data-action="clear-logs">清空</button>' +
              '</div>' +
            '</div>' +
            logContentHtml +
          '</section>' +

          '<section class="hm-card">' +
            '<div class="diag-card-body">' +
              '<h3 class="card-sec-title">问题反馈</h3>' +
              '<p class="card-sec-desc">遇到连接异常时，可复制脱敏后的运行状态与日志用于反馈（已自动隐去订阅链接与凭据）。</p>' +
              '<button type="button" class="btn-capsule btn-secondary" data-action="copy-diag">复制诊断信息</button>' +
            '</div>' +
          '</section>' +

          '<section class="hm-card">' +
            '<button type="button" class="hm-row" data-action="toggle-tech-info" aria-expanded="' + state.techInfoExpanded + '">' +
              '<span class="hm-row-label">技术信息</span>' +
              '<span class="hm-row-right">' +
                '<span class="hm-chevron">' + (state.techInfoExpanded ? ICONS.chevronUp : ICONS.chevronDown) + '</span>' +
              '</span>' +
            '</button>' +
            techDetailsHtml +
          '</section>' +
        '</div>' +
      '</div>'
    );
  }

  if (state.subPage === "about") {
    return (
      '<div class="subpage-overlay' + animClass + '" role="region" aria-label="关于">' +
        '<header class="subpage-header">' +
          '<button type="button" class="subpage-back-btn" data-action="close-subpage" aria-label="返回设置">' + ICONS.back + '</button>' +
          '<h2 class="subpage-title">关于</h2>' +
        '</header>' +
        '<div class="subpage-scroll" data-scroll-key="sub-about">' +
          '<div class="about-hero">' +
            '<div class="about-mark" aria-hidden="true">' + ICONS.shieldMark + '</div>' +
            '<h3 class="about-name">ProxyPane</h3>' +
            '<div class="about-ver">版本 1.0.0</div>' +
          '</div>' +
          '<section class="hm-card">' +
            '<div class="about-item">' +
              '<div class="about-item-title">应用性质</div>' +
              '<div class="about-item-desc">独立开源客户端，与上游内核项目无官方关联或背书，不提供任何内置节点或付费代理服务。</div>' +
            '</div>' +
            '<div class="hm-divider-inset"></div>' +
            '<div class="about-item">' +
              '<div class="about-item-title">数据与隐私</div>' +
              '<div class="about-item-desc">订阅链接与配置文件仅加密保存在本机，导出诊断默认脱敏。</div>' +
            '</div>' +
            '<div class="hm-divider-inset"></div>' +
            '<div class="about-item">' +
              '<div class="about-item-title">运行说明</div>' +
              '<div class="about-item-desc">仅在连接开启期间接管网络；若后台被系统回收，重开应用不会自动连接。</div>' +
            '</div>' +
            '<div class="hm-divider-inset"></div>' +
            '<div class="about-item">' +
              '<div class="about-item-title">开源许可</div>' +
              '<div class="about-item-desc">GNU GPL-3.0-or-later，随发布包提供第三方组件清单与对应源码。</div>' +
            '</div>' +
          '</section>' +
        '</div>' +
      '</div>'
    );
  }

  return "";
}
