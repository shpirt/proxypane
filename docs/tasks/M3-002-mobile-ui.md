# M3-002：连接、节点与运行状态手机界面

- 状态：in_progress（已完成 Slice 1：`CoreDescriptor` 12 项能力矩阵与控件门禁、`UiFormat` 64 位流量/时长/状态/脱敏错误映射、P02 启动取消与 N7 刷新反馈、四页签手机优先 UI；Slice 2 待接入 `pp-box-2` 运行时节点组/探测、系统通知与手机真机验收）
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
- Slice 2（后续）：扩展原生桥接 ABI（`pp-box-2`）暴露运行时策略组/节点选择/延迟探测、接入系统通知与手机真机布局回归。

## 验收

- [x] `CoreDescriptor` 与 `isControlEnabled` 仅在 `linked === true && support === 'supported'` 时启用控件，`unsupported` 与 `unverified` 均禁用（主机测试与突变对照 `PASS`）。
- [x] `UiFormat` 支持 64 位无损流量格式化（含进位不溢出 `1024`）、连接时长、IPC `disconnected`/`syncing` 独立状态与不断开禁用、启动中 `Cancel` 门禁与未知错误码脱敏（主机测试与突变对照 `PASS`）。
- [x] 主机严格 CI（9/9）、`tests/session/run_mutations.py`（62/62）、`tests/profile/run_mutations.py`（15/15）与正式 HAP 打包检查全部通过。
- [x] 平板四页签真机走查（[平板真机证据](../evidence/2026-11-27-m3-002-mobile-ui.md)）：`连接`（空闲/已连接/时长/流量/断开）、`配置`（双行堆叠卡片与选配）、`节点`（动态 ABI 能力矩阵与诚实禁用提示）、`日志`（HTTPS 探针与脱敏日志拉取）全部 `PASS`，0 崩溃。
- [x] 独立技术复核 `PASS`（第 1 轮 `d3e9aea` `FAIL`；B1–B3 与 N1–N6 全部修正后第 2 轮 `75b84fd` 独立复核 `PASS`，0 阻塞项）。
- [ ] Slice 2：运行时策略组列表/节点选择/延迟探测、系统通知与手机设备 UI 截图验收（`NOT RUN`）。

## 证据

| 验收项 | 命令或操作 | 结果 | 证据 |
| --- | --- | --- | --- |
| 本地严格 CI（含 `ui_contract.test.cjs`） | `PP_CI_STRICT=1 python3 scripts/ci.py` | `PASS` | 9/9 通过（0 `NOT RUN`） |
| 契约与会话突变对照 | `python3 tests/session/run_mutations.py --node <node> --tsc <tsc>` | `PASS` | 62/62 拒绝 |
| 配置与订阅突变对照 | `python3 tests/profile/run_mutations.py --node <node> --tsc <tsc>` | `PASS` | 15/15 拒绝 |
| 正式构建与单内核/SBOM 检查 | `python3 apps/harmony/build.py --core sing-box ...` | `PASS` | 67 包 SBOM；未签名 HAP SHA-256 `e7efe1150df15f3d80903622996883a22a9be71c05f52d4a1bcbf6c2d37a947b` |
| 平板四页签真机走查 | 隔离签名副本（`554757a9…` / 修正后 `83f834d7…`）装机操作 | `PASS`（限平板四页签流程） | [平板真机证据](../evidence/2026-11-27-m3-002-mobile-ui.md)：4 页签全流程通过，0 崩溃；手机设备与启动中 `Cancel` 竞态为 `NOT RUN` |
| 独立复核 | 独立技术审查 | `PASS` | 第 1 轮（`d3e9aea`）`FAIL`（B1–B3 与 N1–N6）；修正后第 2 轮（`75b84fd`）独立复核 `PASS`（0 阻塞项、0 新增非阻塞项） |

## 阻塞与下一步

- 阻塞：Slice 1 无阻塞；Slice 2 运行时节点组/探测需扩展 `pp-box-2` 原生桥接 ABI。
- 下一步第一项动作：合并 Slice 1 PR 后推进路由模式与 DNS 策略或 Slice 2（`pp-box-2` 运行时节点组/探测、系统通知与手机真机验收）。
