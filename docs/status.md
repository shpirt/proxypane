# 项目状态

更新日期：2026-10-11。当前阶段：**M1 技术验证收尾**，阶段结论为条件继续（[M1 阶段结论](reviews/2026-09-30-m1-stage-review.md)）；M1-001、M1-002、M1-004 已按 [ADR 0006](decisions/0006-baseline-and-m1-scope.md) 收口，[M1 Go 复核](reviews/2026-10-11-m1-go-review.md)草稿结论为 Go（附条件），待独立复核。M2 可并行启动。

验收基线：[M1 Go 复核](reviews/2026-10-11-m1-go-review.md)依据提交 `4da913b` 的证据；各证据记录其实际源码与产物摘要，后续代码修改不继承其结论。

已证实事实：平台与控制 IPC 见[平台事实索引](research/platform-feasibility.md#已证实事实索引m1)，sing-box 与工具链见[内核事实索引](research/core-feasibility.md#已证实事实索引m1)。已接受的限制：后台时系统可单独终止 Extension（平台缺陷，不做保活）；OHOS Go 工具链为临时上游（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）。

## 当前任务

| ID | 状态 | 下一步 |
| --- | --- | --- |
| [M1-001](tasks/M1-001-vpn-spike.md) | done（2026-10-11） | IPv6 须按 [ADR 0008](decisions/0008-ipv6-bypass.md) 由 VPN 接管；移出项见任务完成结论 |
| [M1-002](tasks/M1-002-native-core-spike.md) | done（2026-10-11） | 剩余项已移入 M2 或转交 M1-001，见任务完成结论 |
| [M1-003](tasks/M1-003-distribution-feasibility.md) | blocked，缺首发市场选择；不属 M1 出口 | 产品负责人选择首发市场后核验资格，M4 开始前复查 |
| [M1-004](tasks/M1-004-ipc-spike.md) | done（2026-10-11） | 剩余项已移入 M2，见任务完成结论 |
| [M2-001](tasks/M2-001-project-baseline.md) | in_progress | 工程骨架、单内核打包检查、SBOM 与本地 CI 已建立；下一步性能基线；正式包名、许可证版本与签名待产品负责人确定 |

## 受影响的里程碑

- **正式工程与编译隔离**（[路线图](roadmap.md#首批任务)）：已开始（M2-001）；sing-box 构建标签含 `with_clash_api`、`with_utls`；性能预算在采样基线后固定。
- **会话协调器与平台契约**：可实现已证实的启停、进程死亡、快照+事件与逐 socket 保护，控制通道按 [ADR 0007](decisions/0007-control-channel-v2.md) 的 v2 实现；隧道计划始终声明 IPv6 并以 `fe80::` 为 IPv6 路由网关（ADR 0008）。
- **配置持久化与敏感数据边界**：只做不依赖平台契约的设计准备。
- **公开发布（M5）**：候选就绪前须核验至少一种公开分发路径并备齐 GPL 对应源码材料。

下一步第一项动作：独立会话复核 [M1 Go 复核](reviews/2026-10-11-m1-go-review.md)。
