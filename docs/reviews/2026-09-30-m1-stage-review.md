# M1 阶段结论

日期：2026-09-30。范围：M1-001～M1-004 截至提交 `c6affa6` 的验收与证据。技术负责人（当期集成 Agent）起草，独立复核见文末。

结论：**条件继续**。API 26 真机上已证实（受限于 IPv4 与受控路由，应用 DNS 劫持与 IPv6 策略未验证）VPN 数据路径（TUN、逐 socket 出口保护及其失败不外发、真实 sing-box 代理的 TCP/UDP/DNS 引导）、可用的控制 IPC（Native `AF_UNIX` 服务端）以及两类不对称进程终止语义，并完成二者的组合验证。尚不能判为 Go：至少一种公开分发路径的具体条件与责任人尚未核验（产品负责人 2026-09-30 表示暂不选择首发市场，见 [M1-003](../tasks/M1-003-distribution-feasibility.md)），且“所有内核出站均被保护覆盖”只对已实测的拨号类型成立。可以进入 M2 的工程基线工作，但不得冻结依赖下文未证实能力的接口。

## 各任务验收

| 任务 | 状态 | 已支持的验收 | 仍未满足 |
| --- | --- | --- | --- |
| [M1-001](../tasks/M1-001-vpn-spike.md) | in_progress | 安装运行；TUN 与逐 socket 保护及失败不发送（限 IPv4 TCP，失败为注入）；entry/Extension 死亡范围与重开不自动连接 | 授权/撤销矩阵；20 次启停无残留的完整清单；长时间后台/熄屏/切网；保护策略最终选择 |
| [M1-002](../tasks/M1-002-native-core-spike.md) | in_progress | sing-box 与 TUN 串通，TCP/UDP/DNS 引导可观察（见上表条件 1、2） | 可复现构建与完整来源清单；运行时压力；全部出站保护覆盖；100 次启停；性能基线 |
| [M1-003](../tasks/M1-003-distribution-feasibility.md) | in_progress | 权限/资格/申请状态区分；主体与 GPL 开源已定 | 可核验的公开渠道与责任人；许可证版本与源码公开位置 |
| [M1-004](../tasks/M1-004-ipc-spike.md) | in_progress | 传输、身份、握手、快照+事件、慢消费者、死亡语义及与 sing-box 的组合 | 去重/超时语义与截止时间；100 次重连；设备上不同 uid 的拒绝 |

## M1 Go 条件逐项

