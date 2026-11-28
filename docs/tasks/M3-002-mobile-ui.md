# M3-002：连接、节点与运行状态手机界面

- 状态：in_progress（已完成 Slice 1 与 Slice 2 的 `pp-box-2` 运行时节点组/手动选节点/受保护 socket 延迟测速及平板真机复验；剩余系统通知与手机真机截图验收待后续补齐）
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

## 验收

- [x] `CoreDescriptor` 与 `isControlEnabled` 仅在 `linked === true && support === 'supported'` 时启用控件，`unsupported` 与 `unverified` 均禁用（主机测试与突变对照 `PASS`）。
- [x] `UiFormat` 支持 64 位无损流量格式化（含进位不溢出 `1024`）、连接时长、IPC `disconnected`/`syncing` 独立状态与不断开禁用、启动中 `Cancel` 门禁与未知错误码脱敏（主机测试与突变对照 `PASS`）。
- [x] `pp-box-2` 可复现构建、C++/N-API 桥接、控制协议 v2、`ExtensionHost` 与 `ControlSessionClient` 节点组/选节点/测速通过主机严格 CI（9/9）、`tests/session/run_mutations.py`（68/68）、`tests/profile/run_mutations.py`（15/15）与正式 HAP 打包检查（67 包 SBOM）。
- [x] 平板四页签及 `pp-box-2` 运行时节点控制真机走查（[Slice 1 平板证据](../evidence/2026-11-27-m3-002-mobile-ui.md)、[Slice 2 平板证据](../evidence/2026-11-28-m3-002-pp-box-2.md)）：`selector`/`urltest` 加载、切换 `block-out` 阻断与切回 `direct-b` 恢复 HTTP 200、受保护 socket 延迟测速与断开清理全部 `PASS`，0 崩溃。
- [x] Slice 1 与 Slice 2 独立技术复核均已 `PASS`（Slice 1：`75b84fd`；Slice 2：`b9c5ec1`，0 阻塞项、1 项轻微非阻塞 N1）。
- [ ] Slice 2 剩余项：系统通知与手机设备 UI 截图验收（`NOT RUN`）。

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

## 阻塞与下一步

- 阻塞：运行态节点组与测速已无阻塞；系统通知与手机界面验证缺手机设备。
- 下一步第一项动作：完成 Slice 2 独立复核与合并后推进路由模式（`rule` / `global` / `direct`）与 DNS 策略。
