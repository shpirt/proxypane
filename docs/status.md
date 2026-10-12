# 项目状态

更新日期：2026-10-12。当前阶段：**M2 工程基线**。M1 结论为 **Go（附条件）**，已经独立复核定稿（[M1 Go 复核](reviews/2026-10-11-m1-go-review.md)），进入 M2 的条件 C1–C12 列有责任与期限。

验收基线：[M1 Go 复核](reviews/2026-10-11-m1-go-review.md)依据提交 `4da913b` 的证据；各证据记录其实际源码与产物摘要，后续代码修改不继承其结论。

已证实事实：平台与控制 IPC 见[平台事实索引](research/platform-feasibility.md#已证实事实索引m1)，sing-box 与工具链见[内核事实索引](research/core-feasibility.md#已证实事实索引m1)。已接受的限制：后台时系统可单独终止 Extension（平台缺陷，不做保活）；OHOS Go 工具链为临时上游（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）。

## 当前任务

| ID | 状态 | 下一步 |
| --- | --- | --- |
| [M1-001](tasks/M1-001-vpn-spike.md) | done（2026-10-11） | IPv6 须按 [ADR 0008](decisions/0008-ipv6-bypass.md) 由 VPN 接管；移出项见任务完成结论 |
| [M1-002](tasks/M1-002-native-core-spike.md) | done（2026-10-11） | 剩余项已移入 M2 或转交 M1-001，见任务完成结论 |
| [M1-003](tasks/M1-003-distribution-feasibility.md) | blocked，缺首发市场选择；不属 M1 出口 | 产品负责人选择首发市场后核验资格，M4 开始前复查 |
| [M1-004](tasks/M1-004-ipc-spike.md) | done（2026-10-11） | 剩余项已移入 M2，见任务完成结论 |
| [M2-001](tasks/M2-001-project-baseline.md) | in_progress | 工程骨架、单内核打包检查、审阅制许可证清单与 SBOM、本地与托管 CI、性能预算已建立，独立复核 `PASS`；剩余 `ci.py` 在有 NOT RUN 时仍总计 PASS 的问题（复核第 11 项）与耗电基线（需功耗计量设备） |
| [M2-002](tasks/M2-002-session-coordinator.md) | in_progress | 会话协调、资源驱动与 HarmonyOS 封装、内核失败所有权、保护队列及 Native 会话所有者（每个 Extension 进程一次会话）已合并，主机与独立复核 `PASS`；本构建上 Extension 的全部已知结束途径都以进程终止为边界（[结束途径实验](evidence/2026-10-12-stop-paths.md)）。未完成：配置到 TunnelPlan 与内核配置的派生、VpnExtensionAbility 组装、控制协议接入与真实 VPN 设备回归 |
| [M2-003](tasks/M2-003-config-storage.md) | in_progress | 存储逻辑（信封加密、EL2、UI 写入 / Extension 只读、失败保留上一有效修订）有主机故障测试与设备证据（[配置存储设备实验](evidence/2026-10-12-profile-store.md)）；待正式应用接入、锁屏下运行中会话的验证与独立复核 |

## 受影响的里程碑

- **正式工程与编译隔离**（[路线图](roadmap.md#首批任务)）：已开始（M2-001）；sing-box 构建标签含 `with_clash_api`、`with_utls`；性能预算在采样基线后固定。
- **会话协调器与平台契约**：可实现已证实的启停、进程死亡、快照+事件与逐 socket 保护，控制通道按 [ADR 0007](decisions/0007-control-channel-v2.md) 的 v2 实现；隧道计划始终声明 IPv6 并以 `fe80::` 为 IPv6 路由网关（ADR 0008）。
- **配置持久化与敏感数据边界**：见 M2-003；正式应用接入随 VpnExtensionAbility 组装进行。
- **公开发布（M5）**：候选就绪前须核验至少一种公开分发路径并备齐 GPL 对应源码材料。

下一步第一项动作：修正 `ci.py` 的 NOT RUN 汇总（M2-001 复核第 11 项）；随后把配置存储分支与 `main` 合并并评审，再实现配置派生与 VpnExtensionAbility 组装，进行首次真实 VPN 端到端设备运行。
