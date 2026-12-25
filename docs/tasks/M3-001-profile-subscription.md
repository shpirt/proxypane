# M3-001：配置与订阅管理

- 状态：blocked（代码已合并并复核，剩余真机验证需要可控 HTTPS 端点和仅扩展异常终止环境）
- 负责人：应用与配置仓库负责人
- 依赖：M2-001、M2-002、M2-003
- 关联：[项目章程 P01](../project-charter.md#首版范围)、[架构订阅与配置边界](../architecture.md#平台回调与资源所有权)、[ADR 0009](../decisions/0009-profile-storage-and-secrets.md)、[路线图](../roadmap.md#首批任务)

## 目标与范围

> 下文保留首版设计和测试条件。手动回滚入口与新写入加密已由 [M3-007](M3-007-profile-storage.md) 调整。在线更新、校验失败和修订保留见 [M4-006](M4-006-profile-validation.md)。

在已有的加密配置仓库（`modules/profile-store`）与 sing-box 配置派生（`apps/harmony/vpn/SingBoxProfile.ts`）之上，交付首版配置与订阅管理能力（P01）：

- `modules/profile-store/ProfileStore.ts`：新增显式 `rollback()`，从 `previous` 修订校验并回退为 `current`，原子更新索引后清理被替换的旧修订。
- `modules/profile-store/ProfileManager.ts` 与 `HarmonySubscriptionTransport.ets`：HTTPS-only 订阅下载（严格 UTF-8 校验、有界字节上限与重定向跳数、拒绝非 HTTPS 重定向、错误码不泄露 URL/凭据/响应正文），以及连接期间拦截订阅拉取/更新/回滚/删除/清理的守卫（依据[架构](../architecture.md#平台回调与资源所有权)）。
- `apps/harmony/vpn/SingBoxProfile.ts`：修正 M2-002 复核 N2，仅对已知拒绝键保留键名，未知键统一返回 `unknown_field`，防止用户输入键名经诊断码写入界面与 hilog。
- `apps/harmony/entry/src/main/ets/pages/Index.ets`：接入 `ProfileManager`，提供本地导入、HTTPS 订阅添加、列表展示（仅展示脱敏元数据与 `host`）、选择、手动更新、回滚与删除操作。

非目标：不在本任务内完成正式视觉美化、节点组/测速界面（M3-002）、路由/DNS 模式切换（M3-003）或后台自动定时刷新订阅。

## 验收

- [x] 仅接受 `https://` 订阅地址；重定向限制在有界跳数内且拒绝降级到非 `https://` 协议；响应大小受限于应用配置上限并执行严格 UTF-8 校验；网络错误、HTTP 错误与校验错误均不回显订阅 URL、查询串、Token 或响应正文（主机测试与 15/15 突变对照 `PASS`；平板真机已验证范围见验收末项与[平板真机证据](../evidence/2026-11-27-m3-001-profile-subscription.md)）。
- [x] VPN 活动或同步中（`isVpnActive()` 为真）拒绝新增订阅、更新订阅、回滚、删除与清理操作（返回 `vpn_active_disconnect_required`），且不发起网络请求；`service_ended` 或正常结束后解除守卫（主机测试与 15/15 突变对照 `PASS`；平板真机已验证连接期间拦截与正常断开后解除）。
- [x] 订阅更新或文件导入校验失败时保留当前有效修订；显式回滚可将 `previous` 修订校验后恢复为 `current` 且后续更新单调递增 `nextRev`；删除档案同时清理密文正文、订阅地址与各内核工作目录（主机测试 `PASS`）。
- [x] 未知 JSON 键（M2-002 N2）在 `inbounds[0]`、`experimental`、`experimental.cache_file`、`log` 及递归 `checkPaths`/`checkDial` 处以 `unknown_field`/`unknown_path` 拒绝，并经 `CoreSelection` 与 `ProfileManager` 安全字符/长度上限清洗，不回显用户输入键名（主机与 55/55 突变对照 `PASS`）。
- [x] 主机测试、失败对照突变套件（`tests/session/run_mutations.py` 55/55 与 `tests/profile/run_mutations.py` 15/15）、本地严格 CI（9/9）与正式 HAP 打包检查全部通过。
- [ ] 独立技术复核 `PASS` 及平板真机验证（独立技术复核已在 `0bf224e` `PASS`；`6ebca17` 与 `0bf224e` 平板真机已覆盖非 HTTPS 拒绝、HTTPS 重定向/非 JSON 拦截、N2 `inbounds[0]` 与 B2 递归路径/拨号键脱敏、VPN 活动期拦截与连接/断开/删除、0 崩溃，见[平板真机证据](../evidence/2026-11-27-m3-001-profile-subscription.md)；B1 `:vpn` `SIGKILL` 故障注入补测与可控 HTTPS JSON 成功拉取/更新/界面回滚闭环为 `NOT RUN`）。

## 证据

| 验收项 | 命令或操作 | 结果 | 证据 |
| --- | --- | --- | --- |
| 本地 CI（含 `tests/profile/manager.test.cjs`） | `PP_CI_STRICT=1 python3 scripts/ci.py` | `PASS` | 9/9 通过（0 `NOT RUN`） |
| 派生未知键脱敏与 session 对照 | `python3 tests/session/run_mutations.py --node <node> --tsc <tsc>` | `PASS` | 55/55 拒绝 |
| 配置与订阅管理失败对照 | `python3 tests/profile/run_mutations.py --node <node> --tsc <tsc>` | `PASS` | 15/15 拒绝 |
| 正式构建与单内核/SBOM 检查 | `python3 apps/harmony/build.py --core sing-box ...` | `PASS` | 67 包 SBOM；未签名 HAP SHA-256 `dedb274ad87bfadec78f5baa60904648d9aab4c1dfa092fa00dbc8ae98934952` |
| 隔离签名构建与装机校验 | `apps/harmony/build.py`（签名副本）+ `hdc install -r` | `PASS` | 签名 HAP SHA-256 `f82b3cf3203a3668f9a0ee02292c3dc0f78c53fa1abf3138760d4e253be886e6` 装机成功 |
| 平板真机回归 | 正式签名副本安装与操作 | `PASS`（限证据范围） | [平板真机证据](../evidence/2026-11-27-m3-001-profile-subscription.md)：`6ebca17` 非 HTTPS 拒绝、HTTPS 重定向/非 JSON 拦截、VPN 活动期拦截与断开后删除，及 `0bf224e`（`f82b3cf3…`）B2 递归路径/拨号键脱敏、连接/断开/删除、0 崩溃均 `PASS`；B1 `:vpn` `SIGKILL` 故障补测与可控 HTTPS JSON 成功拉取/更新/界面回滚为 `NOT RUN` |
| 独立复核 | 独立技术审查 | `PASS` | 第 1 轮（`6ebca17`）`FAIL`（B1/B2 与 N1–N6）；修正后第 2 轮（`0bf224e`）独立复核 `PASS`（0 阻塞项；可选 N7 UI 体验优化留待后续界面工作） |

## 阻塞与下一步

- 商业固件 `hdc shell kill -9` 已有 `Operation not permitted` 失败证据（见[平板真机证据](../evidence/2026-11-27-m3-001-profile-subscription.md)）。复测 B1 不限定单一杀进程或故障注入方式，但必须同时满足：① 仅 VPN Extension 异常终止；② UI 原进程持续存活；③ 不依赖正常停止流程或最终状态事件；④ 配置操作解除旧会话锁定并能重新连接。任何仍经过正常清理流程的平台侧停止均不足以替代异常终止场景。
- 早期真机对照见[导入白名单与内核校验](../evidence/2026-12-01-phone-allowlist-checkconfig.md)和[本地 DNS](../evidence/2026-12-01-phone-local-dns-pp-box-4.md)。`dns.servers[].type = "local"` 已在 `pp-box-4` 中通过 `harmonyLocalTransport` + `HarmonyNetworkMonitor` 物理网络 DNS 采集接入并放开（`dhcp`/`mdns` 仍拒绝）。
- [M4-006 平板验证](../evidence/2026-12-20-profile-validation.md#平板真机)覆盖真实下载与响应边界注入，[M4-007 普通包](../evidence/2026-12-20-core-runtime.md#普通包与清理)覆盖已有订阅刷新。待 [M3-006 测试端点](M3-006-quality-audit.md#阻塞与下一步)就绪，从已保存的合成订阅链接分别返回相同、无效和有效新正文，核对修订保留与替换。
