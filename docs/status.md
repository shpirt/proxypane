# 项目状态

更新日期：2026-10-11。当前阶段：**M1 平台验证已形成阶段结论：条件继续**（[M1 阶段结论](reviews/2026-09-30-m1-stage-review.md)）；公开分发路径已由产品负责人移出 M1 出口，改为 M5 硬条件。立项结论及边界见[立项验收](reviews/2026-09-22-inception-audit.md)。产品范围以[章程](project-charter.md)为准；开发基线与 IPC 方案见 [ADR 0004](decisions/0004-ipc-and-platform-baseline.md)，出口保护、验证范围与临时工具链见 [ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)，阶段出口见[路线图](roadmap.md)。

验收基线：M1 结论对应提交 `c6affa6` 及其后仅含文档的修改；各证据文件记录其实际源码与产物摘要，后续代码修改不继承其结论。

## 已验证与待验证

- **平台与数据路径（已证实，受限于 IPv4 与受控路由）：** 已授权 VPN 创建/停止与 TUN 读写释放（[TUN 回送](evidence/2026-09-27-tun-echo.md)）；逐 socket `protect` 使 Native TCP 绕过 VPN 到达公网端点，注入的保护失败（拒绝/超时/晚到）不外发（[TCP 保护](evidence/2026-09-29-tcp-protect.md)、[保护失败](evidence/2026-09-30-protect-fault.md)）；固定 sing-box 候选在 Extension 内经 system 栈承载 direct、VLESS 与 Shadowsocks 代理的 TCP；DNS 引导经保护；应用 UDP 直连与经 VLESS 往返，经 Shadowsocks+obfs 节点无响应（[direct](evidence/2026-09-29-singbox-direct.md)、[VLESS](evidence/2026-09-29-singbox-proxy.md)、[DNS/UDP](evidence/2026-09-30-dns-udp.md)）。
- **出口保护策略（已选定逐 socket）：** sing-box 的远程 rule-set 下载、urltest 探测与 DoH 引导均经逐 socket 保护并到达外部，注入保护拒绝时这些拨号不外发（UDP 在保护失败下未测）；`protectProcessNet` 在 `create` 前后调用均 resolve，但不保护同进程 Native socket，已排除（[保护覆盖](evidence/2026-10-08-protect-coverage.md)）。libbox 的 `cache.db` 写入 `filesDir` 并跨会话保留，需纳入持久化边界。
- **可复现构建（已证实，限 macOS arm64 主机）：** `spikes/sing-box/build_box.py` 从固定提交重建 OHOS Go 工具链与 `libppsingbox.so`；工具链逐字节相同，加入 `-buildid=` 的新定版在不同目录逐字节一致并完成平板冒烟（[可复现构建](evidence/2026-10-08-repro-build.md)）。
- **OHOS Go 移植维护（风险已接受）：** 所用工具链为个人开发分支，移植补丁在官方仓库审核中、未发布；官方发布线仍为 go1.24.5（[内核研究](research/core-feasibility.md#维护状态核验2026-10-08)）。产品负责人接受其为临时上游，官方发布后切换（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）。
- **重复启停（已证实）：** 91 轮控制模式 sing-box 会话无 VPN、TUN 或 Extension 残留；控制客户端 `LocalSocket` 未关闭的描述符遗留已修复。平台 `protect` 对非 socket 描述符与已销毁 connection 仍 resolve，停止期间须靠本方门禁（[重复启停](evidence/2026-10-09-repeat-cycles.md)）。
- **首次授权（已证实，存在约束）：** 拒绝路径安全且再次启动会重新弹窗；首次允许后系统自行启动 Extension，Want 顶层不含调用方参数，Extension 须从应用持久化状态读取会话请求或由 UI 在允许后重新启动；未找到撤销入口，卸载清除授权（[授权](evidence/2026-10-09-authorization.md)）。
- **VPN DNS（已证实，存在回退）：** 须设置 `dnsAddresses`，否则应用解析不经隧道；设置后 VPN DNS 的肯定答复被采用，但否定、错误或无应答时系统解析器改用 VPN 之外的 DNS，造成查询名泄漏并使否定答复式拦截失效（[VPN DNS](evidence/2026-10-09-vpn-dns.md)），影响[路线图](roadmap.md#首批任务)中路由模式与 DNS 策略工作包的设计。
- **控制命令语义（已证实）：** 去重窗口、冲突拒绝、3 秒截止与待同步、迟到回复不作为结果、重复停止只执行一次；500 ms 间隔下 100 次重连通过。ArkTS `LocalSocket` 实例关闭后占用线程至 GC，快速重建会失效，客户端须复用连接并退避（[控制命令语义](evidence/2026-10-09-control-semantics.md)）。
- **控制 IPC（已证实）：** Native `AF_UNIX` 服务端 + LocalSocket 客户端，内核身份、握手、快照、停止、旧 epoch 与无效帧处理（[Native 服务端](evidence/2026-09-30-native-control.md)），快照+事件与慢消费者（[事件](evidence/2026-09-30-control-events.md)），并与真实 sing-box 会话组合（[组合](evidence/2026-09-30-combined.md)）。ArkTS `LocalSocketServer` 在服务端结束连接后忙循环，不再使用（[控制 IPC](evidence/2026-09-30-control-ipc.md)）。
- **进程与生命周期：** VPN 可在 UI 后台短时（已测 20 秒）与 IPC 断开时持续；UI（entry）或 Extension 进程死亡时系统停止 VPN，重开不自动连接；产品只在应用进程存活期间保持连接（[章程](project-charter.md) 约束 6）。
- **长时间后台（已知平台缺陷，已接受）：** UI 在后台时系统可在 entry 存活的情况下单独终止 Extension，VPN 断开且无回调；`DATA_TRANSFER` 长时任务改善很小。产品负责人判定为 HarmonyOS 缺陷，不做应用内保活，等待官方修复，每次系统更新后复测（[后台](evidence/2026-10-09-background.md)）。UI 须从系统 VPN 状态或控制通道断开发现断开并如实显示。熄屏、系统回收触发条件与切网未验证。
- **公开分发（不属 M1 出口）：** 主体为个人、项目整体以 GPL 开源已确定；首发市场/地区暂未选择，个人主体发布 VPN 类应用的资格未核验（[M1-003](tasks/M1-003-distribution-feasibility.md)）。M4 开始前复查，M5 候选就绪前必须核验。
- **未验证的主要项：** 见 [M1 阶段结论](reviews/2026-09-30-m1-stage-review.md#未决事项责任与期限)，包括切网后的保护、IPv6、DNS 回退的目标服务器、弹窗取消、后台长时任务、性能基线。

## 当前任务与交接

| ID | 状态 | 下一步 |
| --- | --- | --- |
| [M1-001](tasks/M1-001-vpn-spike.md) | in_progress，TUN、逐 socket 保护与失败不外发、进程死亡语义已证实 | M1 剩余三项（[ADR 0006](decisions/0006-baseline-and-m1-scope.md)）：切网（含切网后保护，顺带熄屏）、IPv6 路由与保护、弹窗取消与迟到同意；通知移入 M3 |
| [M1-002](tasks/M1-002-native-core-spike.md) | in_progress，direct/VLESS/Shadowsocks 代理、保护失败不外发、DNS 引导与 UDP、rule-set/urltest/DoH 保护覆盖、可复现构建已证实 | M1 内无剩余项：拨号中停止、`cache.db` 归属移入 M2 会话协调器，性能基线移入 M2 正式工程（ADR 0006）；待收口 |
| [M1-003](tasks/M1-003-distribution-feasibility.md) | blocked，缺首发市场选择；不属 M1 出口 | 产品负责人选择首发市场后核验资格（M4 开始前复查） |
| [M1-004](tasks/M1-004-ipc-spike.md) | in_progress，Native 服务端链路、死亡语义、事件与组合验证、命令语义与 100 次重连已证实 | M1 内无剩余项：无对应请求的回复、连接复用与重连退避、不同 uid 拒绝的设备验证移入 M2 会话协调器（ADR 0006）；待收口 |

## 受影响的里程碑

按 M1 条件继续，以下[路线图](roadmap.md#首批任务)工作包受未决事项约束：

- **正式工程与编译隔离**：可建立正式工程与编译隔离（sing-box 构建标签含 `with_clash_api`、`with_utls`）；性能预算须等性能基线后固定。
- **会话协调器与平台契约**：可实现已证实的启停、进程死亡与快照+事件语义，出口保护按逐 socket 模式设计；IPv6 处理与控制命令超时/去重语义在对应证据取得前不得冻结。
- **配置持久化与敏感数据边界**：尚无沙箱/共享存储证据，只做不依赖平台契约的设计准备。
- **公开发布（M5）**：候选就绪须先核验至少一种公开分发路径（首发市场选择与资格），并备齐 GPL 对应源码材料；M4 开始前复查进展。

第一项可执行动作：按 [ADR 0006](decisions/0006-baseline-and-m1-scope.md) 完成 M1 剩余的三项平台实验——切网（顺带熄屏）与弹窗取消需产品负责人在设备上操作，IPv6 需具备 IPv6 的网络（蜂窝或路由器）；完成后起草 M1 Go 复核。M2 可并行启动。
