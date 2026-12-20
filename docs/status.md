# 项目状态

更新日期：2026-12-20。当前阶段：**M4 双内核可行性调研与 M3 sing-box 维护（华为应用市场香港区、GitHub）**。M1 结论为 **Go（附条件）**，已经独立复核定稿（[M1 Go 复核](reviews/2026-10-11-m1-go-review.md)），进入 M2 的条件 C1–C12 列有责任与期限。

验收基线：[M1 Go 复核](reviews/2026-10-11-m1-go-review.md)依据提交 `4da913b` 的证据；各证据记录其实际源码与产物摘要，后续代码修改不继承其结论。

已证实事实：平台与控制 IPC 见[平台事实索引](research/platform-feasibility.md#已证实事实索引m1)，sing-box 与工具链见[内核事实索引](research/core-feasibility.md#已证实事实索引m1)。已接受的限制：后台时系统可单独终止 Extension（平台缺陷，不做保活）；OHOS Go 工具链已切换至官方 `openharmony-sig/ohos_golang_go` `release-branch.go1.26`（`d7907da0`，`go1.26.7`，[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)、[工具链证据](evidence/2026-11-28-ohos-go-126-upgrade.md)），`sing-box` 已升级至 `v1.14.7`（`36c518d8`，当前 ABI 见 [config/cores.json](../config/cores.json)，[内核升级证据](evidence/2026-12-01-sing-box-1147-pp-box-3.md)、[local DNS 证据](evidence/2026-12-01-phone-local-dns-pp-box-4.md)）。

[手机 VPN 隧道异常与修复验证](evidence/2026-12-19-vpn-tunnel-liveness.md)已补充手机异常清理与重连对照，已接入[停止扩展的有限重试](architecture.md#平台回调与资源所有权)。

## 当前任务

| ID | 状态 | 下一步 |
| --- | --- | --- |
| [M1-001](tasks/M1-001-vpn-spike.md) | done（2026-10-11） | IPv6 须按 [ADR 0008](decisions/0008-ipv6-bypass.md) 由 VPN 接管；移出项见任务完成结论 |
| [M1-002](tasks/M1-002-native-core-spike.md) | done（2026-10-11） | 剩余项已移入 M2 或转交 M1-001，见任务完成结论 |
| [M1-003](tasks/M1-003-distribution-feasibility.md) | in_progress | 个人主体与 GPL-3.0-or-later 已定；GitHub 源码、未签名 HAP、固定内核与 SBOM 已公开发布（[Releases](https://github.com/shpirt/proxypane/releases)），华为应用市场香港区已上架，见[渠道记录](tasks/M1-003-distribution-feasibility.md) |
| [M1-004](tasks/M1-004-ipc-spike.md) | done（2026-10-11） | 剩余项已移入 M2，见任务完成结论 |
| [M2-001](tasks/M2-001-project-baseline.md) | in_progress | 工程骨架、单内核打包检查、审阅制许可证清单与 SBOM、本地与托管 CI（含 PR #8 修正 `NOT RUN` 汇总）、性能预算已建立，独立复核 `PASS`；剩余耗电基线（`NOT RUN`，需功耗计量设备） |
| [M2-002](tasks/M2-002-session-coordinator.md) | in_progress | 会话协调、资源驱动、平台封装、Native 会话所有者、配置派生与正式 VpnExtensionAbility 组装（[首次端到端](evidence/2026-10-12-extension-e2e.md)）、平台应用名单切片（PR #10，复核 `PASS`）、两轮接口绑定实验（PR #13，[证据](evidence/2026-10-13-bind-escape.md)）、控制协议 v2 订阅/状态事件/1 Hz 流量/日志环与客户端恢复（PR #16，复核 `PASS`）、平板端回归与故障注入（[证据](evidence/2026-11-26-m2-device-regression.md)）、手机蜂窝 IPv6 端到端流量实测（[手机端证据](evidence/2026-11-30-phone-m3-ipv6.md)）、IPv6 `protect` 失败注入/Wi-Fi↔蜂窝 20 轮切网（[手机端深度验证证据](evidence/2026-12-01-phone-ipv6-deep-verify.md)），以及 PR #33 `clash_mode` 热切换与 `HarmonyNetworkMonitor` 防抖 `sessionResetNetwork()` 真机验证（[热切换证据](evidence/2026-12-01-phone-hot-mode-reset-network.md)）均已完成。C2 客户端结论：保留 ArkTS `LocalSocket` + 超时丢弃重连。长稳与边界真机回归（飞行模式/无网恢复、100 次启停、长期 RSS 等）按 2026-12-01 产品负责人决定暂缓 |
| [M2-003](tasks/M2-003-config-storage.md) | done（2026-11-26） | 存储逻辑、HarmonyOS 适配、正式应用接入、锁屏与去备份检查均已验证；全范围独立复核 `PASS`，6 项应修及密钥 ID 平板复验（[证据](evidence/2026-10-13-store-key-id.md)）已通过 PR #12 合并 |
| [M3-001](tasks/M3-001-profile-subscription.md) | in_progress | 已完成配置与订阅管理领域层（`ProfileManager` / `SubscriptionDownloader` / `ProfileStore.rollback`）、HarmonyOS HTTPS 下载适配、未知键诊断脱敏（N2）、基础管理界面、PR #32 白名单拾取与离线 `PpBoxCheckConfig` 内核校验（[真机验证](evidence/2026-12-01-phone-allowlist-checkconfig.md)）、`pp-box-4` `harmonyLocalTransport` 放开 `type: "local"` DNS（[local DNS 证据](evidence/2026-12-01-phone-local-dns-pp-box-4.md)；`dhcp`/`mdns` 仍拒绝），以及 PR #61 在线订阅/配置无感更新（仅当前运行配置内容变化时触发重载/重连） |
| [M3-002](tasks/M3-002-mobile-ui.md) | done（2026-12-01） | 已完成 Slice 1–4（`CoreDescriptor` 12/12 能力、`UiFormat`、`pp-box-2` 运行时节点/测速、`VpnNotification`、初版诊断报告（现行行为见 [M3-008](tasks/M3-008-log-improvements.md)）、关于/隐私/许可卡片、以及 `SessionPreferences` 策略与节点选择持久化，主机 12/12 严格 CI 含 86+17 突变与正式构建 `1b4ab0ee…` 67 包 SBOM `PASS`）；[手机端基础实测](evidence/2026-11-30-phone-m3-ipv6.md)与[策略持久化/通知清理复验](evidence/2026-12-01-phone-policy-persist-notify.md)及产品负责人手工深色模式核验均已 `PASS`，0 崩溃 |
| [M3-003](tasks/M3-003-routing-dns.md) | done（2026-12-01） | 已完成 `RoutingPolicy`、`StartArgs.policy` 契约、`deriveSingBox`（`rule`/`global`/`direct` 与 `dns.strategy`，保留 `hijack-dns`/`reject`/`block` 安全规则，不猜测歧义 `global` 出站）、UI 受控重连切换、主机 9/9 严格 CI、74+15 项突变对照、正式构建（`6201bab1…` 67 包 SBOM）、[平板真机实测](evidence/2026-11-28-m3-003-routing-dns.md)（Wi-Fi IPv4）、[手机蜂窝 IPv6 实测](evidence/2026-11-30-phone-m3-ipv6.md)及[手机端深度验证](evidence/2026-12-01-phone-ipv6-deep-verify.md)（真实 VLESS+Reality 节点 IPv6 转发 `rule`/`global` + `ipv6_only`、节点测速、IPv6 `protect` 失败注入与 Wi-Fi↔蜂窝 20 轮连续切网 20/20 通过，0 崩溃） |
| [M3-004](tasks/M3-004-ui-redesign.md) | in_progress | Slices 1–5 模块化拆分与后续体验优化已合入 `main`（PR #56/#57 隐私脱敏收紧、PR #58 `HomeTab` 极简双卡重构、PR #59 平板与多窗口自适应布局、PR #60 分应用代理与选择器、PR #62 HarmonyOS 原生弹簧动效；手机与平板真机已同步安装验证）；`1.2x` 大字号与 `urltest` 自动标签专项补测仍为 `NOT RUN` |
| [M3-005](tasks/M3-005-adaptive-ui.md) | in_progress | 四个一级页、关于与连接管理已完成双端布局复验。双端已复查离线日志和应用分流布局。按[下一步](tasks/M3-005-adaptive-ui.md#下一步)补测在线交互与失败路径 |
| [M3-006](tasks/M3-006-quality-audit.md) | in_progress | [配置重载与旧订阅响应修复](evidence/2026-12-13-m3-006-static-fixes.md)已通过主机回归和签名构建，未装机。[入口拆分](tasks/M3-006/entry-state.md)待验证连接记录移除时详情自动收起。名单内浏览器未取得代理响应 |
| [M3-008](tasks/M3-008-log-improvements.md) | in_progress | 真机核对进程历史分组、缺失提示、复制和导出，待独立复核 |
| [M3-009](tasks/M3-009-internationalization.md) | in_progress | 三语界面与英文诊断包已实现，待系统语言切换补测与独立复核 |
| [M3-010](tasks/M3-010-singbox-profile-hardening.md) | in_progress | 混合端口与跨配置出口已补回归，待独立复核。[同网段选路](tasks/M3-006-quality-audit.md#同网段选路专项)单独跟进 |
| [M3-011](tasks/M3-011-ui-automation.md) | in_progress | T5 本地严格主机 CI、普通包与测试包构建、专用手机模拟器抽测 PASS，待整体复核 |
| [M4-001](tasks/M4-001-dual-core-feasibility.md) | in_progress | [A 双库加载](evidence/2026-12-17-dual-core-load.md) 手机、平板 PASS。[B 隔离进程时序与真实会话任务移除](evidence/2026-12-17-dual-core-exit.md) PASS，结束 UIAbility 后附着原探针实例 FAIL。[C 标准子进程](evidence/2026-12-17-dual-core-offline.md) 手机 FAIL，平板 sing-box 校验 PASS。手机同包两个 VPN Extension 共用进程，暂停校验迁移。[D 应用重启换核](evidence/2026-12-18-dual-core-restart.md) 双端探针 PASS。[E 原版解析无副作用](evidence/2026-12-18-mihomo-offline.md) FAIL，[固定地理库补测](evidence/2026-12-18-mihomo-offline.md#补测固定地理数据库)双端解析 PASS，热进程识别损坏 DAT FAIL。[F 最小控制](evidence/2026-12-20-mihomo-control.md)主机、平板 PASS，配置替换后须重新获取分组。[单核基线](evidence/2026-12-20-sing-box-baseline.md)主机、平板模拟器和真机停启 PASS。在线交叉导入及双核转发 NOT RUN |
| [M4-004](tasks/M4-004-ui-session-decoupling.md) | done | 会话解耦 S0–S4 已完成，主机、平板模拟器、[平板真机](evidence/2026-12-20-ui-session.md)与独立复核 PASS |
| [M4-005](tasks/M4-005-ui-session-ownership.md) | done（2026-12-20） | UI 会话职责拆分与停止竞争修复完成，[集成验收与独立复核](evidence/2026-12-20-ui-session-ownership.md) PASS |
| [M4-006](tasks/M4-006-profile-validation.md) | done（2026-12-20） | 配置与校验边界已收拢，[集成验收与独立复核](evidence/2026-12-20-profile-validation.md) PASS |
| [M4-007](tasks/M4-007-core-runtime.md) | in_progress | L0 模型与 [L1 主机、构建及平板装载验证](evidence/2026-12-20-core-loading.md) PASS，待复核 L1 后进入 L2 |

[M3-007 配置管理收尾](tasks/M3-007-profile-storage.md) 已完成。

## 受影响的里程碑

- **正式工程与编译隔离**（[路线图](roadmap.md#首批任务)）：已开始（M2-001）；当前构建标签以 [config/cores.json](../config/cores.json) 为准，QUIC 构建验证见[证据](evidence/2026-12-07-sing-box-with-quic.md)；性能预算在采样基线后固定。
- **会话协调器与平台契约**：可实现已证实的启停、进程死亡、快照+事件与逐 socket 保护，控制通道按 [ADR 0007](decisions/0007-control-channel-v2.md) 的 v2 实现；隧道计划始终声明 IPv6 并以 `fe80::` 为 IPv6 路由网关（ADR 0008）。
- **配置持久化与敏感数据边界**：见 M2-003；已接入正式应用。
- **双内核与发布**：当前产物仍只有 sing-box。双核目标、交付依赖及验收见[路线图](roadmap.md#双内核交付顺序)。

服务端计数和分应用转发按 [M3-006](tasks/M3-006-quality-audit.md#阻塞与下一步) 单独补测。另需补测 [M3-005](tasks/M3-005-adaptive-ui.md) 双端剩余交互与失败路径。继续跟进 GitHub 公开版本反馈并发布修复，按需推进 `M3-004` 剩余 `NOT RUN` 补测及 `M5` 发布门禁演练。公开附件的版本与校验值以 [Releases](https://github.com/shpirt/proxypane/releases) 为准。
