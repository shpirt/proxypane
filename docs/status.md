# 项目状态

更新于 2026-12-20，代码基线为 `main` 的 [PR #127](https://github.com/shpirt/proxypane/pull/127) 合并提交 `160d257`。任务依赖见[路线图](roadmap.md)，版本与安装渠道见[README](../README.md)。

## 当前任务

**观察单核版本的日常稳定性，暂缓接入第二内核。** 当前应用只打包 sing-box。手机和平板均已覆盖安装上述基线的普通调试包，保留原应用数据。安装时只验证了启动，随后单独完成[双端在线交互复测](evidence/2026-12-20-q1-device.md)。

- 遇到异常时，先记录触发动作、网络环境、系统 VPN 指示与首页状态，再结合进程日志核对。参照[手机隧道异常对照](evidence/2026-12-19-vpn-tunnel-liveness.md)，区分通道失联、隧道失效和进程退出。
- [M4-007](tasks/M4-007-core-runtime.md) 完成单核范围的验收与独立复核。[L4](evidence/2026-12-20-core-runtime.md) 的真实请求、重启和手动重连只在平板验证。手机同项验收及长期稳定性 NOT RUN。
- 优先处理可以离线核对的复审缺口。会中断连接、改系统设置或接触真实日志的项目留到隔离环境。第二实现按[交付顺序](roadmap.md#双内核交付顺序)另行评审。

## 尚未关闭的任务

### 待复核与按需回归

以下任务保留 `in_progress`。已合并的代码按具体缺口复核，无需逐个恢复旧版安装包。

| 任务 | 下一项有价值的检查 |
| --- | --- |
| [M3-011 UI 自动化](tasks/M3-011-ui-automation.md#第二轮独立复核与清理对照) | 核对清理修正 `4a5700c` 的独立复审结论。 |
| [M3-010 配置派生](tasks/M3-010-singbox-profile-hardening.md#验收) | 复核混合端口和跨配置出口语义。实际转发共用 M3-006 的环境。 |
| [M3-008 日志](tasks/M3-008-log-improvements.md#验证边界与下一步) | 复核公共接口。使用合成日志核对剪贴板和 ZIP，保留用户日志。 |
| [M3-009 国际化](tasks/M3-009-internationalization.md#验收) | 平板冷启动已测。补手机冷启动、编辑表单时切换系统语言及接口复核。 |
| [M2-002 会话](tasks/M2-002-session-coordinator.md#限制与下一步) | 首次拒权、在途保护与断开重叠需隔离验证。长稳专项按原决定暂缓。 |
| [M3-005 自适应](tasks/M3-005-adaptive-ui.md#下一步) | 补原始空日志返回及多配置在线切换失败。首次授权与会话测试共用。 |
| [M3-004 界面](tasks/M3-004-ui-redesign.md#阻塞与下一步) | 结合节点页回归测系统大字号与测速组标签。全断和清空历史只用隔离会话。 |
| [M1-003 分发](tasks/M1-003-distribution-feasibility.md#验收与证据) | 按版本补齐渠道与许可依据，发布操作归 M5。 |

### 等待条件

以下任务标记为 `blocked`。条件满足后按表中范围恢复。

| 任务 | 恢复条件 |
| --- | --- |
| [M2-001 工程基线](tasks/M2-001-project-baseline.md#阻塞与下一步) | 具备功耗计量设备后补耗电基线。 |
| [M3-001 订阅](tasks/M3-001-profile-subscription.md#阻塞与下一步) | 可控 HTTPS 响应与隔离扩展故障构建分别就绪后验证修订和配置守卫。 |
| [M3-006 质量](tasks/M3-006-quality-audit.md#阻塞与下一步) | [入口子任务](tasks/M3-006/entry-state.md#证据)已完成。还需服务端计数和可观察的代理及目的端。 |
| [M4-001 隔离实验](tasks/M4-001-dual-core-feasibility.md#恢复条件) | 第二实现评估恢复后先解决离线校验的资源与状态副作用。 |

## 已完成的工作包

- M1 [附条件 Go](reviews/2026-10-11-m1-go-review.md) 覆盖 [M1-001 平台](tasks/M1-001-vpn-spike.md)、[M1-002 数据路径](tasks/M1-002-native-core-spike.md) 和 [M1-004 控制通道](tasks/M1-004-ipc-spike.md)。分发资格另行核验。
- 配置与界面基线包括 [M2-003 存储](tasks/M2-003-config-storage.md)、[M3-002 手机界面](tasks/M3-002-mobile-ui.md)、[M3-003 路由与 DNS](tasks/M3-003-routing-dns.md) 和 [M3-007 存储迁移](tasks/M3-007-profile-storage.md)。当前存储策略以[架构](architecture.md)和后续迁移记录为准。
- 单核解耦依次完成 [M4-004 会话决策](tasks/M4-004-ui-session-decoupling.md)、[M4-005 执行职责](tasks/M4-005-ui-session-ownership.md)、[M4-006 配置校验](tasks/M4-006-profile-validation.md) 和上文的 M4-007。

## 受影响的里程碑

M3 继续维护 sing-box。M4 的[进程隔离决策](decisions/0015-dual-core-process-isolation.md)只在单核应用和独立探针各自的范围内得到验证。M5 按[发布前门禁](testing.md#公开发布前门禁)逐版验收。

平台与内核限制见[平台事实](research/platform-feasibility.md#已证实事实索引m1)和[内核事实](research/core-feasibility.md#已证实事实索引m1)。当前固定版本、ABI 与构建标签见[内核清单](../config/cores.json)。
