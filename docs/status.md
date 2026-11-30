# 项目状态

更新日期：2026-11-30。当前阶段：**M2 工程基线**。M1 结论为 **Go（附条件）**，已经独立复核定稿（[M1 Go 复核](reviews/2026-10-11-m1-go-review.md)），进入 M2 的条件 C1–C12 列有责任与期限。

验收基线：[M1 Go 复核](reviews/2026-10-11-m1-go-review.md)依据提交 `4da913b` 的证据；各证据记录其实际源码与产物摘要，后续代码修改不继承其结论。

已证实事实：平台与控制 IPC 见[平台事实索引](research/platform-feasibility.md#已证实事实索引m1)，sing-box 与工具链见[内核事实索引](research/core-feasibility.md#已证实事实索引m1)。已接受的限制：后台时系统可单独终止 Extension（平台缺陷，不做保活）；OHOS Go 工具链已切换至官方 `openharmony-sig/ohos_golang_go` `release-branch.go1.26`（`d7907da0`，`go1.26.7`，[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)、[工具链证据](evidence/2026-11-28-ohos-go-126-upgrade.md)），`sing-box` 已升级至 `v1.14.6`（`a713aee3`，[内核升级证据](evidence/2026-11-28-sing-box-1146-upgrade.md)）。

## 当前任务

| ID | 状态 | 下一步 |
| --- | --- | --- |
| [M1-001](tasks/M1-001-vpn-spike.md) | done（2026-10-11） | IPv6 须按 [ADR 0008](decisions/0008-ipv6-bypass.md) 由 VPN 接管；移出项见任务完成结论 |
| [M1-002](tasks/M1-002-native-core-spike.md) | done（2026-10-11） | 剩余项已移入 M2 或转交 M1-001，见任务完成结论 |
| [M1-003](tasks/M1-003-distribution-feasibility.md) | blocked，缺首发市场选择；不属 M1 出口 | 产品负责人选择首发市场后核验资格，M5 候选就绪前必须完成（[ADR 0010](decisions/0010-sing-box-first-and-optional-clash.md)） |
| [M1-004](tasks/M1-004-ipc-spike.md) | done（2026-10-11） | 剩余项已移入 M2，见任务完成结论 |
| [M2-001](tasks/M2-001-project-baseline.md) | in_progress | 工程骨架、单内核打包检查、审阅制许可证清单与 SBOM、本地与托管 CI（含 PR #8 修正 `NOT RUN` 汇总）、性能预算已建立，独立复核 `PASS`；剩余耗电基线（`NOT RUN`，需功耗计量设备） |
| [M2-002](tasks/M2-002-session-coordinator.md) | in_progress | 会话协调、资源驱动、平台封装、Native 会话所有者、配置派生与正式 VpnExtensionAbility 组装（[首次端到端](evidence/2026-10-12-extension-e2e.md)）、平台应用名单切片（PR #10，复核 `PASS`）、两轮接口绑定实验（PR #13，[证据](evidence/2026-10-13-bind-escape.md)）、控制协议 v2 订阅/状态事件/1 Hz 流量/脱敏日志环与客户端恢复（PR #16，复核 `PASS`）及平板端回归与故障注入（[证据](evidence/2026-11-26-m2-device-regression.md)：v2 事件/流量/日志、`core_start_failed`、35 秒后台与故障构建约 20 小时跨夜存活、10 秒空闲自停、`:vpn` SIGKILL 恢复、`fe80::` 路由无误、C3 其它应用默认路由与 VPN DNS、C4 UDP/UDP DNS 平台保护失败不外发，本次修正复核 `PASS`）均已完成。C2 客户端结论：保留 ArkTS `LocalSocket` + 超时丢弃重连。剩余 `NOT RUN`：环境受限项（IPv6 流量/保护失败、蜂窝切网、手机与首次拒权弹窗）及尚未执行项（阻塞保护重叠断开与 C4 停后门禁、飞行模式/无网恢复、不同 uid 拒绝、`cache.db` 落盘核查与长期 RSS 基线） |
| [M2-003](tasks/M2-003-config-storage.md) | done（2026-11-26） | 存储逻辑、HarmonyOS 适配、正式应用接入、锁屏与去备份检查均已验证；全范围独立复核 `PASS`，6 项应修及密钥 ID 平板复验（[证据](evidence/2026-10-13-store-key-id.md)）已通过 PR #12 合并 |
| [M3-001](tasks/M3-001-profile-subscription.md) | in_progress | 已完成配置与订阅管理领域层（`ProfileManager` / `SubscriptionDownloader` / `ProfileStore.rollback`）、HarmonyOS HTTPS 下载适配、VPN 活动期间守卫、未知键诊断脱敏（N2）与基础管理界面，第 1 轮复核全部意见（B1/B2 与 N1–N6）已修正，第 2 轮独立技术复核 `PASS`（`0bf224e`，0 阻塞项）；主机 9/9 严格 CI、55+15 项突变对照、正式构建（`dedb274a…`）与隔离签名装机（`f82b3cf3…`）均已通过；`6ebca17` 与 `0bf224e` 平板真机已覆盖非 HTTPS/HTTPS 重定向/非 JSON 拦截、N2 与 B2 递归键脱敏、VPN 活动期拦截与连接/断开/删除（[证据](evidence/2026-11-27-m3-001-profile-subscription.md)），B1 `:vpn` `SIGKILL` 故障补测与可控 HTTPS JSON 成功拉取/更新/界面回滚为 `NOT RUN` |
| [M3-002](tasks/M3-002-mobile-ui.md) | in_progress | 已完成 Slice 1（`CoreDescriptor` 12 项能力矩阵、`UiFormat`、四页签 UI，复核 `PASS`）、Slice 2（`pp-box-2` 运行时节点组列表/手动切节点/受保护 socket 延迟测速、[平板真机实测](evidence/2026-11-28-m3-002-pp-box-2.md)与独立复核 `b9c5ec1` 全部 `PASS`）及 Slice 3（`VpnNotification` 契约/串行控制器、`HarmonyNotificationPort`、深浅色语义配色与无障碍/大字号换行优化，主机 12/12 严格 CI 含 80+17 突变与正式构建 `397a734b…` 67 包 SBOM `PASS`）；真机系统通知与手机真机截图为 `NOT RUN` |
| [M3-003](tasks/M3-003-routing-dns.md) | in_progress | 已完成 `RoutingPolicy`、`StartArgs.policy` 契约、`deriveSingBox`（`rule`/`global`/`direct` 与 `dns.strategy`，保留 `hijack-dns`/`reject`/`block` 安全规则，不猜测歧义 `global` 出站）、UI 受控重连切换、主机 9/9 严格 CI、74+15 项突变对照、正式构建（`6201bab1…` 67 包 SBOM）与[平板真机实测](evidence/2026-11-28-m3-003-routing-dns.md)（`rule`/`global`/`direct` 流量对照、安全规则保留、纯直连禁用 `global` 与断开清理全部 `PASS`，0 崩溃）；IPv6 与蜂窝网络下策略切换为 `NOT RUN` |

## 受影响的里程碑

- **正式工程与编译隔离**（[路线图](roadmap.md#首批任务)）：已开始（M2-001）；sing-box 构建标签含 `with_clash_api`、`with_utls`；性能预算在采样基线后固定。
- **会话协调器与平台契约**：可实现已证实的启停、进程死亡、快照+事件与逐 socket 保护，控制通道按 [ADR 0007](decisions/0007-control-channel-v2.md) 的 v2 实现；隧道计划始终声明 IPv6 并以 `fe80::` 为 IPv6 路由网关（ADR 0008）。
- **配置持久化与敏感数据边界**：见 M2-003；已接入正式应用。
- **公开发布（M5）与可选 Clash 扩展（M4）**：按 [ADR 0010](decisions/0010-sing-box-first-and-optional-clash.md)，首版优先完整接入 `sing-box` 并完成全部应用功能与真机验收后直接推进 `M5`（候选就绪前须核验至少一种公开分发路径并备齐 GPL 对应源码材料）；Clash 家族（`M4`）调整为可选后置扩展，不阻塞 `M5`。

下一步第一项动作：在已连接的真机上补测 M2/M3 剩余 `NOT RUN` 项（含系统通知、手机界面截图、IPv6/蜂窝切网等）并完善 `sing-box` 完整应用功能，随后推进 `M5` 公开发布准备。
