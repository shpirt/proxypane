# 手机平台验证：切网、熄屏、IPv6 与授权弹窗

| 字段 | 内容 |
| --- | --- |
| 任务 | [M1-001](../tasks/M1-001-vpn-spike.md)（[ADR 0006](../decisions/0006-baseline-and-m1-scope.md) 保留的三项平台实验） |
| 问题 | 切网后 VPN 与逐 socket 保护是否仍然有效；短时熄屏是否影响会话；VPN 能否承载或阻断 IPv6；授权弹窗取消与迟到同意时是否会误建 VPN |
| 对象 | 源码 `39d7e1e`；`libppsingbox.so` 为可复现构建 `d128cca5…`。切网与 IPv6 首轮用 HAP `3a6ee6ac…`，IPv6 诊断与熄屏用 `daaadda0…`（加入 `VpnNet` 诊断与 `GET_NETWORK_INFO` 权限），授权弹窗用 `155d6c4f…`（再加入放弃尝试的测试钩子），IPv6 配置变体用 `404cfb38…`（再加入 `VpnConfig` 变体）；各版本的数据路径代码相同 |
| 环境 | 手机 SGT-AL00，商业 HarmonyOS `7.0.0.109(SP6C00E105R3P3)` / API 26，USB 连接并充电；家庭 Wi-Fi（仅 IPv4）与运营商蜂窝（IPv4 + 全局 IPv6） |
| 方法 | 套接字驱动启动的 sing-box 会话（代理 + direct 出站），`devecocli ui` 脚本驱动探针页与控制中心的 WLAN 开关，hilog 与 `hdc shell ifconfig`/`ps` 外部观察。HTTP 探针以 `cp.cloudflare.com` 为 Host 请求 `/cdn-cgi/trace`，返回承载请求的公网地址；本文只记录地址类别，不记录具体值。运行前确认无其它 VPN 活动 |

原始日志、脚本、截图与 HAP 保存在 `private-evidence/2026-10-11-switch-ipv6/`。

## 观察

| 步骤 | 实际观察 | 结果 |
| --- | --- | --- |
| 切网 | 在 Wi-Fi 上启动会话：代理与直连均 `200`，直连出口为 Wi-Fi 公网地址。关闭 Wi-Fi 后约 8 秒转为蜂窝：`vpn-tun` 与 Extension（同一进程）保留，直连出口变为蜂窝公网地址，代理正常。重新打开 Wi-Fi 约 9 秒后：直连出口回到 Wi-Fi 地址，代理正常。三次追踪共 6 个保护请求全部 resolve，无回流循环、无超时 | `PASS` |
| 熄屏 | 会话运行中关闭屏幕 125 秒：每 15 秒采样，`vpn-tun`、Extension 与 UI 进程均在；唤醒后代理与直连均 `200`，停止正常 | `PASS`（限充电、125 秒） |
| IPv6：`off`（仅 IPv4 的 VPN） | 蜂窝下两个 IPv6 目的地址均直接经蜂窝 IPv6 成功，返回的出口为蜂窝全局 IPv6 地址；sing-box 无 IPv6 拨号 | 泄漏 |
| IPv6：`route`（`/128` 路由进 VPN） | 同上：被路由的地址也直接经蜂窝 IPv6 成功，sing-box 保护请求为 0；`skip` 负对照结果相同 | `FAIL` |
| IPv6：`block`（`::/0` 路由进 VPN，sing-box 拒绝 IPv6） | 同上：未被阻断 | `FAIL` |
| IPv6 配置变体（均把 `::/0` 路由进 VPN） | `isBlocking: true`：IPv6 仍直接经蜂窝外发，IPv4 代理与直连正常；全局格式地址 `2001:db8:9876::1/64`：IPv6 仍绕过；`isInternal: true`：被路由地址仍绕过，另一地址连接建立后接收超时；四个变体中 sing-box 日志均无任何 IPv6 入站连接，即 IPv6 从未进入 TUN。`::/0` 不设 `isDefaultRoute` 的变体中 IPv6 追踪未执行（`NOT RUN`），IPv4 正常 | `FAIL`（不随配置改变） |
| IPv6 诊断 | `create` 后系统报告的 `vpn-tun` 网络含 `fdfe:dcba:9876::1/126` 与包括 `::/0` 在内的全部 IPv6 路由，与提交的配置一致，`isIPv6Accepted=true`；蜂窝网络同时报告 IPv4 与全局 IPv6 地址及默认路由。同一应用发往被路由 IPv4 地址的流量进入 VPN（保护计数随之增加） | 配置被接受，流量不进入 VPN |
| 授权：返回键 | 弹窗期间按返回键不关闭弹窗，未启动 Extension | 已观察 |
| 授权：取消 | 点“取消”：授权回调为拒绝，启动 Promise 在弹窗停留 36.8 秒后被拒绝且无错误值，未启动 Extension，无 VPN | `PASS` |
| 授权：放弃后迟到同意 | UI 在启动后 3 秒放弃尝试，约 20 秒后点“允许”：授权回调为允许，Promise resolve；系统随即启动 Extension（Want 不含调用方参数），UI 不发送 `start`，Extension 空闲 10 秒后自行停止；任何采样点均无 `vpn-tun` | `PASS` |
| 授权：首次允许后套接字启动 | 重装后点“允许”：Promise 2.8 秒 resolve，UI 第 2 次连接成功，发送 `start` 后 3.6 秒进入 `created`；代理与直连 `200`，停止正常 | `PASS` |
| 崩溃记录 | 运行前后应用 faultlog 无新增 | `PASS` |

