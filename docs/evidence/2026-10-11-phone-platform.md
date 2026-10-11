# 手机平台验证：切网、熄屏、IPv6 与授权弹窗

| 字段 | 内容 |
| --- | --- |
| 任务 | [M1-001](../tasks/M1-001-vpn-spike.md)（[ADR 0006](../decisions/0006-baseline-and-m1-scope.md) 保留的三项平台实验） |
| 问题 | 切网后 VPN 与逐 socket 保护是否仍然有效；短时熄屏是否影响会话；VPN 能否承载或阻断 IPv6；授权弹窗取消与迟到同意时是否会误建 VPN |
| 对象 | `libppsingbox.so` 为可复现构建 `d128cca5…`。各 HAP 与源码：切网与 IPv6 首轮 `3a6ee6ac…`、IPv6 诊断与熄屏 `daaadda0…` 由 `39d7e1e` 之前的未提交改动构建（差异已归档）；授权弹窗 `155d6c4f…` 对应 `39d7e1e`；IPv6 配置变体 `404cfb38…` 对应 `fc18973`；`fe80::` 网关的 IPv6 运行 `c37d3bb1…` 对应 `4da913b`。各版本的数据路径代码相同，只在诊断、测试钩子与 IPv6 路由网关上不同 |
| 环境 | 手机 SGT-AL00，商业 HarmonyOS `7.0.0.109(SP6C00E105R3P3)` / API 26，USB 连接并充电；家庭 Wi-Fi（仅 IPv4）与运营商蜂窝（IPv4 + 全局 IPv6） |
| 方法 | 套接字驱动启动的 sing-box 会话（代理 + direct 出站），`devecocli ui` 脚本驱动探针页与控制中心的 WLAN 开关，hilog 与 `hdc shell ifconfig`/`ps` 外部观察。HTTP 探针以 `cp.cloudflare.com` 为 Host 请求 `/cdn-cgi/trace`，返回承载请求的公网地址；本文只记录地址类别，不记录具体值。运行前确认无其它 VPN 活动 |

原始日志、脚本、截图与 HAP 保存在 `private-evidence/2026-10-11-switch-ipv6/`。

## 观察

| 步骤 | 实际观察 | 结果 |
| --- | --- | --- |
| 切网 | 在 Wi-Fi 上启动会话：代理与直连均 `200`，直连出口为 Wi-Fi 公网地址。关闭 Wi-Fi 后约 8 秒转为蜂窝：`vpn-tun` 与 Extension（同一进程）保留，直连出口变为蜂窝公网地址，代理正常。重新打开 Wi-Fi 约 9 秒后：直连出口回到 Wi-Fi 地址，代理正常。三次追踪共 6 个保护请求全部 resolve，无回流循环、无超时 | `PASS` |
| 熄屏 | 会话运行中关闭屏幕 125 秒：每 15 秒采样，`vpn-tun`、Extension 与 UI 进程均在；唤醒后代理与直连均 `200`，停止正常 | `PASS`（限充电、125 秒） |
| IPv6：`off`（仅 IPv4 的 VPN） | 蜂窝下两个 IPv6 目的地址均直接经蜂窝 IPv6 成功，返回的出口为蜂窝全局 IPv6 地址；sing-box 无 IPv6 拨号 | `FAIL`（VPN 未声明 IPv6 时 IPv6 绕过 VPN） |
| IPv6 首轮：`route`、`block` 与配置变体（路由网关为 `::`） | IPv6 均直接经蜂窝外发，sing-box 无 IPv6 入站。系统日志每条 IPv6 路由一次 `SendNetlinkMsgToKernel Error ret = -22`（`EINVAL`），仅 IPv4 的运行无此错误：操作系统内核拒绝了以 `::` 为网关的 IPv6 路由，而 `create` 仍成功、连接属性仍列出这些路由。这一轮的 `isBlocking`、`isInternal`、全局格式地址与 `isDefaultRoute` 变体同样带 `::` 网关，不能说明这些选项的作用 | `NOT RUN`（探针配置无效，结果作废） |
| IPv6：`block`（网关 `fe80::`，`::/0` 路由进 VPN，sing-box 拒绝 IPv6） | 无 netlink 错误；两个 IPv6 目的地址均被拒绝（`errno=111`），sing-box 无 IPv6 拨号 | `PASS` |
| IPv6：`route` 负对照 `skip`（网关 `fe80::`，`/128` 路由进 VPN，不调用 `protect`） | 被路由的地址进入 TUN，sing-box 的 IPv6 直连拨号回流 TUN 形成循环（4372 个保护请求），请求超时；未路由的地址直接经蜂窝成功 | `PASS`（对照成立） |
| IPv6：`route`（网关 `fe80::`，`/128` 路由进 VPN） | 无 netlink 错误；被路由的地址进入 TUN，sing-box 以受保护的 IPv6 拨号直连，`200`，出口为蜂窝全局 IPv6 地址（1 个保护请求 resolve）；未路由的地址直接经蜂窝成功。紧接关闭 Wi-Fi 后的第一次运行中两个地址均连接超时、sing-box 无入站，判断为蜂窝 IPv6 尚未就绪，等待 12 秒后重跑得到上述结果 | `PASS` |
| IPv6 诊断 | 网关为 `::` 时，`create` 后系统报告的 `vpn-tun` 网络仍含提交的全部 IPv6 地址与路由（含 `::/0`）：连接属性反映的是登记的配置，不能证明路由已进入内核。OpenHarmony 源码中 VPN 服务自身生成的 IPv6 默认路由以 `fe80::` 为网关，连接管理把路由网关原样作为下一跳交给内核 | `PASS`（原因已定位） |
| 授权：返回键 | 弹窗期间按返回键不关闭弹窗，未启动 Extension | `PASS`（行为已记录） |
| 授权：取消 | 点“取消”：授权回调为拒绝，启动 Promise 在弹窗停留 36.8 秒后被拒绝且无错误值，未启动 Extension，无 VPN | `PASS` |
| 授权：放弃后迟到同意 | UI 在启动后 3 秒放弃尝试，约 20 秒后点“允许”：授权回调为允许，Promise resolve；系统随即启动 Extension（Want 不含调用方参数），UI 不发送 `start`，Extension 空闲 10 秒后自行停止；任何采样点均无 `vpn-tun` | `PASS` |
| 授权：首次允许后套接字启动 | 重装后点“允许”：Promise 2.8 秒 resolve，UI 第 2 次连接成功，发送 `start` 后 3.6 秒进入 `created`；代理与直连 `200`，停止正常 | `PASS` |
| 崩溃记录 | 运行前后应用 faultlog 无新增 | `PASS` |

