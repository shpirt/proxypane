# 配置导入、派生与更新

本文描述正式应用支持的 sing-box JSON。路由模式和出口选择的适用条件见 [ADR 0014](decisions/0014-routing-mode-derivation.md)，平台资源与控制端点的所有权见[架构](architecture.md#平台回调与资源所有权)。

## 配置存储与回退

自 0.1.4 起，新增或替换的配置正文和完整订阅链接以明文保存在应用私有目录。应用仍可读取旧密文，升级、查看和改名都不会改写旧文件。正文和链接分别在内容替换时转为明文，两种格式可同时存在。兼容规则见 [ADR 0011](decisions/0011-profile-storage-transition.md)。

**降级或卸载前，请先备份原始配置文件和订阅链接。** 0.1.4 之前的版本无法读取新格式。卸载会清除应用本地数据，应用内也没有恢复上一版配置的入口。

密钥服务暂时不可用时，请稍后重试。若旧密钥已丢失，按受影响的内容处理。

- 本地配置正文无法读取时，选择「更多 → 重新导入本地文件」。
- 订阅正文无法读取但链接仍可用时，更新订阅即可。
- 订阅链接无法读取时，在「更多 → 编辑名称与链接」中重新填写链接并保存，再更新订阅。

## 离线配置派生

[`SingBoxProfile`](../apps/harmony/vpn/SingBoxProfile.ts) 读取 `sing-box-json`，生成 `TunnelPlan` 和内核配置。派生过程不联网。UI 导入配置或刷新订阅时，还会在入库前调用 `bridge.checkConfig`（`PpBoxCheckConfig`）做离线校验。

Extension 启动时使用同一套派生规则。

### 配置详情的兼容说明

打开详情时，[后台任务](../apps/harmony/entry/src/main/ets/control/ProfileCompatibility.ets)按该配置的 ID 和正文修订读取本地原文，按当前版本的默认策略执行 `checkProfile`。不套用运行会话的策略，不调用原生校验，不写回索引。旧配置和未选中的配置也按同样方式检查。读取或派生失败显示无法检查。

[兼容性摘要](../apps/harmony/vpn/CoreSelection.ts)分别提示[进程匹配受限](#进程匹配)、[无法指定出站网络](#指定出站网络)、应用接管网络设置和忽略配置项，每类最多一行。显式开启进程查询只计入进程匹配提示。应用名单映射和补齐默认值不单独提示。摘要不含原始字段或规则值，仅反映离线派生能识别的差异。

### 字段取舍

平台先筛选允许的字段，再派生运行配置。忽略字段时返回 `ignored:*` 说明。

| 范围 | 保留内容 | 忽略示例 |
| --- | --- | --- |
| 顶层 | `log`、`dns`、`inbounds`、`outbounds`、`endpoints`、`http_clients`、`route`、`experimental` | `services`、`ntp` |
| `log` | `disabled`、`level`、`timestamp` | `log.output` |
| `experimental` | `cache_file` 的受支持选项、供[路由派生](architecture.md#路由与物理网络)使用的 `clash_api.default_mode`（运行值可能改写） | 缓存路径 `path`、`external_controller`、`external_ui`、`secret` |
| `inbounds` | 首个 `tun` 的标签和应用范围 | 非 TUN 入站、多余的 TUN 入站、`include_uid`、`route_exclude_address`、`platform` |

### 进程匹配

当前 HarmonyOS 内核不查询连接所属进程。派生时只从运行副本移除显式的 `route.find_process: true`，记录 `ignored:route.find_process`。遇到路由、DNS 或内联规则集的进程、路径、包名、用户或 UID 条件时，记录一次 `note:process_lookup_unavailable`。保留原有条件、反选和逻辑分支，仍执行下文的路径安全检查。依赖归属的规则可能失效，尤其要检查反选和后续兜底规则。

离线派生不会下载远程规则集，无法涵盖运行中加载的条件。按应用选择哪些流量进入 VPN 仍使用[系统名单](#隧道与应用范围)。取舍与重新评估条件见[连接归属调研](research/harmony-process-lookup.md)。

### 指定出站网络

连接使用系统默认网络。例如，手机同时接入 Wi-Fi 和蜂窝网络时，指定 `network_type: "cellular"` 不能保证通过蜂窝网络拨号。配置仍保留原字段，配置信息显示一次网络限制提示。

[检查范围](../apps/harmony/vpn/singbox/RouteDerivation.ts)包括出站、端点、DNS 服务器和 HTTP 客户端（含规则集内的 `http_client`）的 `network_type`、`fallback_network_type`、`network_strategy`，以及路由的对应 `default_*` 选项和规则动作的 `network_strategy`。路由、DNS 和内联规则集中的 `network_type` 条件用于匹配当前网络，仍可正常使用。

### 隧道与应用范围

平台持有 TUN 设备，内核配置只生成一个 TUN 入站。优先沿用首个 TUN 的 `tag`，缺省使用 `tun-in`。平台替换地址、MTU 和协议栈等字段，并返回替换说明。

| 项目 | 平台设置 |
| --- | --- |
| TUN 地址 | `172.19.0.1/30`、`fdfe:dcba:9876::1/126` |
| 路由 | 两个 TUN 前缀和两条默认路由 `0.0.0.0/0`、`::/0` |
| IPv6 路由网关 | `fe80::` |
| VPN DNS | `172.19.0.2` |
| MTU | 1400 |

平台将每条 `/0` 路由标为默认路由。缺少任一地址族的默认路由时，`checkTunnelPlan` 拒绝该计划。内核将 VPN DNS 劫持规则放在路由首位。它启用 `auto_detect_interface`，通过接口控制逐个保护 socket。

默认跟随配置。首个 `tun` 可提供单个 HarmonyOS 包名或非空列表。列表在去重前最多 256 项。两种名单互斥，都未提供时接管所有应用。

- `include_package` 映射到 `VpnConfig.trustedApplications`，只接管列出的应用。
- `exclude_package` 映射到 `VpnConfig.blockedApplications`，排除列出的应用。

平台名单最多 256 项。使用 `system` 栈时，应用通过 [`selfInfo`](../apps/harmony/entry/src/main/ets/control/ControlRevision.ets) 获取自身包名，按以下规则检查最终生效的名单。

- `only`（`trustedApplications`）自动包含本应用并去重，最多再选 255 个其他应用。超出时返回 `unsupported:apps.limit_with_self`。重载按补齐自身后的实际名单比较，显式写出自身不会单独触发隧道重建。
- `except`（`blockedApplications`）允许排除最多 256 个其他应用。名单包含本应用时返回 `unsupported:apps.self_excluded`。
- 导入或离线解析时不拒绝含 `exclude_package: [self]` 的第三方配置，以便用户切换「全部应用」覆盖后连接。

[会话策略](../apps/harmony/vpn/SingBoxProfile.ts)可以覆盖配置中的名单。`all` 接管全部应用，`only` 和 `except` 使用各自的手动名单。手动名单为空时接管全部应用。手动 `only` 只统计其他应用。历史名单若仅含自身，显示「仅本应用」，清空后才接管全部应用。

应用按包名[向系统提交名单](../apps/harmony/vpn/HarmonyVpnConfig.ets)，不按安装状态过滤。未安装应用的包名仍占用名额，也参与[隧道计划比较](../modules/contract/TunnelPlan.ts)。仅填写未安装应用的包名也算非空名单。在线增删这些包名可能触发 [VPN 重建](evidence/2026-12-26-m3-017-session-changes.md#场景与观察)。

### 拒绝条件

[配置解析器](../apps/harmony/vpn/singbox/ProfileSchema.ts)在 `JSON.parse` 之后、字段筛选之前检查对象树。同一对象中完全相同的键只保留最后一个值。

如果两个选项名规范化后重名、受控字段使用非规范拼写或选项名为 `__proto__`，返回 `invalid:field_name`。映射中的数据键（如 HTTP 请求头名称）和节点标签不按选项名校验。映射值里的配置对象仍须校验。

常见拒绝条件如下。

| 检查项 | 拒绝条件 |
| --- | --- |
| 配置大小 | 原文和派生后传给内核适配层的完整请求分别按 UTF-8 计量，任一超过 1 MiB 即拒绝。请求包含[上游配置与本次启动策略](architecture.md#路由与物理网络)，接近上限时可能因策略占用的字节而超限 |
| 嵌套深度 | 解析后的对象树中，对象和数组合计嵌套超过 64 层，返回 `too_large:depth`。根对象计一层，后续会忽略的字段也参与检查 |
| 外部进程 | 任一出站使用 `type: "tor"`，返回 `unsupported:outbound.tor`。即使未指定程序路径，Tor 出站也可能启动外部进程 |
| DNS | 没有服务器，或 `type` 不是非空字符串。明确拒绝 `legacy`、`dhcp`、`mdns` |
| 出口绑定 | 保留的配置中任何层级含 `bind_interface`、`inet4_bind_address` 或 `inet6_bind_address` |
| 特权拨号 | 任何层级含 `routing_mark`、`netns` 或 `protect_path` |
| 路由 | 设置了 `default_interface`、`default_mark`、`override_android_vpn`、`dhcp_lease_files`，或设置了 `auto_detect_interface: false` |
| 文件路径 | 以 `/` 或 `~` 开头、含 `..` 路径段或含 `$` |

固定版本的 sing-box 在绑定出口后会跳过逐 socket 保护。特权拨号依赖应用没有的权限或 Android 专用助手。`dhcp` 和 `mdns` 通过指定接口查询，也缺少逐 socket 保护。

`type: "local"` 由 [`harmonyLocalTransport`](../native/cores/sing-box/adapter/main.go) 处理。它从[物理网络快照](architecture.md#物理网络快照与重置)获取 DNS 服务器，通过受保护的拨号器查询。每台服务器的 UDP 查询与截断后的 TCP 重试共用 3 秒上限。取消查询时关闭本次请求持有的连接，丢弃迟到响应并停止尝试后续服务器。无可用服务器时查询失败，不回退到 `/etc/resolv.conf` 或未保护的 mDNS。

文件检查覆盖 `*_path`、`*_directory`、`*_file`、`*_files` 和 `output`。以下字段需要区分文件路径和 URL 路径。

- 规则集的 `path` 和 `initial_path` 在展开 `{tag}` 前后都要检查。
- GeoIP、Geosite 和 hosts DNS 服务器的 `path` 是文件路径。
- 传输层和 DoH 的 `path` 是 URL 路径，不受文件路径限制。

## 订阅与运行时资源

独立的 HTTPS 下载器负责订阅。未连接 VPN 时使用系统网络，连接后沿当前 VPN 路由下载。在线添加、单项刷新和整批刷新在开始时各自固定原会话。每次新请求（含重定向）发送前核对连接状态、进程代次、操作和运行修订。已知原会话失效时取消后续请求，刷新失败的配置保留原正文。下载器不调用内核出口保护接口，也不能保证平台已接收的在途请求在 VPN 崩溃后不会回落到直连。

离线派生和校验不下载远程规则集。sing-box 启动时可能需要下载规则集，下载使用的 socket 须经过[出口保护](architecture.md#平台回调与资源所有权)。[保护覆盖实验](evidence/2026-10-08-protect-coverage.md)中，首次下载被拒绝时内核启动失败。

配置列表不单独展示订阅域名或链接，详情和编辑表单显示完整订阅链接。控制器按目录刷新序号单独持有链接，不写入列表元数据或通用状态快照。详情中可点复制按钮复制整条订阅链接，也可长按选择部分文本。两种方式均限本机粘贴。链接不可读时不提供复制按钮。

添加和编辑时，输入校验、粘贴与提交失败复用表单内的固定提示区。点按可读完整原因，修改输入或重新提交时清除旧提示。保留输入、焦点和提交位置。编辑时未修改链接只提交名称。已提交的操作在草稿变更或关闭后才返回时，只在前台简短提示结果，不向新表单写入原因。

本地文件导入和重新导入沿用[配置操作反馈规则](ui-feedback.md#选择展示位置)。取消选择不报错。

首次添加时采用手填名称。留空时仅从最终 HTTPS 响应的 `Content-Disposition` 读取文件名建议。优先解析 UTF-8 的 `filename*`，其次解析 `filename`，去掉末尾的 `.json`。

忽略缺失、格式异常、超长、含路径、疑似令牌或回显请求秘密的建议，回退到原订阅主机名。不会根据 URL 路径或查询串生成名称，不额外请求文件，不保存原始响应头。刷新时保留原名。参数规则见 [RFC 6266 §4.3](https://www.rfc-editor.org/rfc/rfc6266.html#section-4.3) 和 [RFC 8187 §3.2](https://www.rfc-editor.org/rfc/rfc8187.html#section-3.2)。

[配置弹层](../apps/harmony/entry/src/main/ets/components/ProfileSheets.ets)持有输入草稿，入口只指定要打开的弹层和配置标识。[弹层状态](../apps/harmony/entry/src/main/ets/control/ProfileSheet.ts)在同一个弹层中从更多操作切换到编辑或详情，沿用原配置标识。目标已删除时取消切换。

点击遮罩或主动关闭时立即撤销可见状态，退场期间保留内容和目标。此时可以直接打开下一项，校验通过后先清理旧草稿。没有重开时在弹层消失后清理。已提交的操作仍可完成存储和配置列表刷新。表单关闭或输入改变后，旧操作不得关闭新草稿或改写它的错误提示。

粘贴只作用于发起读取时的表单和编辑目标。读取成功或失败时由父组件核对当前草稿，避免旧表单尚未销毁时把结果写回新表单。期间手动修改链接、关闭弹层或再次点击粘贴（含授权失败）会使未完成的粘贴失效。

## 订阅更新

单项更新失败时，卡片在原信息区显示简短原因，重试成功后恢复时间。切换中优先显示进度。[配置未生效](ui-feedback.md#配置选择与当前连接)和刷新失败可以并存。链接不可读时优先提示修复。通过「更多 → 配置信息」查看生效状态、修复方法和上次更新失败的完整原因。同一次链接读取失败只显示一次，兼容性说明单独展示。

批量更新最后处理运行项。更新汇总使用一次轻提示，激活失败或无法确认生效时优先提示会话结果，逐项失败原因仍留在卡片上。

同一进程下的入口按 EL2 存储目录共用一个 [ProfileStore](../modules/profile-store/ProfileStore.ts) 写入队列。下载在队列外执行。读取链接和提交正文、额度或错误时，队列内核对发起更新时的配置标识、链接与正文修订。删除、换链接、更新正文后，过期响应不写入存储，也不计入列表的更新结果。仅改名不影响下载。

## 配置修订与运行会话

配置修订不可变，旧版兼容见[配置存储与回退](#配置存储与回退)。连接期间可以新增配置、刷新订阅或重新导入本地配置。

| 操作 | 对当前 VPN 的影响 |
| --- | --- |
| 更新非运行中的配置 | 保持连接 |
| 刷新或重导后正文逐字节相同 | 只刷新元数据与配额（`changed: false`），无需重载 |
| 下载或导入校验失败 | 保留旧正文与连接 |
| 切换配置或运行中的配置正文改变 | 提交后等待[会话生效结果](decisions/0016-session-changes.md) |
| 删除运行中的配置或执行 `sweep` | 必须先断开 |