依据 [路线图 M1 Go / No-go](../roadmap.md#m1-go--no-go)。

| 条件 | 状态 | 依据与边界 |
| --- | --- | --- |
| API26 目标机可运行完整 VPN 数据路径 | 已证实（受限） | 授权后创建/停止、TUN 读写与释放：[TUN 回送](../evidence/2026-09-27-tun-echo.md)；sing-box 直连与代理：[direct](../evidence/2026-09-29-singbox-direct.md)、[VLESS 代理](../evidence/2026-09-29-singbox-proxy.md)；DNS 引导与 UDP：[DNS/UDP](../evidence/2026-09-30-dns-udp.md)。限 IPv4、`dns_mode: disabled`、受控路由；应用 DNS 劫持与 IPv6 策略未验证 |
| 所选策略覆盖所有内核出站连接 | 部分 | 选定逐 socket `protect`：受保护拨号到达公网端点、未保护对照进入 TUN（[TCP 保护](../evidence/2026-09-29-tcp-protect.md)）；拒绝/超时/晚到均在 connect 前失败且外部无报文（[保护失败](../evidence/2026-09-30-protect-fault.md)）；TCP、UDP 与 DNS 引导经同一钩子（[DNS/UDP](../evidence/2026-09-30-dns-udp.md)）。未覆盖：规则集/远程资源下载、URLTest 探测、mDNS/STUN/HTTP 辅助入口（[M1-002 调研](../tasks/M1-002-native-core-spike.md)）、`protectProcessNet` 对照 |
| IPC 与不对称进程终止语义可实现 | 已证实 | Native 服务端 + LocalSocket 客户端：内核身份、握手、快照、停止、旧 epoch、无效帧（[Native 服务端](../evidence/2026-09-30-native-control.md)）；快照+事件与慢消费者（[事件](../evidence/2026-09-30-control-events.md)）；Extension 被杀 → 系统停止 VPN、UI 存活待同步；UI 被杀 → 系统停止 VPN 并结束 Extension；重开不自动连接（[控制 IPC](../evidence/2026-09-30-control-ipc.md)）。去重与超时语义、100 次重连未验证 |
| 补丁/工具链可维护 | 部分 | 固定 OHOS Go 1.26.7 移植（其自身含运行时与签名补丁）编译固定 sing-box `v1.14.0-beta.17`，sing-box 本身无源码补丁（[编译](../evidence/2026-09-27-singbox-compile.md)），并在设备运行（[direct](../evidence/2026-09-29-singbox-direct.md)）；构建步骤与产物摘要可追溯，但“可从记录的源码与工具链重复产生”尚未验证；OHOS Go 移植的维护主体、发布状态与未修复问题清单、依赖许可清单未核验 |
| 至少一种公开分发路径有可核验条件和责任人 | 未满足 | 主体（个人）与 GPL 开源已由产品负责人确定（[M1-003](../tasks/M1-003-distribution-feasibility.md)）；首发市场暂缓，个人主体发布 VPN 类应用的资格未核验 |

No-go 条件均未触发：VPN 权限已获得并可用；已有可用的 Go/runtime 移植，未证实其不可维护；已有一种保护策略覆盖实测出站；公开分发路径未被证实不可用。

## 组合验证

[组合证据](../evidence/2026-09-30-combined.md)：UI 经 Native 控制通道驱动真实 sing-box 代理会话——订阅、前台与后台返回后的代理/直连流量、经通道停止（sing-box `Close` 后 VPN 与 fd 释放）、以及持有 Go runtime 的 Extension 被 SIGKILL 后系统停止 VPN。该验证满足路线图对“真实 VPN 数据路径与 IPC 组合”的要求；其构建（源码 `4049d8d` 基础）尚不含 DNS/UDP 探针，组合范围限 TCP 代理与直连，DNS/UDP 另由 [DNS/UDP 证据](../evidence/2026-09-30-dns-udp.md) 单独证实。

## 已确认的平台事实与约束

| 事实 | 影响 | 依据 |
| --- | --- | --- |
| UI（entry）进程死亡时系统停止 VPN 并结束 Extension | 连接只在应用进程存活期间保持；产品负责人已接受并写入 [章程](../project-charter.md) | [控制 IPC](../evidence/2026-09-30-control-ipc.md)、[Native 服务端](../evidence/2026-09-30-native-control.md) |
| ArkTS `LocalSocketServer` 在服务端结束已接受连接后，系统线程持续约一核忙循环 | 控制服务端改用 Native `AF_UNIX`；UI 仍用 LocalSocket 客户端 | [控制 IPC](../evidence/2026-09-30-control-ipc.md) |
| 局域网目的不受 VPN `/32` 路由约束 | 保护验证须使用非局域网端点 | [TCP 保护](../evidence/2026-09-29-tcp-protect.md) |
| 平台拒绝对 TUN fd 的 `fstat` | gVisor 默认端点不可用；使用 system 栈，须为 TUN 子网配置 VPN 路由 | [direct](../evidence/2026-09-29-singbox-direct.md) |
| `PlatformLogWriter` 需 `with_clash_api`，REALITY/uTLS 需 `with_utls` | 正式构建标签须包含二者 | [direct](../evidence/2026-09-29-singbox-direct.md)、[VLESS 代理](../evidence/2026-09-29-singbox-proxy.md) |
| 已有其他 VPN 时 `create` 被拒（`vpn exist already`） | UI 须提示先断开其他 VPN，不得显示已连接 | [组合证据前序尝试](../evidence/2026-09-30-combined.md) |
| UDP 经 Shadowsocks+obfs 节点无响应 | 节点 UDP 能力须显示给用户，不静默失败 | [DNS/UDP](../evidence/2026-09-30-dns-udp.md) |
| 平台能力在一种设备类型验证即可（除非文档声明差异） | 平板与手机证据可互相覆盖 | [证据规则](../workflow.md#记录格式) |

## 未决事项、责任与期限

| 事项 | 责任 | 期限 |
| --- | --- | --- |
| 选择首发市场/地区与渠道，并核验个人主体发布 VPN 类应用的资格与材料 | 产品负责人选择；发布可行性研究负责人核验 | M1 转为 Go 之前；最迟 M2 结束 |
| 枚举并实测 sing-box 全部出站发起者（规则集下载、URLTest、mDNS/STUN/HTTP 辅助入口）的保护覆盖；与 `protectProcessNet` 对照后固定策略 | 内核验证负责人 | M2-002 平台契约冻结之前 |
| IPv6 策略（阻断或路由）与应用 DNS 劫持/VPN DNS 的验证 | 平台验证负责人 | M2-002 之前；M3-003 完整验收 |
| 控制协议的去重窗口、命令截止时间与超时后“未知/待同步”语义；100 次重连 | IPC 验证负责人 | M2-002 之前 |
| 首次授权/拒绝/撤销矩阵；100 次启停；切网与熄屏 | 平台验证负责人 | M2 结束 |
| 性能基线（启动、吞吐、RSS、耗电） | 内核验证负责人 | M2-001 固定预算之前 |
| OHOS Go 移植维护状态、依赖/SBOM 与 GPL 对应源码材料 | 发布可行性研究负责人（许可材料）；内核验证负责人（移植维护） | M2 结束；M5 发布前复核 |
| 历史 `VpnObserver` 崩溃（2026-09-27，旧探针产物）根因 | 平台验证负责人 | M2 期间；此后产物未再出现 |
| 拨号进行中停止 sing-box；平台 `protect` 自身返回错误；超时后晚到回执对应 fd 被复用的风险 | 内核验证负责人 | M2-002 平台契约冻结之前 |
| 设备上不同 uid 客户端的拒绝（目前仅主机验证） | IPC 验证负责人 | M2-002 之前 |
| 通知与系统 VPN 指示、停止/撤销时的变化 | 平台验证负责人 | M3 结束 |
| 2026-09-22 首次授权缺快照问题；TUN 回送中 6 个未解释的拒绝报文与路由隔离 | 平台验证负责人 | M2 结束 |
| 长时间后台与系统回收后台 UI 进程的实际策略（决定连接可保持多久） | 平台验证负责人 | M2 结束 |
| Go runtime 长期内存压力、目标启动失败、多环境与环境退出 | 内核验证负责人 | M2 结束 |
| 项目许可证版本（与 GPLv3-or-later 兼容）与公开源码仓库位置 | 产品负责人决定；发布可行性研究负责人核验 | M2-001 添加许可证文件时 |

## M2 可开展与禁止事项

可开展：M2-001 正式工程与编译隔离（sing-box 构建标签含 `with_clash_api`、`with_utls`）、控制协议与 Native 服务端的正式化、会话协调器中已证实部分（启动/停止、进程死亡、快照+事件）；M2-003 仅做不依赖 M2-002 契约的设计准备，因尚无沙箱/共享存储证据。

禁止：在上表对应事项证实前冻结出口保护策略的最终形式（逐 socket 或进程级）、IPv6 处理方式、控制命令的超时/去重语义；以及基于未核验的分发资格作出任何公开发布承诺。

## 证据范围说明

证据来自两台商业 HarmonyOS 7.0.0.109 / API 26 真机（平板 WEB-W00 与手机 SGT-AL00）。探针为 spike 代码，不是正式产品；性能、长时间运行与大规模重复实验尚未开展。各项实测结果和范围见上表链接。原始设备数据不公开。2026-12-17 清理了早期工程副本、缓存和历史调试包，部分受检对象已无法完整还原。

## 独立复核

独立 Agent（未参与起草，仅依据本文件、所引证据、任务文件与路线图）于 2026-09-30 复核：结论 **PASS WITH FIXES**，条件继续的建议成立，隐私检查无问题；`check.py` 与 `git diff --check` 通过。提出的 12 项发现经修改后由同一独立 Agent 仅就受影响范围复核，结论 **PASS**：撤回“后台/进程退出行为”的勾选并缩小保护勾选范围（限 IPv4 TCP、失败为注入）；补充各任务验收表与状态页受影响里程碑；修正 No-go 与工具链条目、组合验证范围与首发市场措辞；补充 7 条未决事项（首次授权缺快照与 6 个未解释拒绝报文合为一条）；将 M2-003 限于设计准备；在 M1-001 记录复核行。复核另指出状态页与 M1-001 状态行的措辞须与收窄后的勾选一致，已同步修正。

## 后续决定（2026-09-30）

复核完成后，产品负责人决定将“至少一种公开分发路径有可核验条件和责任人”移出 M1 Go 条件，改为 M5 候选就绪的硬条件并在 M4 开始前复查（[路线图](../roadmap.md#m1-go--no-go)），理由是分发路径尚不确定、不应阻塞开发。据此，上文条件 5 不再计入 M1；M1 距 Go 仅剩条件 2（全部内核出站的保护覆盖，含 `protectProcessNet` 对照）与条件 4 中的可复现构建与移植维护核验。本节不改变复核时的结论与证据范围；转为 Go 须另行记录并复核。
