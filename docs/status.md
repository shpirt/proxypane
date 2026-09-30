# 项目状态

更新日期：2026-09-29。当前阶段：**M0 立项完成，M1 平台验证进行中**。立项结论及边界见[立项验收](reviews/2026-09-22-inception-audit.md)。产品范围以[章程](project-charter.md)为准；开发基线与 IPC 方案见 [ADR 0004](decisions/0004-ipc-and-platform-baseline.md)，阶段出口见[路线图](roadmap.md)。

验收基线：最近一次真机证据（[TUN 回送](evidence/2026-09-27-tun-echo.md)）对应 `2ea7e9a` 加当时未提交的差异，该差异已随 `43a9f1d` 提交；二者逐字节一致性未核对，后续修改不继承其结论。

## 已验证与待验证

- 固定 OHOS Go 1.26.7 工具链、最小 `c-shared`、API26 Native 宿主及标量调用已有构建与手机验证。版本和来源边界见[内核研究](research/core-feasibility.md)，过程与产物见 [M1-002](tasks/M1-002-native-core-spike.md)。
- 桥接修复已在新固定产物上完成普通/拥塞各10轮，实际触发队列满，停止后线程与队列清理通过，未发现探针崩溃记录；宿主故障夹具也通过。该次在 API26 平板执行，按[设备类型规则](evidence-rules.md#记录格式)无需在手机重复，详见[桥接回归证据](evidence/2026-09-27-bridge-recovery.md)。长期压力、目标启动失败、多环境与环境退出仍待验证。
- VPN 历史手机实验已完成已授权路径20次 TUN 创建/停止、立即取消及页面清理，见 [M1-001](tasks/M1-001-vpn-spike.md)。平板验证缺少启动标识时只返回未创建回执、显式重试后创建及停止清理；未完整捕获授权弹窗时序，不能关闭首次授权问题。
- 固定 sing-box 候选已完成[编译/链接](evidence/2026-09-27-singbox-compile.md)、[配置检查加载](evidence/2026-09-27-singbox-load.md)、[受控 direct 数据路径](evidence/2026-09-29-singbox-direct.md)及 [VLESS 代理数据路径](evidence/2026-09-29-singbox-proxy.md)；UDP、DNS 与失败注入尚未验证；独立 Native 探针的[本地 UDP 回送与停止](evidence/2026-09-27-tun-echo.md)已在平板完成一次，尚未与 sing-box 连接。
- 现有文件租约通道仅用于实验，正式控制 IPC 的传输、鉴权、快照/事件同步与断连恢复仍由 [M1-004](tasks/M1-004-ipc-spike.md) 验证。授权拒绝/撤销、通知及非对称进程终止等完整平台矩阵仍保留。加载实验安装前另发现旧 VPN 探针的崩溃记录，产物归属和触发原因待 M1-001 核实，不能据本次加载成功关闭该问题。
- [公开分发研究](tasks/M1-003-distribution-feasibility.md)已区分 AGC 一般流程、VPN 技术权限与 sing-box 许可条件；具体产品的主体/地区资格、项目许可证及源码分发方案尚未确定。调试签名成功不代表公开发行就绪。正式包名未定，CI 尚无服务运行结果。

## 当前任务与交接

| ID | 状态 | 下一步 |
| --- | --- | --- |
| [M1-001](tasks/M1-001-vpn-spike.md) | in_progress，已授权启停、单次本地回送及公网端点的逐 socket TCP 保护对照通过（平板） | 保护挂起/取消/晚返回与 UDP/DNS，对照 `protectProcessNet` |
| [M1-002](tasks/M1-002-native-core-spike.md) | in_progress，direct/VLESS/Shadowsocks 代理数据路径、保护失败不外发、DNS 引导与 UDP 已通过 | 应用 DNS 劫持与 IPv6 策略；`protectProcessNet` 对照；性能基线 |
| [M1-003](tasks/M1-003-distribution-feasibility.md) | in_progress，条件研究已交付 | 确定首发主体/市场和源码分发承诺，再核验具体资格 |
| [M1-004](tasks/M1-004-ipc-spike.md) | in_progress，Native 服务端的身份/握手/快照/停止链、死亡语义、快照+事件、慢消费者及与 sing-box 的组合已通过 | 去重/超时语义与截止时间；100 次重连 |

2026-09-29 的[受控 TCP 保护对照](evidence/2026-09-29-tcp-protect.md)在平板上通过：公网端点下未保护流量全部进入 TUN，逐 socket `protect` 后的 Native TCP 绕过 VPN 到达端点；局域网目的不受 VPN 路由约束，不能用于此类对照。同日 sing-box 在 Extension 内完成受控 direct `Start → TCP → Close`（[证据](evidence/2026-09-29-singbox-direct.md)）：应用 TCP 经 TUN、system 栈与受保护的 direct 出站到达公网端点；需要 `with_clash_api` 与覆盖 TUN 子网的 VPN 路由，gVisor 默认端点因 `fstat` 被拒不可用。随后以私有注入的 VLESS REALITY/Vision 节点完成[代理出站](evidence/2026-09-29-singbox-proxy.md)（另需 `with_utls`）。2026-09-30 [控制 IPC 最小链路](evidence/2026-09-30-control-ipc.md)通过：LocalSocket 可用，对端身份取自 `SO_PEERCRED`，VPN 可在 UI 后台与 IPC 断开时持续；但 UI（entry）进程死亡会使系统停止 VPN 并结束 Extension，产品只能在应用进程存活期间保持连接。另确认 ArkTS `LocalSocketServer` 的服务端以任何方式结束已接受连接，都会使系统线程约一个核心忙循环且不自行停止。随后改用 Native AF_UNIX 服务端并在手机上复验（[证据](evidence/2026-09-30-native-control.md)），服务端关闭不再触发忙循环。同日[保护失败注入](evidence/2026-09-30-protect-fault.md)通过：保护被拒绝、超时或晚到时 sing-box 拨号在 connect 前失败，外部抓包无报文。同日[快照+事件与背压](evidence/2026-09-30-control-events.md)在手机上通过。同日[组合验证](evidence/2026-09-30-combined.md)通过：控制通道驱动真实 sing-box 代理会话，后台保持、重新同步、经通道停止与 Extension 死亡语义均符合预期。同日 [DNS 引导与 UDP](evidence/2026-09-30-dns-udp.md) 通过（UDP 经 Shadowsocks+obfs 节点无响应，归因于节点能力）。第一项可执行动作是编写 M1 阶段结论草案，列明已证实事实、剩余缺口与 Go/条件继续建议。本地回送与停止已完成一次；额外6个拒绝报文来源未核实，不能据此宣称完整路由隔离。M1-002 已识别 TUN 接口名查询、地址前缀及保护 hook 的接入条件，可并行准备，设备实验仍串行执行。每轮固定源码、包与观察范围，私有原始证据和可恢复源码按证据 ID 持久留存，后续修改不得继承旧包的通过结论。两条探针尚未连接 sing-box 与系统 TUN，M1 整体 Go 结论仍未通过；M2–M5 的任务与依赖由路线图维护。
