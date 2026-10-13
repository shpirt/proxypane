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
| [M2-002](tasks/M2-002-session-coordinator.md) | in_progress | 会话协调、资源驱动、平台封装、Native 会话所有者已合并；配置派生与正式 VpnExtensionAbility 组装完成主机测试、27 项失败对照与首次真机端到端运行（[证据](evidence/2026-10-12-extension-e2e.md)：代理/直连/域名流量、锁屏、停止后进程结束），独立复核 `PASS` 并已合并；平台应用名单已实现并有设备检查（[证据](evidence/2026-10-13-app-lists.md)），独立复核首轮阻断 B1 已修正（`local` DNS 恢复拒绝），复查 `PASS`；接口绑定在 TCP 上可绕过 VPN（[实验](evidence/2026-10-13-bind-escape.md)），放开 `local` DNS 与 `bind_interface` 前需补验 UDP/组播等。未完成：控制协议订阅与状态事件、客户端恢复，IPv6、切网、拒绝授权与故障路径的设备回归 |
| [M2-003](tasks/M2-003-config-storage.md) | in_progress | 存储逻辑、HarmonyOS 适配、正式应用接入（UI 导入、Extension 读取、无备份的包检查）与锁屏下运行中会话均有证据；待独立复核 |

## 受影响的里程碑

- **正式工程与编译隔离**（[路线图](roadmap.md#首批任务)）：已开始（M2-001）；sing-box 构建标签含 `with_clash_api`、`with_utls`；性能预算在采样基线后固定。
- **会话协调器与平台契约**：可实现已证实的启停、进程死亡、快照+事件与逐 socket 保护，控制通道按 [ADR 0007](decisions/0007-control-channel-v2.md) 的 v2 实现；隧道计划始终声明 IPv6 并以 `fe80::` 为 IPv6 路由网关（ADR 0008）。
- **配置持久化与敏感数据边界**：见 M2-003；已接入正式应用。
- **公开发布（M5）**：候选就绪前须核验至少一种公开分发路径并备齐 GPL 对应源码材料。

下一步第一项动作：合并平台应用名单切片；随后补控制协议事件与设备故障/网络回归，并决定是否补验接口绑定（UDP/组播、IPv6、蜂窝）以放开 `bind_interface` 与 `local` DNS。
