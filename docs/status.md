# 项目状态

更新于 2026-12-23，熄屏清理调整以 `main` 的 `515cfab` 为基线。任务依赖见[路线图](roadmap.md)，版本与安装渠道见[README](../README.md)。

## 当前任务

**维护 sing-box 单核版本，跟进真实会话和诊断边界。** [日志与本地诊断](tasks/M3-016-log-diagnostics.md)五批改动已通过 [#146](https://github.com/shpirt/proxypane/pull/146)、[#147](https://github.com/shpirt/proxypane/pull/147)、[#148](https://github.com/shpirt/proxypane/pull/148)、[#149](https://github.com/shpirt/proxypane/pull/149)、[#150](https://github.com/shpirt/proxypane/pull/150) 合入主线。正式应用仍使用进程历史和内存环。记录边界见[日志开发指南](logging.md)。设备验收范围按各项证据中的构建和场景判断。

- 0.1.6 的[配置校验](https://github.com/shpirt/proxypane/pull/156)、[进程交接](https://github.com/shpirt/proxypane/pull/157)、[节点偏好重放](https://github.com/shpirt/proxypane/pull/158)、[会话互斥](https://github.com/shpirt/proxypane/pull/159)和[运行时刷新保护](https://github.com/shpirt/proxypane/pull/160)已合入主线。组合版手机和平板模拟器 N01、N03、P05、H01、H02 PASS。[候选发布](https://github.com/shpirt/proxypane/pull/155)暂停，待重新验证。
- [熄屏清理](architecture.md#配置派生与-extension-组装)改用单次调用，构建需使用[新登记的内核与头文件](../config/cores.json)。新内核真机熄屏、后台网络和功耗验证 NOT RUN。
- 遇到异常时，先记录触发动作、网络环境、系统 VPN 指示与首页状态，再结合进程日志核对。参照[手机隧道异常对照](evidence/2026-12-19-vpn-tunnel-liveness.md)，区分通道失联、隧道失效和进程退出。
- [M4-007](tasks/M4-007-core-runtime.md) 完成单核范围的验收与独立复核。[L4](evidence/2026-12-20-core-runtime.md) 的真实请求、重启和手动重连只在平板验证。手机同项验收及长期稳定性 NOT RUN。
- [首次授权建连修正](evidence/2026-12-20-vpn-authorization.md)已在平板隔离包验证。第二实现按[交付顺序](roadmap.md#双内核交付顺序)另行评审。

## 尚未关闭的任务

### 进行中

| 任务 | 下一项有价值的检查 |
| --- | --- |
| [M3-016 日志与诊断](tasks/M3-016-log-diagnostics.md) | [第五批验收与复核](evidence/2026-12-23-log-reliability.md)已补充[配置存储与并发清空回归](evidence/2026-12-23-log-reliability.md#外部审核返修)。后续关注真实 VPN 并发重载与断链。[沙箱选型已结束](evidence/2026-12-23-hilog-sandbox.md#限制与决策)，无需重复尝试本地安装。 |
| [M2-002 会话](tasks/M2-002-session-coordinator.md#限制与下一步) | 准备定向故障构建，验证保护调用阻塞时断开连接。 |

### 等待条件

以下任务标记为 `blocked`。条件满足后按表中范围恢复。

| 任务 | 恢复条件 |
| --- | --- |
| [M2-001 工程基线](tasks/M2-001-project-baseline.md#阻塞与下一步) | 具备功耗计量设备后补耗电基线。 |
| [M3-001 订阅](tasks/M3-001-profile-subscription.md#阻塞与下一步) | 可控 HTTPS 响应与隔离扩展故障构建分别就绪后验证修订和配置守卫。 |
| [M3-006 质量](tasks/M3-006-quality-audit.md#阻塞与下一步) | [入口子任务](tasks/M3-006/entry-state.md#证据)已完成。还需服务端计数和可观察的代理及目的端。 |
| [M4-001 隔离实验](tasks/M4-001-dual-core-feasibility.md#恢复条件) | 第二实现评估恢复后先解决离线校验的资源与状态副作用。 |

## 已完成的工作包

- [临时工程构建](workflow.md#构建复用与清理)的 Hvigor 守护进程检查 PASS。普通 HAP、UI 双包及候选包构建后未观察到新增守护进程。临时副本编译失败和中断后，暂存目录均已回收，原 UI 包可复用。本轮模拟器与设备验证 NOT RUN。

- [M3-015 配置卡片](tasks/M3-015-profile-cards.md)已完成[B′ 选中态精修、双端模拟器验收与整分支独立复核](evidence/2026-12-22-profile-cards.md#配置卡片分层复验)。后续返修见[应用分流并发复验](evidence/2026-12-22-profile-cards.md#应用分流并发复验)。
- [M3-014 状态管理 V2](tasks/M3-014-state-audit.md) 已合入主线。[偏好升级与回归](evidence/2026-12-22-v2-storage.md)覆盖双端模拟器和平板普通调试包。
- [M3-013 连接快照刷新](tasks/M3-013-connection-refresh.md) 已完成，见[同 ID 更新和滑动复验](evidence/2026-12-21-connection-refresh.md)。
- [M3-012 静态检查](tasks/M3-012-static-checks.md)已接入主机 CI 和本地 DevEco 检查，见[验收与复审](evidence/2026-12-21-static-checks.md)。

- [M4-010 会话有界探索](tasks/M4-010-session-exploration.md)已完成[两轮连接、取消与补清理验证](evidence/2026-12-21-session-exploration.md)。
- [M4-009 会话并发验证](tasks/M4-009-session-interleavings.md)已完成[主机回放与负向对照](evidence/2026-12-21-session-interleavings.md)。
- M1 [附条件 Go](reviews/2026-10-11-m1-go-review.md) 覆盖 [M1-001 平台](tasks/M1-001-vpn-spike.md)、[M1-002 数据路径](tasks/M1-002-native-core-spike.md) 和 [M1-004 控制通道](tasks/M1-004-ipc-spike.md)。[M1-003 分发](tasks/M1-003-distribution-feasibility.md#验收与证据)已有公开版本依据，逐版资格仍由 M5 核验。
- 配置与界面基线包括 [M2-003 存储](tasks/M2-003-config-storage.md)、[M3-002 手机界面](tasks/M3-002-mobile-ui.md)、[M3-003 路由与 DNS](tasks/M3-003-routing-dns.md) 和 [M3-007 存储迁移](tasks/M3-007-profile-storage.md)。当前存储策略以[架构](architecture.md)和后续迁移记录为准。
- [M3-004 界面](tasks/M3-004-ui-redesign.md)、[M3-005 自适应](tasks/M3-005-adaptive-ui.md)、[M3-008 日志](tasks/M3-008-log-improvements.md)、[M3-009 国际化](tasks/M3-009-internationalization.md)、[M3-010 配置派生](tasks/M3-010-singbox-profile-hardening.md)、[M3-011 UI 自动化](tasks/M3-011-ui-automation.md)已按交付范围收尾，见[复核与隔离实测](evidence/2026-12-20-q1-close.md)。
- 单核解耦依次完成 [M4-004 会话决策](tasks/M4-004-ui-session-decoupling.md)、[M4-005 执行职责](tasks/M4-005-ui-session-ownership.md)、[M4-006 配置校验](tasks/M4-006-profile-validation.md) 和上文的 M4-007。[M4-008 UI 会话状态](tasks/M4-008-ui-session-state.md#p5-整体复核与验收)已完成独立复核及回归。

## 受影响的里程碑

M3 继续维护 sing-box。M4 的[进程隔离决策](decisions/0015-dual-core-process-isolation.md)只在单核应用和独立探针各自的范围内得到验证。M5 按[发布前门禁](testing.md#公开发布前门禁)逐版验收。

平台与内核限制见[平台事实](research/platform-feasibility.md#已证实事实索引m1)和[内核事实](research/core-feasibility.md#已证实事实索引m1)。当前固定版本、ABI 与构建标签见[内核清单](../config/cores.json)。