## 结论与限制

- 结论：Wi-Fi 与蜂窝互切时 VPN 会话保留，切网后新建的受保护连接自动经当前默认网络外发，sing-box 无需监视接口。短时熄屏不影响会话。本机商业 HarmonyOS 上 VPN 不承载应用的 IPv6 流量：平台接受并报告 IPv6 地址与路由（含 `::/0`），但应用 IPv6 连接仍直接经底层网络外发，设置 `isBlocking`、`isInternal` 或改用全局格式地址均不改变这一点；因此既不能经 VPN 代理 IPv6，也不能用 VPN 路由或阻塞模式阻断 IPv6；底层网络有 IPv6 时，VPN 内应用的 IPv6 连接会绕过 VPN。授权弹窗无法用返回键关闭；取消不启动 Extension；UI 放弃后的迟到同意只会启动空闲 Extension，不会建立 VPN；首次授权与套接字驱动启动可配合完成会话启动。
- 本证据不证明：切网时既有长连接的行为、多次往返切换、飞行模式与无网恢复；未充电或更长时间的熄屏；Wi-Fi 下的 IPv6（家庭 Wi-Fi 无 IPv6）；VPN 应用以外的应用的 IPv6 行为；平板所用的另一系统构建（R5P4）上的 IPv6；IPv6 socket 的保护（IPv6 流量从未进入 TUN）；弹窗期间按 Home 键的行为；`::/0` 不设 `isDefaultRoute` 时的 IPv6 行为；`isBlocking: true` 对未进入 VPN 的 IPv4 连接及 TUN 描述符阻塞模式的影响（SDK 只写“阻塞模式”，官方 FAQ 称其阻止未走 VPN 的连接，探针此前按描述符模式理解）；`isInternal` 变体中那次接收超时的原因（该连接未进入 TUN，判断为蜂窝路径偶发）；撤销入口（此前在平板未找到，卸载清除授权）。
- 设计影响：IPv6 无法由 VPN 处理，需要产品决定如何对待（[ADR 0008](../decisions/0008-ipv6-bypass.md)）；网络变化不需要内核重新绑定接口，但既有连接的恢复仍由会话协调器处理；授权等待可能很长且无法用返回键取消，UI 须提供自己的放弃路径并在放弃后不发送 `start`。