## 结论与限制

- 结论：Wi-Fi 与蜂窝互切时 VPN 会话保留，切网后新建的受保护连接自动经当前默认网络外发，sing-box 无需监视接口。短时熄屏不影响会话。IPv6 路由以链路本地地址 `fe80::` 为网关时，VPN 可以接管 IPv6：路由进 VPN 的 IPv6 流量进入 TUN，逐 socket 保护对 IPv6 socket 同样生效，`::/0` 配合 sing-box 拒绝即可阻断 IPv6；以 `::` 为网关的 IPv6 路由会被操作系统内核拒绝，而平台不向应用报告失败。VPN 未声明 IPv6 时，底层网络的 IPv6 连接会绕过 VPN。授权弹窗无法用返回键关闭；取消不启动 Extension；UI 放弃后的迟到同意只会启动空闲 Extension，不会建立 VPN；首次授权与套接字驱动启动可配合完成会话启动。
- 本证据不证明：切网时既有长连接的行为、多次往返切换、飞行模式与无网恢复；未充电或更长时间的熄屏；Wi-Fi 下的 IPv6（家庭 Wi-Fi 无 IPv6）；VPN 应用以外的应用的 IPv6 行为；平板所用的另一系统构建（R5P4）上的 IPv6；经代理节点承载 IPv6；IPv6 保护失败路径（只测了不调用保护的负对照）；弹窗期间按 Home 键的行为；`isBlocking`、`isInternal` 与 `isDefaultRoute` 的实际作用（首轮变体带无效网关；SDK 只写“阻塞模式”，官方 FAQ 称 `isBlocking` 阻止未走 VPN 的连接，探针此前按描述符模式理解）；撤销入口（此前在平板未找到，卸载清除授权）。
- 设计影响：隧道计划须始终声明 IPv6（地址与 `::/0`，网关 `fe80::`），由 sing-box 等代理内核承载或拒绝，见 [ADR 0008](../decisions/0008-ipv6-bypass.md)；平台不报告路由安装失败，启动后须以实际流量或系统日志核对路由；网络变化不需要内核重新绑定接口，但既有连接的恢复仍由会话协调器处理；授权等待可能很长且无法用返回键取消，UI 须提供自己的放弃路径并在放弃后不发送 `start`。
