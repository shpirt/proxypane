# M3-003：路由模式（rule / global / direct）与 DNS 策略

- 状态：done（2026-12-01；已完成契约、sing-box 派生、`ExtensionHost`/UI 受控重连切换、主机 9/9 严格 CI、74+15 项突变对照、正式 HAP/SBOM 构建、平板 Wi-Fi/IPv4 实测、手机蜂窝 IPv6 下 `rule`/`global`/`direct` 与 `ipv6_only` 实测、经真实 VLESS+Reality 节点转发 IPv6 流量及 Wi-Fi↔蜂窝 20 轮连续切网实测）
- 负责人：UI 与应用集成负责人
- 依赖：M2-002、M3-001、M3-002
- 关联：[项目章程 P02/P03](../project-charter.md#首版范围)、[架构 CoreAdapter 与策略约定](../architecture.md#coreadapter-行为约定-v1提案)、[路线图](../roadmap.md#首批任务)

## 目标与范围

交付统一契约层的会话路由模式与 DNS 解析策略，并在不重编内核、不重启主应用的前提下以受控 stop-and-restart 方式生效：

- `modules/contract/RoutingPolicy.ts`、`ControlProtocol.ts`、`ControlSessionClient.ts`、`Session.ts`、`SessionResources.ts`、`UiFormat.ts`：
  - 定义 `RoutingMode`（`'rule' | 'global' | 'direct'`）、`DnsStrategy`（`'profile' | 'ipv4_only' | 'prefer_ipv4' | 'prefer_ipv6' | 'ipv6_only'`）、`SessionPolicy` 与 `ProfileRoutingCapabilities`。
  - 在 `StartArgs.policy` 严格校验策略字段，提供 `formatRoutingModeLabel`、`formatDnsStrategyLabel` 及策略相关脱敏错误文案（`invalid_policy`、`global_unsupported`、`global_ambiguous`）。
- `apps/harmony/vpn/SingBoxProfile.ts`、`CoreSelection.ts`、`ProfilePreparation.ts`、`ExtensionHost.ts`、`ExtensionSession.ts`、`ResourceSessionDriver.ts`、`SessionCoordinator.ts`：
  - `analyzeSingBoxRouting(body)` 静态识别配置是否具备明确全局代理目标（无明确单代理或组目标时不伪造组）。
  - `deriveSingBox(body, policy?)` 按 `rule`/`global`/`direct` 派生路由，并在 `global` 与 `direct` 下保留 `hijack-dns`、`reject`/`block`、`sniff`/`resolve` 与 DNS 53 端口安全规则，拒绝歧义或缺失 `global` 目标而不猜测出站；仅在 `direct` 模式且配置不含 `direct` 出站时合成 `__pp_direct`；按 `dns.strategy` 写入解析策略。
  - `CoreSelection` 启用 `routingModes` 与 `dnsPolicy`（`supported`），`SessionCoordinator` 与 `ExtensionHost` 全链路透传 `policy`。
- `apps/harmony/entry/src/main/ets/pages/Index.ets`：
  - `连接` 页签新增**路由模式与 DNS 策略**卡片（`mode-rule-btn`、`mode-global-btn`、`mode-direct-btn`、`global-out-*`、`dns-*-btn`），根据 `analyzeSingBoxRouting` 禁用不可用的 `global` 模式并显示提示（`#global-unsupported-hint`）。
  - 在已连接态切换策略时先校验目标策略，再执行受控 `disconnectVpn()` -> 等待 `:vpn` 进程 `onDestroy` 落盘收敛（400 ms）-> `connectVpn()` 重建会话。

## 验收

- [x] `RoutingPolicy`、控制协议 `StartArgs.policy` 严格校验与 `UiFormat` 策略映射通过主机测试与突变对照（`PASS`）。
- [x] `deriveSingBox` 在 `global`/`direct` 下保留安全拒绝与 DNS 劫持规则、不伪造/猜测 `global` 代理出站、按需注入 `dns.strategy`，并通过 `derivation.test.cjs` 与 `tests/session/run_mutations.py` 74/74 突变拒绝（`PASS`）。
- [x] 主机严格 CI（`PP_CI_STRICT=1 python3 scripts/ci.py`）9/9 通过、`tests/profile/run_mutations.py` 15/15 拒绝、正式 HAP 构建（67 包 SBOM）通过（`PASS`）。
- [x] 平板真机走查（[平板证据](../evidence/2026-11-28-m3-003-routing-dns.md)）：`rule` + `ipv4_only`（`www.baidu.com` 200、`example.com` `reject` 阻断）-> 受控重启切至 `global`（`www.baidu.com` 经 `proxy-group -> block-out` 阻断）-> 受控重启切至 `direct`（`www.baidu.com` 200、`example.com` 仍被保留 `reject` 规则拦截）-> 断开清理（`vpn-tun` 消失、`:vpn` 退出、0 崩溃）-> 纯直连配置禁用 `global` 按钮全部 `PASS`。
- [x] 手机蜂窝 IPv6 环境下策略切换与纯 IPv6 端点实测（[手机端证据](../evidence/2026-11-30-phone-m3-ipv6.md)）：纯 IPv4 Wi-Fi 下 `ipv6_only` 解析失败负对照通过；蜂窝 IPv6（`rmnet0`）下 `rule + ipv6_only`（`baidu.com` 200、`mirrors6.tuna.tsinghua.edu.cn` 命中 `block-out` 阻断、`example.com` `reject` 拦截）→ 受控切 `global`（`baidu.com` 阻断）→ 受控切 `direct`（`mirrors6.tuna.tsinghua.edu.cn` 与 `baidu.com` 均 200、`example.com` 仍被 `reject` 拦截）→ 断开清理全部 `PASS`。
- [x] 经真实代理节点（VLESS + Reality）承载 IPv6 流量与 Wi-Fi↔蜂窝 20 轮连续切换（[手机端深度验证证据](../evidence/2026-12-01-phone-ipv6-deep-verify.md)）：`rule + ipv6_only` 下 `mirrors6.tuna.tsinghua.edu.cn` 与 `api6.ipify.org` 经 `outbound/vless[proxy-node]` 返回 200，`global + ipv6_only` 下 `www.baidu.com` 与 `mirrors6.tuna.tsinghua.edu.cn` 均经 `proxy-node` 返回 200 且 `example.com` `reject` 保留；`prefer_ipv6` 下 Wi-Fi ↔ 蜂窝 20 轮连续切换 20/20 首跳返回 200（`:vpn` PID 全程未重启，蜂窝第 2/10/20 轮纯 IPv6 端点均恢复 200）（`PASS`）。

## 证据

| 验收项 | 命令或操作 | 结果 | 证据 |
| --- | --- | --- | --- |
| 本地严格 CI | `PP_CI_STRICT=1 python3 scripts/ci.py` | `PASS` | 9/9 通过（0 `NOT RUN`） |
| 契约与会话突变对照 | `python3 tests/session/run_mutations.py --node <node> --tsc <tsc>` | `PASS` | 74/74 拒绝（含 6 项 M3-003 新增突变） |
| 配置与订阅突变对照 | `python3 tests/profile/run_mutations.py --node <node> --tsc <tsc>` | `PASS` | 15/15 拒绝 |
| 正式构建与单内核/SBOM 检查 | `python3 apps/harmony/build.py --core sing-box ...` | `PASS` | 67 包 SBOM；未签名 HAP SHA-256 `6201bab1990893cd17a7e4faae19ea1bf3698d34057db8abe6b66c231cc2a736` |
| 平板真机走查 | 隔离签名副本（`f4ac89b9…`）装机操作 | `PASS`（限平板 Wi-Fi IPv4 场景） | [平板验证证据](../evidence/2026-11-28-m3-003-routing-dns.md)：未连接态策略更新、`rule`/`global`/`direct` 受控重连切换、安全规则保留、纯直连禁用 `global` 与断开清理全部通过，0 崩溃；IPv6 与蜂窝场景为 `NOT RUN` |
| 手机蜂窝 IPv6 走查 | 隔离签名副本（`2d4e227b…`）USB 装机操作 | `PASS`（限蜂窝直连/阻断出站与 `ipv6_only` 场景） | [手机端证据](../evidence/2026-11-30-phone-m3-ipv6.md)：纯 IPv4 Wi-Fi 负对照及蜂窝 IPv6 下 `rule`/`global`/`direct` + `ipv6_only`、`mirrors6.tuna.tsinghua.edu.cn` 端到端 200 与安全规则保留全部通过 |
| 手机端 IPv6 代理与 20 轮切网 | 隔离签名副本（`2d4e227b…`）USB 装机操作 | `PASS` | [手机端深度验证证据](../evidence/2026-12-01-phone-ipv6-deep-verify.md)：经真实 VLESS+Reality 节点转发纯 IPv6 流量（`rule`/`global` + `ipv6_only`、`api6.ipify.org` 与 `mirrors6.tuna.tsinghua.edu.cn` 200、节点测速与凭据零泄露）及 Wi-Fi↔蜂窝 20 轮连续切换 20/20 首跳 200，0 崩溃 |

## 阻塞与下一步

- 阻塞：无（原仅剩的真实代理节点 IPv6 转发与 Wi-Fi↔蜂窝 20 轮切网已在 2026-12-01 补测通过）。
- 下一步第一项动作：继续推进 M3 剩余项与 M5 公开发布准备（见[项目状态](../status.md)）。
