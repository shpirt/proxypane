# M3-002：连接、节点与运行状态手机界面

> 本任务中的日志脱敏与诊断复制记录对应当时版本。当前内核日志与导出行为见 [M3-008](M3-008-log-improvements.md)。

- 状态：done（2026-12-01；已完成 Slice 1–4 全部主机/构建校验、12/12 能力升级、`SessionPolicy`/节点选择持久化、手机端四页签/脱敏诊断/关于页/系统通知/强杀重开通知清理/策略重启持久化实测，以及产品负责人深色模式真机核验）
- 负责人：UI 与应用集成负责人
- 依赖：M2-001、M2-002、M3-001
- 关联：[项目章程 P02/P03/P05](../project-charter.md#首版范围)、[架构 CoreAdapter 与状态机](../architecture.md#coreadapter-行为约定-v1提案)、[路线图](../roadmap.md#首批任务)

## 目标与范围

交付基于统一契约（`modules/contract`）的手机优先四页签界面（连接 / 配置 / 节点 / 日志），确保所有界面状态源自控制通道与 `CoreDescriptor` 能力矩阵：

- Slice 1（本轮已交付）：
  - `modules/contract/CoreDescriptor.ts`：定义 12 项能力矩阵与 `isControlEnabled()` 门禁（仅 `linked && support === 'supported'` 允许启用对应控件；`unverified` 与 `unsupported` 均禁用）。
  - `modules/contract/UiFormat.ts`：64 位无损字节与速率格式化（`BigInt`）、`HH:MM:SS` 时长格式化、控制通道/会话状态文案、按钮门禁（`canStartConnection`/`canCancelConnection`/`canStopConnection`）与脱敏用户错误映射（`describeUserError`，未知码不回显原文）。
  - `apps/harmony/vpn/CoreSelection.ts`：`buildCoreDescriptor()` 将 `pp-box-1` 原生信息映射为真实能力声明（`tunFd`/`egressBypass`/`tcp`/`udp`/`traffic` 为 `supported`，`ipv6`/`networkChange` 为 `unverified`，`dnsPolicy`/`routingModes`/`groups`/`nodeSelection`/`probe` 为 `unsupported`）。
  - `apps/harmony/entry/src/main/ets/pages/Index.ets`：四页签移动优先布局（`连接` / `配置` / `节点` / `日志`），`connectBusy` 与 `stopBusy` 分离以支持启动中取消（P02），按 `CoreDescriptor` 禁用未接入的节点组与探测控件（不伪造节点），并包含 M3-001 复核 N7（`url_unreadable` 刷新失败立即刷新列表显露 `Fix URL`）。
- Slice 2（本轮交付 `pp-box-2` 运行时控制；通知与手机复测仍为 `NOT RUN`）：
  - Go 包装与所有权（`native/cores/sing-box/session_owner.go.fixture`、`spikes/sing-box/box_session.go.fixture`）：升级至 `pp-box-2` ABI（新增 `PpBoxListGroups`、`PpBoxSelectNode`、`PpBoxProbe`，无任何监听端口）；`sessionOwner.withRunning` 与 `close()` 协同取消在途探测并保留不确定清理保护；使用 `urltest.URLTest` 复用逐 socket 保护链路。
  - C++ / Node-API 桥接（`native/bridge/`、`native/cores/sing-box/core_adapter.cpp`）：新增 `sessionGroups`、`sessionSelectNode`、`sessionProbe` 异步工作线程调用与原生主机场景测试。
  - 控制协议 v2、`ExtensionHost`、`ControlSessionClient` 与 `CoreSelection`：新增 `groups`（分页）、`select`、`probe` 方法与严格字段校验、`probeInFlight` 互斥及探测长超时；`CoreSelection` 切换至 `pp-box-2`，启用 `groups`/`nodeSelection`/`probe`。
  - `节点` 页签 UI（`apps/harmony/entry/src/main/ets/pages/Index.ets`）：支持连接态自动加载策略组、`selector` 节点切换、HTTPS 目标测速及延迟展示，不向 `hilog` 泄漏 URL 或节点标识。
- Slice 3（本轮交付系统通知、深浅色主题与无障碍/字号适配；真机通知与手机截图仍为 `NOT RUN`）：
  - 平台无关通知契约与串行控制器（`modules/contract/VpnNotification.ts`）：提供 `projectVpnNotification`（对 `coreId` 脱敏且仅覆盖活动会话状态）、`VpnNotificationController`（串行化 `publish`/`cancel` 队列防止慢发布与断开竞态、启动 `reconcileStartup` 清理残留通知、权限门控与去重）。
  - HarmonyOS API 26 通知适配（`apps/harmony/entry/src/main/ets/notification/HarmonyNotificationPort.ets`）：封装 `notificationManager` 权限查询/引导/设置页、`SlotType.SERVICE_INFORMATION` 发布、`wantAgent` 回到 `EntryAbility`（不自动重连）及 `cancel` 幂等处理（忽略 `1600007`）；不添加不支持的 `isOngoing`/`isUnremovable` 或多余权限。
  - 深浅色语义配色与无障碍/大字号适配（`apps/harmony/entry/src/main/resources/{base,dark}/element/color.json`、`Index.ets`）：替换全部硬编码颜色为 `$r('app.color.*')` 语义资源，补充按钮/开关 `accessibilityText`，并将 DNS 策略与配置操作行改为 `Flex({ wrap: FlexWrap.Wrap })`，在连接卡片新增独立的系统通知状态行与授权引导按钮。
- Slice 4（本轮交付 UI 产品化收口、脱敏诊断报告复制与关于/隐私/许可卡片；真机复测仍为 `NOT RUN`）：
  - 脱敏诊断报告契约（`modules/contract/DiagnosticReport.ts`）：提供 `sanitizeDiagnosticText` 与 `buildDiagnosticReport`，剥离控制字符、URL 凭据/查询串/片段及常见键值对凭据，限制最近 40 条日志与 8192 字符上限，不导出配置名称或节点凭据。
  - UI 产品化与关于页（`apps/harmony/entry/src/main/ets/control/ControlRevision.ets`、`Index.ets`）：统一四页签中文操作文案与错误提示（保留全部控件测试 ID），默认折叠 M2 调试用的 `高级连通性诊断`（HTTP 探针），在「日志与关于」页签新增 `复制诊断`（写入系统剪贴板）及「关于、隐私与开源许可」卡片（应用版本、内核版本、无官方关联声明、本地加密存储与无系统级 kill switch 边界、GPL-3.0-or-later 与 SBOM 说明）。

## 验收

- [x] `CoreDescriptor` 与 `isControlEnabled` 仅在 `linked === true && support === 'supported'` 时启用控件，`unsupported` 与 `unverified` 均禁用（主机测试与突变对照 `PASS`）。
- [x] `UiFormat` 支持 64 位无损流量格式化（含进位不溢出 `1024`）、连接时长、IPC `disconnected`/`syncing` 独立状态与不断开禁用、启动中 `Cancel` 门禁与未知错误码脱敏（主机测试与突变对照 `PASS`）。
- [x] `pp-box-2` 可复现构建、C++/N-API 桥接、控制协议 v2、`ExtensionHost` 与 `ControlSessionClient` 节点组/选节点/测速通过主机严格 CI（9/9）、`tests/session/run_mutations.py`（68/68）、`tests/profile/run_mutations.py`（15/15）与正式 HAP 打包检查（67 包 SBOM）。
- [x] 平板四页签及 `pp-box-2` 运行时节点控制真机走查（[Slice 1 平板证据](../evidence/2026-11-27-m3-002-mobile-ui.md)、[Slice 2 平板证据](../evidence/2026-11-28-m3-002-pp-box-2.md)）：`selector`/`urltest` 加载、切换 `block-out` 阻断与切回 `direct-b` 恢复 HTTP 200、受保护 socket 延迟测速与断开清理全部 `PASS`，0 崩溃。
- [x] Slice 1 与 Slice 2 独立技术复核均已 `PASS`（Slice 1：`75b84fd`；Slice 2：`b9c5ec1`，0 阻塞项、1 项轻微非阻塞 N1）。
- [x] Slice 3 系统通知契约/控制器、HarmonyOS API 26 `NotificationKit` 适配、深浅色语义资源与无障碍/换行优化通过主机严格 CI（10/10）、`tests/session/run_mutations.py`（80/80）、`tests/profile/run_mutations.py`（17/17）与正式 HAP/SBOM 构建（`PASS`），独立技术复核 `f091dd6` `PASS`（0 阻塞项）。
- [x] Slice 4 脱敏诊断报告契约（`DiagnosticReport`）、中文界面统一、调试探针折叠与「关于、隐私与开源许可」卡片通过主机严格 CI（10/10）、`tests/session/run_mutations.py`（83/83）、`tests/profile/run_mutations.py`（17/17）与正式 HAP/SBOM 构建（`PASS`）。
- [x] Slice 3/4 手机端真机验收（[手机端证据](../evidence/2026-11-30-phone-m3-ipv6.md)）：四页签与大字号换行、`#about-card`、脱敏诊断报告剪贴板复制、系统通知权限开启/展示/更新/点击回前台及断开移除均已 `PASS`，0 崩溃。
- [x] Slice 3/4 收尾与持久化项（[2026-12-01 手机端复验证据](../evidence/2026-12-01-phone-policy-persist-notify.md)）：`CoreSelection` 12/12 能力就绪、`SessionPreferences` 策略持久化跨 `aa force-stop` 复测通过、`aa force-stop` 强杀重开自动取消残留通知 `1001` 通过、产品负责人手工确认手机深色模式显示正常（`PASS`）。

## 证据

| 验收项 | 命令或操作 | 结果 | 证据 |
| --- | --- | --- | --- |
| 本地严格 CI（含 `ui_contract.test.cjs` 与 `pp-box-2` 原生会话） | `PP_CI_STRICT=1 python3 scripts/ci.py` | `PASS` | 9/9 通过（0 `NOT RUN`） |
| 契约与会话突变对照 | `python3 tests/session/run_mutations.py --node <node> --tsc <tsc>` | `PASS` | 68/68 拒绝 |
| 配置与订阅突变对照 | `python3 tests/profile/run_mutations.py --node <node> --tsc <tsc>` | `PASS` | 15/15 拒绝 |
| `pp-box-2` 可复现内核构建 | `python3 spikes/sing-box/build_box.py ...` + 二次独立构建比对 | `PASS` | `libppsingbox.so` SHA-256 `aaa20d2979e534937b261a1c4511608a0f014ddea5eafe194e516268cbca67b7`（两次一致） |
| 正式构建与单内核/SBOM 检查 | `python3 apps/harmony/build.py --core sing-box ...` | `PASS` | 67 包 SBOM；未签名 HAP SHA-256 `5983c71f2df4259d158af32b5cfa0907d89f826e99b9e024e9d53a9470f07bd3` |
| 平板真机走查（Slice 1 + Slice 2） | 隔离签名副本（Slice 2：`a626909f…`）装机操作 | `PASS`（限平板验证场景） | [Slice 1 证据](../evidence/2026-11-27-m3-002-mobile-ui.md) 与 [Slice 2 证据](../evidence/2026-11-28-m3-002-pp-box-2.md)：策略组加载、实时切换流量对照、延迟测速与断开清理通过，0 崩溃；手机设备与系统通知为 `NOT RUN` |
| 独立复核 | 独立技术审查 | `PASS` | Slice 1 第 2 轮（`75b84fd`）`PASS`；Slice 2（`b9c5ec1`）独立技术复核 `PASS`（0 阻塞项、1 项轻微非阻塞 N1） |
| Slice 3 主机 CI 与正式构建 | `PP_CI_STRICT=1 python3 scripts/ci.py --with-mutations` + `apps/harmony/build.py --core sing-box ...` | `PASS`（真机通知与手机截图 `NOT RUN`） | 主机 12/12 通过（`ui_contract.test.cjs` 含通知契约与竞态测试、`session` 80/80、`profile` 17/17 突变拒绝）；未签名 HAP SHA-256 `397a734bf15d9fcffc466378debca8a37bc4f8786612c83b65f380d64e6bf07e`（67 包 SBOM）；独立复核 `f091dd6` `PASS` |
| Slice 4 主机 CI 与正式构建 | `PP_CI_STRICT=1 python3 scripts/ci.py --with-mutations` + `apps/harmony/build.py --core sing-box ...` | `PASS`（真机另见下行） | 主机 12/12 通过（`ui_contract.test.cjs` 含诊断报告脱敏与边界测试、`session` 83/83、`profile` 17/17 突变拒绝）；未签名 HAP SHA-256 `5d4a0aa5441d3a1e486736b293fe80183160cb1be8e889a08e180b91320e64ab`（67 包 SBOM） |
| 手机真机走查（Slice 3 + Slice 4） | 隔离签名副本（`2d4e227b…`）USB 装机操作 | `PASS`（限手机浅色模式场景） | [手机端证据](../evidence/2026-11-30-phone-m3-ipv6.md)：四页签换行、关于页、剪贴板脱敏诊断复制、通知授权/展示/更新/点击回前台与断开移除全部通过 |
| 12/12 能力、策略持久化与强杀通知清理 | 隔离签名副本（`63c0011e…`）USB 装机 + 12/12 严格 CI（86+17 突变） | `PASS` | [策略持久化与通知清理证据](../evidence/2026-12-01-phone-policy-persist-notify.md)：12/12 能力、`aa force-stop` 强杀重开清理通知 `1001`、策略跨重启持久化（Run 2 复验）与产品负责人手工深色模式核验均 `PASS`，0 崩溃；正式未签名 HAP `1b4ab0ee…`（67 包 SBOM） |

### 2026-12-07 列表刷新修复复验

- 范围：配置卡片与节点组卡片直接绑定当前状态数组，位置与业务 ID 共同确定复用身份；节点网格和单列成员的 key 覆盖协议及原始延迟，避免同 ID 数据替换后继续显示旧值。其余 `ForEach` 业务经静态审查未发现同类问题。
- `PASS`：隔离签名调试工程执行 `devecocli build --modules entry`，ArkTS 编译及打包完成；HAP SHA-256 为 `1af14e64c1453fd33e81110dd3ddb00e1974bfc99065b774ca5aa065eaa45c9a`，两个组件源码与本次修复一致。
- `PASS`：DevEco Linter 组件目录检查无错误，13 条提示均位于本次未修改的代码；`python3 scripts/check.py` 与 `git diff --check` 通过。
- `PASS`：维护者在手机上手工复验配置名称编辑和节点选择，确认显示更新正常。
- `NOT RUN`：自动化端到端断言未完成；局部控件树未返回行内文本，不能据此判断名称刷新。节点同 ID 协议/原始延迟替换、删除与排序的专项真机回归，以及本次全量主机 CI 未执行。此记录不扩展原有网络或发布验收结论。

## 阻塞与下一步

- 阻塞：无（`M3-002` 全部验收项已闭环）。
- 下一步第一项动作：推进 `M3-001` 尾项或 GitHub 开源源码发布与离线校验准备（见[项目状态](../status.md)）。
