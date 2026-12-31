# 架构

本文描述正式应用的模块边界、依赖关系与运行时契约。当前正式应用使用固定的 sing-box 内核，双内核方案及尚未验证的能力见 [ADR 0015](decisions/0015-dual-core-process-isolation.md) 与[项目状态](status.md)。实验结果仅证明对应环境与范围内的行为。当前基线为 HarmonyOS 7.0 / API 26（[ADR 0006](decisions/0006-baseline-and-m1-scope.md)），控制协议的演进见 [ADR 0007](decisions/0007-control-channel-v2.md)。已证实的平台事实见[平台事实索引](research/platform-feasibility.md#当前依据)，内核事实见[内核事实索引](research/core-feasibility.md#当前依据)。

专题规则见[配置导入与更新](configuration.md)、[日志与诊断](logging.md)及 [ArkUI 状态管理](arkui-state-management.md)。

## 阅读导航

| 修改范围 | 优先阅读 | 关联专题 |
| --- | --- | --- |
| UI、页面状态与交互 | [模块布局](#模块布局)、[会话与事件](#会话与事件) | [ArkUI 状态管理](arkui-state-management.md) |
| 配置、订阅与路由 | [内核适配与会话控制](#内核适配与会话控制)、[离线配置派生](#离线配置派生) | [配置指南](configuration.md)、[ADR 0011](decisions/0011-profile-storage-transition.md)、[ADR 0014](decisions/0014-routing-mode-derivation.md) |
| VPN Extension | [控制通道与背压](#控制通道与背压)、[平台回调与资源所有权](#平台回调与资源所有权)、[物理网络快照与重置](#物理网络快照与重置)、[Extension 组装](#extension-组装) | [ADR 0007](decisions/0007-control-channel-v2.md) |
| Native、内核与进程生命周期 | [停止与资源释放](#停止与资源释放)、[进程边界、装载与交接](#进程边界装载与交接) | [ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)、[ADR 0015](decisions/0015-dual-core-process-isolation.md) |
| 日志与诊断 | [日志读取](#日志读取)、[进程日志](#进程日志)、[诊断包](#诊断包) | [日志指南](logging.md) |
| 构建与发布 | [编译选择与版本](#编译选择与版本) | [开发流程](workflow.md#构建复用与清理)、[测试策略](testing.md) |

## 分层与依赖

```mermaid
flowchart TD
  UI[ArkUI 手机与平板界面] --> APP[应用用例与配置仓库]
  APP --> CLIENT[VPN 服务客户端]
  CLIENT --> HOST[VPN Extension 内的 SessionCoordinator]
  HOST --> PORT[CoreAdapter 统一接口]
  HOST --> PLATFORM[HarmonyVpnPlatform]
  PORT --> BRIDGE[C++ / Node-API / C ABI 桥接]
  BRIDGE --> SB[sing-box 适配器]
  BRIDGE -.-> CL[Clash 适配器：M4 计划]
  PLATFORM --> VPN[系统 VPN / TUN / socket protect]
  SB --> CALLBACK[PlatformCallbacks]
  CL -.-> CALLBACK
  CALLBACK --> PLATFORM
```

上图中的 `CoreAdapter`、`HarmonyVpnPlatform` 与 `PlatformCallbacks` 为逻辑分层角色；实际源码契约按资源所有权拆分为 [`SessionResources.ts`](../modules/contract/SessionResources.ts)（`TunnelResource`、`SocketProtector`、`CoreResource`、`SessionPreparation`）与 [`Session.ts`](../modules/contract/Session.ts)（`SessionDriver`、`Cancellation`）。

应用使用 ArkTS/ArkUI + Stage 模型、平台官方 VPN Extension，以及 C++/Node-API 桥接。统一 ABI 与内核语言无关：Go 内核经 cgo c-shared 接入已在 M1 验证，其他实现的 FFI、线程与运行时接入时单独验证。TUN 包流直接留在原生层，不逐包穿过 ArkTS。

UI 只消费统一数据和能力，不引用各内核配置结构、控制器端点、Go/Rust 符号或原生 fd。应用层负责导入、选择和持久化。VPN Extension 内的服务协调器拥有连接状态、运行实例与会话资源。

UI 与 Extension 通过独立控制协议传递命令、响应、快照和事件，协议与传输约定见 [ADR 0007](decisions/0007-control-channel-v2.md)。

Extension 提供 Native `AF_UNIX` 服务端，UI 作为客户端。服务端通过 `SO_PEERCRED` 识别对端。Native 层只处理字节、身份、分帧与背压，协议在 Extension 的 ArkTS 线程处理。

VPN Extension 没有 onConnect 入口，不使用 ArkTS `LocalSocketServer`（其结束连接后忙循环）。fd 不跨 UI IPC 以整数传递。

### 控制通道与背压

`call` 和 `subscribe` 共用协议、鉴权和实例身份。两者分别管理请求或订阅的关联和取消。单连接可以多路复用。慢消费者达到待发上限后，服务端只关闭该连接，其他订阅者仍可收到控制响应（[事件证据](evidence/2026-09-30-control-events.md)）。

| 约束 | 服务端行为 |
| --- | --- |
| 请求积压 | 每条连接最多交出 8 帧待处理请求。队列满时暂停读取，不丢弃请求 |
| 连接关闭 | 已投递 `Accepted` 的连接必须交付 `Closed`。投递受阻时先入队，排空前暂停 `accept` |
| 异步请求 | `ExtensionHost` 限制并发异步请求，每条连接最多 4 个，所有连接合计最多 8 个。超限立即返回 `busy`。`stop` 和同步短操作豁免 |
| 状态推送 | 宿主合并状态变更后推送，断链时客户端重新获取快照 |

`ControlTransport` 复用单个连接。重连采用退避策略，最短间隔约 500 ms。ArkTS `LocalSocket` 关闭后仍占用线程，直到垃圾回收。约百次重连后，实例可能无法继续接收数据。请求超时后客户端换用新实例（[控制命令语义证据](evidence/2026-10-09-control-semantics.md)、[控制通道 v2 证据](evidence/2026-10-11-control-v2.md)）。

Extension 的 ArkTS 线程还负责保护每个出站 socket。控制处理应尽快返回。TUN 报文不进入 UI IPC。

启动分为两个步骤。

1. UI 通过 Want 传递一次性启动标识。扩展按[重启交接](#重启交接)校验标识，再开放控制端点。早期[授权实验](evidence/2026-10-09-authorization.md)中观察到的参数缺失不代表当前实现可以省略标识。
2. UI 完成 `hello` 后，通过控制通道发送 [`start`](../modules/contract/ControlProtocol.ts)。请求包含操作标识 `op`、配置修订 `profileRef` 和可选的会话策略 `policy`。扩展接受请求后才开始创建 VPN。

空闲上限内未收到 `start`，Extension 自行调用 `stopVpnExtensionAbility` 结束（[控制通道 v2 证据](evidence/2026-10-11-control-v2.md)）。

待启用配置以不可变引用存于应用私有存储。启动参数不通过 Want、日志或跨进程事件传递 fd 和凭据。授权观察器由单一 owner 注册并配对取消。拒绝原因只能从授权回调得知，已授权无弹窗的启动不能一直等待授权回调。

### VPN 服务生命周期

华为[《连接 VPN》服务生命周期](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/net-vpnextension)规定了系统主动断开 VPN 的两种情形。其一是调用 `startVpnExtensionAbility` 的应用进程退出。其二是 VPN 服务进程销毁。ProxyPane 的[调用方](../apps/harmony/entry/src/main/ets/control/EntryRuntime.ets)位于入口主进程。该规定没有把单个 UIAbility 的 `onDestroy` 列为触发条件，也没有保证两个进程同步退出。

[单独终止入口主进程](evidence/2026-09-30-control-ipc.md)后，真机先断开 VPN，随后 VPN Extension 进程退出。单独终止 Extension 时，VPN 停止，入口主进程仍可存活。

[手机和平板移除最近任务](evidence/2026-12-17-dual-core-exit.md#补测--正式单核会话的任务移除)时均先收到 UIAbility 的销毁回调，再收到 VPN Extension 的销毁回调，随后检查确认原进程和隧道均已消失。仅退后台时连接保持。进程分离用于职责和故障隔离，不提供保活。

## 模块布局

工程按以下职责划分，不要求每个目录成为独立发布包：`modules/contract`、`modules/profile-store` 与 `apps/harmony/vpn` 均为本地源码 HAR，通过包名入口引用（引用 `.ets` 文件时使用子路径，例如 `@proxypane/vpn/HarmonyTunnel`），工程保留 `useNormalizedOHMUrl`。

| 目录 | 所有权与允许依赖 |
| --- | --- |
| `apps/harmony/entry/` | UIAbility、页面、应用用例与配置写入。声明并实现 [VpnAbility](../apps/harmony/entry/src/main/ets/vpnability/VpnAbility.ets)，注入 `libproxypane.so`（HAR 不能声明 Ability）。页面只依赖 `modules/contract`、`modules/profile-store` 与 vpn 的 `CoreSelection`（内核标识与离线校验）。会话只经控制通道 |
| `apps/harmony/vpn/` | 会话协调器、平台 VPN 封装与扩展组装。通过 `CoreSelection` 提供固定内核标识和配置派生 |
| `modules/profile-store/` | 配置仓库（[ADR 0011](decisions/0011-profile-storage-transition.md)）。UI 写入，Extension 只读一个修订 |
| `modules/contract/` | 领域类型、CoreAdapter 与平台回调定义、控制协议（请求/事件/快照、版本、传输抽象）。不依赖平台 SDK 或具体内核 |
| `native/bridge/` | Node-API/C ABI、控制服务端、线程转接、内存与回调生命周期 |
| `native/cores/sing-box/` | [内核构建](../native/cores/sing-box/build_box.py)、[OHOS Go 工具链与缓存](../native/cores/sing-box/toolchain.py)、上游补丁、符号解析和 C ABI 声明。[Go 会话包装](../native/cores/sing-box/adapter/main.go)负责离线校验和运行时控制，配套会话资源管理与默认接口监视器 |
| `tests/` | 主机单元与契约测试、真机测试脚本与夹具。fake 仅用于故障注入 |

只允许组装入口与内核适配器出现具体实现分支。内核按 coreId 注册，编译与输出目录隔离。当前应用仅绑定包内固定的 sing-box，普通包没有切换入口。[ADR 0015](decisions/0015-dual-core-process-isolation.md) 定义了未来双核包的应用级选择方式。UI 与 Extension 在装载前分别核对内核身份和进程绑定，配置修订不能改变应用的内核选择。

## 内核适配与会话控制

逻辑分层中的 `CoreAdapter` 由下列正式资源与协调契约承担（接口定义见 [`SessionResources.ts`](../modules/contract/SessionResources.ts) 与 [`Session.ts`](../modules/contract/Session.ts)），调用方按下表查找：

| 职责 | 入口与边界 |
| --- | --- |
| 能力声明 | [`CoreDescriptor`](../modules/contract/CoreDescriptor.ts) 标识版本、ABI 和逐项能力，包括连接查询 `connections`。仅 `supported` 允许启用控件，配置还可收窄能力 |
| 离线准备 | [`ProfilePreparation`](../apps/harmony/vpn/ProfilePreparation.ts) 读取指定修订，按[派生规则](#离线配置派生)准备隧道计划与内核输入 |
| 启停与取消 | [`SessionCoordinator`](../apps/harmony/vpn/SessionCoordinator.ts) 协调取消和超时，[`ResourceSessionDriver`](../apps/harmony/vpn/ResourceSessionDriver.ts) 管理本次尝试的资源与保护入口 |
| 内核资源 | [`CoreResource`](../modules/contract/SessionResources.ts) 定义启动、停止和回调排空。支持[配置热重载](#配置热重载)的内核还可替换配置。启动和重载都须在接收流量前落实本次策略 |
| 在线控制 | [`RuntimeNodeControl` 和 `RuntimeModeControl`](../apps/harmony/vpn/ExtensionHost.ts) 提供分组、选点、探测、连接查询和模式读写 |
| 平台事件 | [`HostPorts`](../apps/harmony/vpn/ExtensionHost.ts) 通过 `network` 处理[物理网络与 DNS](#物理网络快照与重置)，通过 `closeIdleConnections` 处理熄屏事件 |

规则模式沿用原配置。全局模式为接管的业务流量选择代理兜底，直连模式使用受保护的直接出站。已有显式模式的配置保留作者定义的例外，应用不重排其优先级。模式与出口先校验再切换，无法确定映射时禁用相应能力。具体条件见 [ADR 0014](decisions/0014-routing-mode-derivation.md)。

[配置分析](../apps/harmony/vpn/SingBoxProfile.ts)将内核的选择组映射为三种全局出口绑定。共享组与节点页共用选择，离线展示默认值时仍允许内核恢复缓存。专用组仅供全局模式使用。无可写组时，能否开启全局模式仍由配置能力决定。

[出口决策](../modules/contract/OutboundPolicy.ts)负责预览、选择沿用与策略解析。[会话协调器](../modules/contract/UiSessionController.ts)负责区分选中与运行修订、校验异步操作归属并发布确认值。[策略执行](../modules/contract/PolicyExecution.ts)核对重载回复，按顺序选择节点和切换模式。若共享组选择成功但模式失败，协调器刷新节点读回实际选择，保留原模式。

协调器只为出口比较保留运行模式和成员。专用组与运行出口比较，共享组与当前组成员比较。离线预览的默认值不代表已选定。在线编辑同时传入操作目标和策略，切换配置则等已有选点完成后再派生目标策略。

[会话生命周期](../modules/contract/SessionLifecycle.ts)管理控制通道的附着、启动授权、订阅和停止请求复用。[前台探测](../modules/contract/ForegroundProbe.ts)根据协调器提供的实时状态管理静默计时器，退到后台或销毁时取消计时。

[策略决策](../modules/contract/PolicyDecision.ts)按[在线变更边界](decisions/0016-session-changes.md)选择入口。热切换使用运行修订的能力，跳过正文复读和离线校验。成员、模式与重载请求携带原操作标识 `expectedOp`，跨异步边界同时核对连接代次、操作和运行修订。自动停止还须绑定原进程 `epoch`，重新握手和重试也要核对原操作。主动断开面向当前会话。在线 DNS 与应用分流编辑要求选中修订和运行修订一致。

[节点选择](../modules/contract/NodeSelection.ts)用分组的 `selectable` 和成员列表判断能否写入。只读组仍可显示当前成员。[节点控制器](../modules/contract/UiNodesController.ts)持有用户点选队列和本次重放进度。首页或节点页指定同组成员后，尚未下发的偏好让位于用户。已经下发的写入先等待结果，再核对会话身份。

每次重放写入成功都会使此前发起的列表读取失效，整轮结束后刷新分组。在线修改 DNS、调整应用分流或切换配置修订时，若共享出口组仍有选点或启动重放，须等待已接受的操作完成，再核对原会话和目标修订。只有同一配置的出口绑定未变且成员仍可用时才沿用最新选择。切换到另一份配置时按目标的出口能力和偏好决定。

仅当前快照明确给出匹配的运行修订时才发起重放。其他组继续独立恢复。附着已有连接时保留共享组的运行值。此后本入口主动重载时，按操作标识、修订和进程代际识别本次重放。快照与应答无论谁先到，每次操作只重放一次。未接受的重载只能撤销自己的重放标记。

目录刷新后，同一不可变修订沿用已有的运行能力。首次读取共享组可能在提交策略后才发现内核恢复的成员。校验重建或等效变更的应答时，只允许同一运行操作和修订的先行状态补全原本为空的成员。已有成员或其他策略字段仍须匹配。

如果首次读取在扩展处理变更期间返回，宿主先暂存读到的成员。发出变更应答后，仅当原操作仍已连接且出口仍为空时，才通过独立状态事件补全成员。这样连续修改等效偏好不会触发额外重载，旧读数也不会写入新会话。

UI 为启动请求生成操作标识 `op`；扩展协调器（[`SessionCoordinator`](../apps/harmony/vpn/SessionCoordinator.ts)）校验并记录该标识，管理启动超时与取消（[`Cancellation`](../modules/contract/Session.ts) 提供 `cancelled` 与 `whenCancelled`）。[`SessionDriver`](../modules/contract/Session.ts) 持有本次操作取得的全部资源（包括部分获取的资源）；取消或超时后，协调器等待启动工作结算，再调用 `release()` 释放资源。停止等待超时不代表释放完成，清理确认前禁止下一次启动。

完成配置准备后，`ResourceSessionDriver.start` 通过 [`HarmonyTunnel.open`](../apps/harmony/vpn/HarmonyTunnel.ets) 请求平台创建 VPN，取得 TUN 原 fd。[`NativeCoreResource`](../apps/harmony/vpn/NativeCoreResource.ts) 尝试下发[首份网络快照](#物理网络快照与重置)，再将原 fd 借给原生层启动内核。内核取得读写副本的时机见[启动策略](#路由与物理网络)。

启动不要求物理网络已在线。逐 socket 的拨号前保护回调就绪后才允许内核联网（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）。启动失败时按同一操作逆序清理已取得的资源。

### 配置热重载

`TunnelPlan` 包含 TUN 地址、路由和应用分流规则。[宿主](../apps/harmony/vpn/ExtensionHost.ts)受理重载后，新的分组读取、选点、连接操作、探测及模式读写统一返回 `busy`。快照、订阅、日志和停止仍可用。重载期间暂缓网络快照下发，跳过新的熄屏清理。

宿主最多等待 1 秒，让先前的运行时请求、网络快照通知和熄屏清理完成。内核的[异步网络重置](#物理网络快照与重置)不在等待范围内。超时返回 `busy`，不替换内核，不自动重试。用户停止或确认隧道丢失时立即唤醒等待，优先返回 `ending`。

[资源驱动](../apps/harmony/vpn/ResourceSessionDriver.ts)比较新旧生效计划。相同修订上，计划、有效 DNS、模式和出口均等效时返回 `unchanged`，确认偏好并保留原操作标识。计划一致且需要替换内核配置时进入原生层的 [`SessionOwner::Reload`](../native/bridge/session/session_owner.cpp)。

1. 用 `PpCoreCheckConfig` 预校验。此时尚未关闭旧内核。
2. 调用 `ProtectionQueue::Suspend` 挂起保护队列。
3. 调用 `PpCoreClose` 关闭旧内核及其 TUN 副本，保留平台 VPN 和原 fd。关闭成功后调用 `debug.FreeOSMemory()` 回收内存。
4. 恢复队列。调用 `PpCoreStart`，新内核按[启动策略](#路由与物理网络)从同一原 fd 取得新副本。

计划不同或确认无法原地重载时，扩展保留旧会话并显式返回 `rebuild`。[UI 协调器](../modules/contract/UiSessionController.ts)核对原会话、选中修订和停止意图，受控重建后等待匹配操作和修订的 `Connected`。仅有 `Starting` 不能确认生效。

同修订的策略在破坏性操作前被拒绝时保留原会话。切换修订时目标准备或校验明确失败，或已开始替换内核后失败，协调器请求停止并等待资源释放。重载成功时返回 `applied`，一起发布新操作标识、配置修订和策略。客户端允许对应状态事件先于应答到达，拒绝被新会话取代的结果。

## 平台回调与资源所有权

| 接口/资源 | 约定 |
| --- | --- |
| `TunnelPlan` | 描述 VPN 地址、路由、DNS、MTU 和双栈策略。平台无法兑现计划时拒绝启动 |
| VPN DNS | 必须指定服务器。否定答复、错误或无应答都可能触发其他 DNS。拦截须用肯定答复（[VPN DNS 证据](evidence/2026-10-09-vpn-dns.md)） |
| IPv6 | 始终声明地址与 `::/0`，否则 IPv6 流量可能绕过 VPN。网关使用 `fe80::`。系统内核拒绝以 `::` 为网关的路由时，平台不报告失败（[手机平台证据](evidence/2026-10-11-phone-platform.md)、[ADR 0008](decisions/0008-ipv6-bypass.md)） |
| Extension 启动输入 | 启动许可通过 Want 传递。配置修订和策略通过控制通道传递（[ADR 0007](decisions/0007-control-channel-v2.md)）。Extension 按引用读取并校验一个不可变修订，不可读或校验失败即拒绝联网 |
| [`TunnelResource.open()`](../modules/contract/SessionResources.ts) | 在 Extension 内通过已授权平台 API 获取 fd。只允许当前 session 调用，禁止内核自行打开 `/dev/net/tun` |
| TUN fd | 平台持有原 fd。[`openHarmonyTun`](../native/cores/sing-box/adapter/harmony_tun.go) 用 `F_DUPFD_CLOEXEC` 创建副本，由 `harmonyTun` 持有，随入站关闭。非阻塞标志与原 fd 共享。各实现须明确复制和关闭的责任方，避免重复复制 |
| 出口保护策略 | 逐 socket `protect`（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）。内核 TCP/UDP、DNS、资源获取、探测和节点连接都必须在发送前经保护回调，失败不联网 |
| [`SocketProtector.protect(fd)` / `TunnelResource.protect(fd)`](../modules/contract/SessionResources.ts) | 仅在平台保护成功后才可 connect/send。失败时关闭 socket。拨号已放弃且请求尚未交付时，跳过平台调用（[控制通道 v2 证据](evidence/2026-10-11-control-v2.md)） |
| 保护副本 | 桥接用 `F_DUPFD_CLOEXEC` 复制 fd，只向平台交付副本。即使结果迟到，也要等平台调用结算再关闭副本 |
| 停止后的保护 | 平台对非 socket 描述符或已销毁的 connection 仍可能返回成功。停止开始后由会话拒绝保护请求（[重复启停证据](evidence/2026-10-09-repeat-cycles.md)） |
| 出站 socket | 拨号自身的 fd 由内核管理，超时或取消后可立即关闭。迟到的保护只能落在桥接持有的副本上，不会作用于复用该号码的其他连接 |
| [`HarmonyNetworkMonitor`](../apps/harmony/vpn/HarmonyNetworkMonitor.ets) | 采集并去重[物理网络快照](#物理网络快照与重置)。停止时注销监听，若注册稍后才成功，由注册回调注销 |
| `paths` / 密钥 | 由宿主传入当前配置会话目录与必要资源。拒绝绝对/越界路径。这是受控配置策略，同进程原生内核不具备独立 OS 沙箱隔离 |

原生层的同步回调需要等待 ArkTS 异步执行 `protect`。Native 工作线程可等待有界完成，ArkTS/事件线程不得同步阻塞等待同一个回调。禁止跨线程直接调用持有的 ArkTS 对象。不同内核的 runtime/异步调度器单独适配。等待失败必须终止该连接。

回调取消、超时和晚到的结果必须和 fd 生命周期一起验收。

API 22 起的 `protectProcessNet` 经实测不保护同进程 Native socket，不用于这条桥接（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）。保护失败与内核连接回流 TUN 须写入诊断日志，便于定位用户反馈。

### 订阅与运行时资源

订阅下载和内核运行时资源使用[不同的网络出口](configuration.md#订阅与运行时资源)。[配置更新](configuration.md#配置修订与运行会话)按运行修订决定是否热重载。

### 停止与资源释放

协作式停止按以下顺序执行。

1. 拒绝新命令和新拨号，取消任务。
2. 停止内核，回收内核的 TUN 副本。
3. 排空回调并解除监听。
4. 释放平台 VPN 和原 fd。
5. 发布终态。

启动任一步失败按逆序回收。平台 `destroy` 关闭原 fd，内核只关闭自有副本（[direct 证据](evidence/2026-09-29-singbox-direct.md)）。

上述是进程仍存活时的协作式清理。被系统杀死时不能依赖 onDestroy、finally 或终态事件执行。对端只使本地句柄/订阅失效，不能伪造清理成功。OS回收的 fd/进程资源与应用留下的入口文件分开验证，下次显式启动校验旧 serviceEpoch 后清理残留。

**每个 Extension 进程最多承载一次会话。**

UI 发起停止后，Extension 进程在 `onDestroy` 后退出。再次启动会创建新进程。早期实验未观察到环境清理回调，不能据此推断钩子一定未触发（[进程边界实验](evidence/2026-10-11-process-boundary.md)）。

据此 Native 会话所有者（`native/bridge/session`）在首次启动时锁定所在进程。任一 ArkTS 环境退出也会锁定进程。锁定不随干净停止解除，此后的启动以 `process_session_used` 或 `process_environment_exited` 明确失败。

无效输入不占用进程。所有者及其保护队列和派发器存活到进程结束，迟到的回调与内核线程不会触及已释放的状态。

| 环节 | 所有者与约定 |
| --- | --- |
| 内核启停 | `PpCoreStart/PpCoreClose` 在工作线程执行。停止先关闭保护入口以唤醒等待中的内核线程，再关闭内核。内核清理不确定时每次停止都失败，不能按正常排空路径释放派发器 |
| 逐 socket 保护 | 每个会话一个线程安全函数把请求交给 ArkTS 线程。交付时才取出副本，平台调用结算后由 `sessionSettle` 关闭。所属环境退出后拒绝再派发 |
| 回调排空 | 停止成功后等待全部保护工作线程返回、已交出的副本全部结算，再释放派发器并等待其 finalize。每步等待有界，等待 finalize 期间并发排空返回 `drain_pending`。超时保留剩余资源的所有权，可重试，不重复释放线程安全函数，也不能据此关闭已交出的副本 |
| 环境清理钩子 | 会话与控制服务各用[独立的注册键](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-guides/napi-faq-about-stability/)，分别中止本环境仍持有的派发。会话钩子还会锁定进程，保留会话所有者、保护队列及已交出的副本。正常停止不依赖钩子执行 |
| Extension 结束 | 释放结算后，`ExtensionSession` 调用 `stopVpnExtensionAbility`。无论成功（Idle）还是失败（Failed），都不再等待新会话。失败时由进程退出回收剩余内核资源和平台 VPN |
| 停止超时 | 若释放尚未结算，Extension 继续运行，直到释放结算或由 UI、系统结束 |

控制通道和保护回调共用[同一实现](../native/bridge/tsfn_gate.h)，各自持有一个线程安全函数。非阻塞投递、释放与终结回调在各自的锁内串行，等待终结时不持该锁。队满时仅拒绝本次投递。正常停止和环境退出至多一方释放引用，收到 [`napi_closing`](https://nodejs.org/api/n-api.html#reference-counting-of-thread-safe-functions) 后不得再使用句柄。

[鸿蒙适配层](../apps/harmony/vpn/HarmonyExtensionExit.ets)只在停止扩展抛出或异步返回数值错误码 `16000050` 时等待 500 ms，再尝试一次。每次请求前检查原扩展的 epoch 是否仍有效，销毁回调使其失效。

重试不重复清理资源，也不主动重连。最后一次失败仍向上抛出，不能据此确认进程已退出。进程日志仅保留停止接口已知错误码和重试事件，其他异常统一记为停止失败。见[手机对照](evidence/2026-12-19-vpn-tunnel-liveness.md#异常清理后的手机重连)。

### 隧道状态

[手机对照](evidence/2026-12-19-vpn-tunnel-liveness.md)表明扩展仍能执行时接口可能已关闭。`ExtensionHost` 通过临时套接字读取 `vpn-tun` 的 `IFF_UP`。进入 `Connected`、处理有效的 `hello` 或 `snapshot`、采样流量时都会检查。探测只关闭自己的套接字。

DOWN 或明确缺失（ENODEV、ENXIO）触发一次 1 秒后复查。重复请求不改变期限。恢复 UP、无法判断或退出连接态均取消复查。同一会话复查仍关闭或缺失时走原停止流程，不自动重连。没有常驻新定时器，无订阅且无控制请求时不保证即时发现。零流量不触发停止。

[结束途径实验](evidence/2026-10-12-stop-paths.md)确认了受测构建的 Extension 自停会结束进程。当时系统未提供设置关闭或另一 VPN 接管的路径，低内存回收与崩溃未实测。新系统若提供额外退出路径，须重新验证进程边界。若环境退出但进程存活，仍按[契约缺口](research/platform-feasibility.md#m2-环境退出与在途保护的契约缺口)处理。

## 配置派生与 Extension 组装

### 离线配置派生

UI 入库和 Extension 启动共用[离线派生](configuration.md#离线配置派生)，将用户配置转换为隧道计划和内核输入。平台接管 TUN、出口保护与应用范围，拒绝无法安全执行的拨号和资源选项。

### Extension 组装

`VpnAbility.onCreate` 先核对启动标识和扩展进程锁，再独立核对内核绑定。全部通过后才打开控制端点 `files/vpn-control.sock`。

#### 握手与会话

1. 每条连接先发送 `hello`。修订号包含应用版本码、安装更新时间、内核 ID 和桥 ABI。
2. 握手失败时，服务端丢弃该连接的排队帧。握手成功后，后续请求必须携带本进程的 `epoch`。
3. 首个 `start` 创建进程内唯一的 `ExtensionSession`。会话期间重复原启动操作会返回快照。使用其他启动标识返回 `busy`，扩展退出期间返回 `ending`。

`ResourceSessionDriver` 通过 `ProfilePreparation` 准备 `HarmonyTunnel` 和 `NativeCoreResource`。即使会话已干净停止，当前进程也不再接受新的启动。

#### 订阅与查询

| 数据 | 交付方式 |
| --- | --- |
| `state` | 用微任务合并变更，再推送给订阅者 |
| `traffic` | 仅在 `Connected` 且有订阅者时启动链式定时器。每秒采样一次 `vpn-tun` 字节计数，用十进制字符串保留精度 |
| `logs` | 客户端按单调游标从[服务内存环](#诊断包)（`sessionLogs`）拉取 |

[分组测速](../modules/contract/BatchProbe.ts)按[单次探测上限](../modules/contract/ControlProtocol.ts)串行分批，扩展同时只接受一个探测请求。每批最多 8 个节点，适配层并行探测，按请求顺序返回。每个节点从开始探测起独立计时，停止会话可取消在途探测。界面取消后丢弃本批结果，不再发送下一批。

#### 路由与物理网络

[路由计划](../apps/harmony/vpn/singbox/RoutingPlan.ts)计算界面能力和可选出口。[规则派生](../apps/harmony/vpn/singbox/RouteDerivation.ts)将计划写入运行时副本，不开放控制端口。

sing-box 的 `default_mode` 参与构造可切换的模式列表，可能需要保留 `Rule`。[配置派生](../apps/harmony/vpn/SingBoxProfile.ts)将上游配置 `options` 与本次策略 `policy` 一起交给适配层。离线校验、启动与重载共用这一请求格式，实际启动模式由 `policy.mode` 指定。

内核恢复缓存后，[`routingPlatform.OpenInterface`](../native/cores/sing-box/adapter/routing.go) 先应用明确指定的全局成员，再设置本次模式。未指定成员时沿用内核选择。策略设置成功后，适配器才复制平台已有的 TUN fd 供内核读写。设置失败时不创建副本，扩展不发布连接成功，并按[停止流程](#停止与资源释放)清理已取得的资源。

- 在线进入全局模式时，应用生成的内部选择器会再次指定目标。
- 原生选择器沿用内核选中项。首页和节点页共用分组结果，用户主动选择出口时才切换成员。
- `ExtensionHost` 通过 `get_mode`、`set_mode` 和 `select` 在线切换模式与出口，无需重启 `:vpn`。重载期间拒绝并发的 `set_mode` 和 `select`。
- `ServiceSnapshot` 在 `waiting` 阶段省略 `profileRef` 和 `policy`。其他阶段按可用值返回。启动中的配置引用不能证明内核已连接。

##### 物理网络快照与重置

切网后，新建的[受保护连接](evidence/2026-10-11-phone-platform.md)无需重新绑定接口。出口继续逐个保护 socket，不启用多接口拨号。sing-box 仍需获知默认接口，缺失时会暂停 URLTest 等[周期任务](evidence/2026-12-26-default-interface.md#统一快照与重置顺序)。

[`HarmonyNetworkMonitor`](../apps/harmony/vpn/HarmonyNetworkMonitor.ets) 使用 `ohos.permission.GET_NETWORK_INFO` 采样。`sessionUpdateNetwork` 通过 [`PpBoxUpdateNetwork`](../native/cores/sing-box/pp_box_abi.h) 一次下发接口与 DNS。

| 采样结果 | 处理 |
| --- | --- |
| 在线 | 仅系统默认物理网络提供接口名、类型、MTU 和计费标记。DNS 优先使用默认网络，其他可读取的物理网络按网络 ID 排序补充，排除 VPN。Go 按接口名查询系统索引 |
| 确认无可用默认接口 | 默认网络 ID 为零、默认网络不受支持、属于 VPN 或明确缺少互联网能力时，省略接口并清空 DNS |
| 未能确定 | 默认网络暂时不在枚举结果中、`networkCap` 字段缺失、读取默认接口或查询索引失败时，保留上次成功快照 |

宿主只在下发成功后更新去重依据。默认网络 ID、链路地址和路由只在宿主内存中比较。地址和路由列表缺失时按空列表处理，比较时忽略枚举顺序。在线期间这些值变化时，仅传递 `pathChanged` 标记，原值不写入日志或传给内核。

- 启动前，`NativeCoreResource` 等待首次采样与下发结束，再检查取消。没有快照也允许启动。首次连接后，`ExtensionHost` 安排 1 秒后核对，并在监听注册成功时另行触发常规刷新。
- 常规刷新串行执行，网络事件防抖 250 毫秒。未能确认在线时安排一次 1 秒后的核对。启动和刷新共用一个核对定时器，遇到正在防抖的事件让其先处理。核对不循环，监听注册失败也不轮询。
- 重载沿用最近的快照，结束后若仍连接就重新采样。停止时取消定时器并丢弃迟到事件。

运行中的[Go 监视器](../native/cores/sing-box/adapter/network_monitor.go)先发布快照。仅 DNS 或计费标记变化时，后续查询使用新值，已有连接保持。失网、恢复、默认接口名称或索引、网络类型、MTU 变化或收到 `pathChanged` 时才通知默认接口回调。sing-box 异步处理重置，可取消尚未执行的更新。[固定版本补丁](../native/cores/sing-box/default-network.patch)保留网络类型，让失网与在线变化共用串行重置逻辑。初始无网只暂停，运行中失网还需回收旧连接，恢复时唤醒。

#### 控制连接与退出

UI 通过 `ControlSessionClient` 和 `ControlTransport`（`LocalSocketTransport`）连接扩展。启动前先尝试 `attach` 现有端点，避免重复调用 `startVpnExtensionAbility`。快照不包含内核或平台的原始错误。

每个新连接先用 `hello` 核对协议修订并取得扩展代次。握手期间客户端拒绝业务请求，不排队或沿用上次连接的代次。回复、发送失败、超时和断链只能结算同一请求一次。发送同步抛错和异步失败都清理待答项及定时器，迟到的失败不能关闭已经恢复的通道。

[控制客户端](../modules/contract/ControlSessionClient.ts)在断链且无法确认结束时丢弃旧传输，进入 `syncing`。前台核验和定时恢复共用一次在途探测。重试间隔从 500 ms 退避到最多 4 秒。首次附着遇到暂时性错误后最多自动重试 3 次。已连接后意外断链按需重连并恢复订阅，不受这 3 次限制。

首次附着因暂时性错误进入 `syncing` 时，[会话生命周期](../modules/contract/SessionLifecycle.ts)在恢复连接后发起首次订阅。取得快照并调用订阅后，控制客户端负责恢复订阅。即使第一份订阅应答丢失，UI 也不再补发。

停止结果未知时只读核验，最多自动探测 4 次，耗尽后仍可在回到前台时核验。UI 不因断链重发停止命令，用户仍可再次断开。自动停止只针对发起时的扩展和操作。发现替代会话时放弃原停止意图，恢复新会话的订阅。

终态快照要求当前扩展处于 `ending`，且会话状态为 `Idle` 或 `Failed`。等待启动的 `waiting / Idle` 仍持有端点。停止应答丢失时，同一操作的终态事件与随后的 EOF 可以确认结束，并保留清理错误。仅 EOF 或超时不能确认结束。附着或重连遇到[端点已消失](../modules/contract/ControlTransport.ts)的错误也可判定 `service_ended`。

客户端在发布结束前同步解除旧传输与会话的关联。旧探测、订阅和关闭回调不能重复通知或覆盖新连接，相关时序由[控制客户端测试](../tests/session/client.test.cjs)覆盖。

以下情况触发宿主退出。

- 控制端点打开失败。
- 端点打开后 10 秒内没有收到 `start`，或启动前收到 `stop`。
- 创建会话失败，或首个启动请求未被会话接受。
- 会话释放已结算。此时回复中的 `phase` 为 `ending`。

宿主先等在途处理结束，再发送终态事件。停止请求方收到终态应答后主动关闭通道，避免宿主提前关闭通道导致应答丢失。会话创建前取消启动也遵循这一顺序。其余连接由宿主发起关闭。等待在途处理和客户端关闭共用 1.5 秒预算，到期后宿主关闭剩余连接。[原生服务端](../native/bridge/control/control_server_engine.cpp)为每条关闭中的连接设置 1 秒发送期限。宿主不保证超时后仍能送达所有回复。最后停止端点并调用 `stopVpnExtensionAbility`。

### 熄屏清理

熄屏后，音乐播放和消息收发仍可能需要 VPN。旧实现用 `DevicePause()` 暂停部分周期任务，等亮屏时调用 `DeviceWake()` 恢复。如果亮屏事件漏送或唤醒失败，URLTest 等任务可能一直停摆。

清理空闲连接无需配对唤醒，因此移除了屏幕事件对内核暂停状态的控制。代价是周期任务可能继续运行，增加耗电。尚无证据确认漏唤醒导致了此前的后台断网。

`HarmonyScreenMonitor` 仅订阅 `usual.event.SCREEN_OFF`。连接期间，宿主调用 `sessionCloseIdleConnections()`（`PpBoxCloseIdleConnections`）。各出站和 DNS 传输自行回收空闲连接。

- 清理期间收到的熄屏事件直接丢弃。清理结束后不补执行。
- 重载或停止期间跳过新事件。重载后宿主不重放旧事件。
- 清理失败时记录错误。下次熄屏仍可触发清理。

## 会话与事件

[UI 会话状态机审计与 UML](reviews/2026-12-20-ui-session-state-audit.md) 记录了 `0a979a1` 的状态转移、并发边界和重构评估。跨进程会话资源、重启交接、单核装载与 IPC 中断见[进程边界、装载与交接](#进程边界装载与交接)。

### 入口与状态

[Index](../apps/harmony/entry/src/main/ets/pages/Index.ets) 保留导航、窗口环境、跨页交互与页面生命周期。每个入口创建一个 [EntryRuntime](../apps/harmony/entry/src/main/ets/control/EntryRuntime.ets)，负责装配客户端、控制器、通知和授权监听，并向页面发布状态。

入口退出时先标记已销毁。随后停止日志和连接读取，释放分流编辑器，解绑前后台事件。最后停止会话同步与测速，释放观察者并关闭控制通道。初始化中途失败沿用同一释放路径。隧道依然由扩展进程持有，页面销毁不会主动断开 VPN。

### 命令与展示

[会话协调器](../modules/contract/UiSessionController.ts)核对策略操作归属后，通过 `onPolicyError` 交付本次操作的资源键。[入口](../apps/harmony/entry/src/main/ets/control/EntryRuntime.ets)仅在前台翻译并展示，不将 `onShow` 诊断消息转成用户提示。节点选择和测速结果独立于后续的列表回读。偏好写入默认由[存储层](../modules/contract/SessionPreferences.ts)报告失败。需要说明具体结果的操作由调用方提示，同批写入的其他操作仍按各自约定处理。各类提示的展示位置与验收见[用户反馈](ui-feedback.md)。

策略写入丢失应答并进入 `syncing` 时，若操作仍属于原会话，提示一次结果未确认。已确认的出口切换与未确认的模式切换分开说明。此时不重发命令或保存未确认的设置。用户主动停止、会话被替换或页面销毁后，旧操作不再提示。

[会话操作](../modules/contract/SessionOperations.ts)从相同的状态派生展示忙碌、命令互斥和停止抢占权限。短策略写入保持开关外观，阻止再次启动，允许停止抢占。进入受控重启后由切换流程独占停启。首页电源键启用和点击共用 [powerAction](../apps/harmony/entry/src/main/ets/control/SessionPresentation.ets)，普通启动在 runConnect 再核对会话状态。手动重连、配置切换和策略变更需要重建时，共用[停止、等待释放和启动流程](../modules/contract/UiSessionController.ts)。手动重连直接停启时，启动获准即可结束等待。凡是扩展返回 `rebuild` 触发的重建，包括手动重连先尝试重载的情况，都按[配置热重载](#配置热重载)确认生效。

### 配置与会话

[UiProfileController](../modules/profile-store/UiProfileController.ts) 发布选中配置和逐项更新错误。[ProfileBinding](../apps/harmony/entry/src/main/ets/control/ProfileBinding.ets) 负责存储、校验和离线节点投影。列表和正文读取共享同一刷新序号，更新的读取开始后，旧结果与旧错误都失效。选择或更新配置后，在线重载有两个前提。最新一次读取和节点投影必须成功。

选中项的标识、正文和链接修订也必须与操作结果一致。若选中 B 后 A 仍在运行，刷新或重导 A 产生新修订时，只请求停止仍匹配的旧 A，不自动启用新修订或 B。

运行配置由会话协调器发布，允许与选中配置不同。切换进度与目标修订一起保存，页面只接收配置 ID 和阶段。重连只由本次操作的结果结算。同一张卡片的旧修订快照不能清除新修订的失败状态。同修订重载也需阻止并发写入，即使没有切换提示。首页、配置页和切换选单从同一会话快照与本地目录派生[配置展示与重试入口](ui-feedback.md#配置选择与当前连接)。

配置控制器根据会话忙态、启动阶段和正在执行的配置操作统一判断能否写入。切换期间不接受或排队新的选择、刷新、导入、编辑保存或删除，删除确认返回时也要重新检查。本入口的 `profileBusy` 持续到交接完成，期间禁用「更多操作」。[共享存储队列](#订阅更新)只串行执行单次存储操作。允许主动断开，策略受控重启的互斥规则见上节。

首页不提供独立的手动重连按钮。已有配置写入时，协调器的手动重连命令与在线策略修改在停机前返回。启动 VPN 的配置忙态检查只看实际写入，避免受控重连被自身阻止。重连时允许旧服务受控停止。新服务在启动应答前后结束都要解除切换限制，迟到的应答不能恢复已结束的运行配置。

[会话偏好](../modules/contract/SessionPreferences.ts)由应用入口持有。初次读取期间按顺序保存编辑请求，读取结束后合并并串行写入。每份成功写入的快照只确认它覆盖的请求，后续失败不撤销已确认的结果。仅文件缺失按首次使用处理。读取失败、文件大小非法或版本不兼容时，保留内存状态并提示用户，成功重读前禁止覆盖原文件。

[首页流量与会话展示](../apps/harmony/entry/src/main/ets/control/SessionPresentation.ets) 分开更新，计时和上下行读数仅供首页使用。配置表单共用一套弹层状态，草稿留在表单组件，配置弹层的重开和草稿释放遵循[退场规则](arkui-state-management.md#弹层退场期间的再次打开)。节点页与设置页分别管理自己的弹层，分流页管理手动输入包名的弹层。

### 订阅更新

同一进程内访问同一存储目录的入口共用写入队列。下载结果须在提交时[复核配置身份和修订](configuration.md#订阅更新)。

### 应用分流

[UiAppProxyEditor](../modules/contract/UiAppProxyEditor.ts) 维护两份独立名单和本次编辑的模式。跟随配置的只读名单来自当前路由能力中的 `profileApps`，使用平台覆盖前的已校验应用范围。会话运行时按运行中的配置版本读取，离线时按选中配置读取。缺少分析结果时显示不可用。

编辑器、扩展和平台映射使用 `selfInfo().bundleName` 获取实际包名。扩展在启动和重载时按[应用范围规则](configuration.md#隧道与应用范围)生成生效的 `TunnelPlan`，平台映射再次核验。离线预览和存储保留原名单，历史条目允许查看与删除。

内置应用目录提供名称和选择入口，更新目录不改写已保存的包名。手动添加的行草稿由弹层持有，预览和提交共用编辑器的校验与去重逻辑。任一项无效时整批不写入，全部有效时只追加新项。名单变更通过偏好存储串行保存，保留上次确认的策略。

首页和设置共用分流编辑器，打开及退出提交前都检查配置写入与会话状态。在线写入配置时提示配置更新中。自动重载和受控重建期间沿用配置页的会话忙态。收到启动应答后仍须等服务确认。遇到冲突只提示一次，退出时恢复已确认的策略。

离线写入配置期间仍可编辑分流。进入应用选择器时保留草稿。退出分流页时只提交一次变更，由会话协调器负责校验、按需重连和确认策略。失败时界面回到会话当前策略，写入失败另行提示。

### 入口可见性

[EntryLifecycle](../apps/harmony/entry/src/main/ets/control/EntryLifecycle.ts) 合并页面与 Ability 的前后台信号，按实际可见的导航目的地决定读取范围。Ability 先写进程事件再发信号，页面已显示时也要重读可见的进程记录。入口销毁时先停止接收可见性变化，再解绑相同回调并释放各控制器。销毁后返回的初始偏好和配置正文不再投影到界面。

### 连接通知

[VpnNotificationController](../modules/contract/VpnNotification.ts) 维护通知目标、权限查询和打开系统设置的忙状态。启动时先记录目标，再查权限。并发被动查询共享一次读取，打开系统通知设置使旧读取失效。发布和撤销串行，收尾前重新检查目标。页面销毁后不再打开设置或回写界面，已交给系统的调用由平台完成。

### 连接读取

入口运行期间，连接页保留筛选和暂停选择，详情及菜单随页面关闭。由 `EntryRuntime` 把可见性、会话标识和暂停意图传给 [UiConnectionsController](../modules/contract/UiConnectionsController.ts)。控制器拥有单个定时器和一个在途读取。首页与设置页只取计数，连接管理读取分页列表，其他页面和后台停止轮询。

每次刷新最多请求 32 页，空页也计入。按[控制协议](../modules/contract/ControlProtocol.ts)每页最多 128 条、每帧最多 256 KiB，单次列表读取至多接收 4096 条、8 MiB 响应正文。长记录可能提前用尽页数。第 32 页仍有下一页时，客户端报告本次读取失败，保留上次完整快照，允许原通道重试。该限制不约束内核生成快照时的内存占用。

暂停时停止自动轮询，执行断开或清理后只补读一次。用户恢复更新后继续轮询。切换视图时旧请求由控制客户端收尾，控制器丢弃迟到结果并停止翻页。切换会话清空旧快照，销毁后不再发布状态。

### 日志读取

[日志会话](logging.md#日志读取)拥有读取游标和定时器，消费者负责释放订阅。

### 应用语言

[语言匹配](../modules/contract/Localization.ts)按系统偏好顺序选择支持的语言。中文优先使用明确的文字标记，未标记时港澳台使用繁体，其他地区使用简体。没有匹配项时使用英语。手动选择优先，[展示偏好](../apps/harmony/entry/src/main/ets/control/DisplayPreferences.ets)通过 PersistenceV2 保存语言和连接筛选，恢复跟随系统时重新读取偏好列表。

[入口页](../apps/harmony/entry/src/main/ets/pages/Index.ets)监听系统配置变化和前台事件，销毁时注销。系统语言偏好不可读时尝试系统语言，再回退到英语。无法创建指定语言的资源管理器时临时使用系统资源，保留用户选择供下次刷新重试。

配置、测速地址或手动包名表单打开时，等表单关闭后再读取最新系统语言，避免重建控件丢失草稿。

生效语言变化时替换[资源读取器](../apps/harmony/entry/src/main/ets/control/Language.ets)。界面按新语言重建控件，重新投影会话和配置错误。通知仍通过原队列更新同一条记录。运行时和 VPN 会话由原所有者持有。模板按语言缓存，参数只替换一次。节点名称、订阅名称和应用目录中的品牌名按原文显示。取舍见 [ADR 0013](decisions/0013-localization.md)。

### 进程日志

入口与 Extension 分别持有各自的事件文件，界面与导出共用[进程历史分组和轮转规则](logging.md#进程日志)。

### 诊断包

内核原文只在有界内存中缓存，复制或导出前须经用户确认。具体的[读取上界、隐私提示与临时文件清理](logging.md#诊断包)由日志指南维护。

## 进程边界、装载与交接

### 会话资源与状态迁移

资源驱动独占每次准备返回的平台与内核资源。平台封装不自行派生路由。Native 适配负责 TUN 副本、保护副本和回调的最终释放。进程内的会话上限与 Extension 结束见[平台回调与资源所有权](#平台回调与资源所有权)。驱动在销毁平台 VPN 前等待在途保护与 Native 回调排空，失败保留对应所有者供重试。

sing-box 的一次性关闭若失败，或 New/Start 返回错误而无法确认内部清理结果，保留清理未确认状态并拒绝进程内重启。后续停止仍返回失败，不把第二次 Close 的已关闭错误解释为成功。仅进程结束后才能重新核验资源。不能据此跳过平台 VPN 与回调释放验证。

下图只列出[扩展协调器](../apps/harmony/vpn/SessionCoordinator.ts)维护的[五种会话状态](../modules/contract/Session.ts)。
[应用入口](../apps/harmony/entry/src/main/ets/control/EntryRuntime.ets)负责授权。配置准备属于 `Starting` 阶段。
[扩展组装层](../apps/harmony/vpn/HarmonyExtensionAssembly.ets)接入[物理网络变化](#物理网络快照与重置)。重置网络本身不改变会话状态。

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Starting: start accepted
  Starting --> Connected: core ready
  Starting --> Stopping: failure, timeout or stop
  Connected --> Stopping: stop or destructive reload failure
  Stopping --> Idle: resources released
  Stopping --> Failed: cleanup failed
  Failed --> Stopping: retry stop
```

停止等待超时会返回带 `stop_timeout` 的 `Stopping` 快照。后台释放继续执行。图中的重试是协调器支持的转换。正式扩展在释放结算后请求退出，不等待下一次重试。

扩展受理启动后异步获取资源，允许停止请求取消启动。UI 执行器拒绝忙碌时的重复启动。

按[控制协议](../modules/contract/ControlProtocol.ts)，握手建立 `epoch`，请求用 `id` 匹配应答，启动和重载请求用 `op` 区分操作。会话快照中的对应字段为 `operationId`。[控制客户端](../modules/contract/ControlSessionClient.ts) 丢弃旧传输的帧、没有待处理请求的应答，以及 `epoch` 不匹配或 `seq` 不递增的事件。订阅事件只有状态和流量，策略组及日志按请求读取。

控制请求失败时，`ControlResponse.error` 携带错误码。`ServiceSnapshot.reason` 可提供启动失败的诊断码。
`SessionSnapshot.error` 仅区分 `none`、`start_failed`、`start_timeout`、`stop_timeout` 和 `cleanup_failed`。
界面按错误码展示文案。控制协议没有通用的 `stage`、`retryable` 或诊断 ID 字段。

### 重启交接

正式应用当前仅提供 sing-box（见[模块布局](#模块布局)），普通包没有换核入口。

[UI 协调者](../apps/harmony/entry/src/main/ets/control/CoreHandoff.ets)在停止前持久化操作标识。[原生桥](../native/bridge/core_handoff.cpp)用短时排他锁串行检查并原子替换私有文件 `core-handoff.v1`。UI 和扩展各自持有独立的进程锁（`.ui`、`.vpn`）。启动记录写入成功后才保留锁，进程退出时由系统释放。同进程重建 Ability 时复用已有的 UI 锁。

**启动许可**

1. UI 每次启动扩展都签发一次性随机标识。Want 只携带该标识，不能指定内核。
2. 扩展先读 `parameters.ppLaunch`。只有缺少该字段时，才从[授权弹窗的单层包装](evidence/2026-12-20-vpn-authorization.md#定位)读取 `parameters.myParams.ppLaunch`。
3. 扩展只向原生桥提交一次。原生桥在事务锁内核对启动标识，确认 UI 锁仍被持有且扩展锁可取。在[手机 Release 实测](evidence/2026-12-25-release-vpn-admission.md)中，跨进程 `kill(pid, 0)` 可能返回 `EACCES`，因此普通启动不查询其他进程的 PID。直接值无效或遭拒时，不再尝试其他路径。
4. 准入时消费标识。重新签发或保存交接意图都会作废旧许可。撤销交接也不会恢复旧许可。

**交接条件**

交接期间拒绝新扩展。在线交接要满足四个条件。

- 停止成功。
- 扩展确认资源已释放。
- 旧扩展 PID 已消失。
- 进程锁已空闲。

交接时对已记录的旧进程，必须同时取得进程锁并由 `getpgid` 返回 `ESRCH` 才确认退出。查询被拒绝或 PID 被复用时阻止交接。即使没有会话，也要确认扩展不在运行。新 UI 核实旧进程退出后才装载内核。提交成功后才能再次启动。同步拒绝时撤回意图。返回结果未知时不自动重试。

**中断恢复**

| 冷启动时的状态 | 处理 |
| --- | --- |
| 交接已授权 | 接管交接 |
| 写入意图后未授权，或装载未提交 | 恢复原固定选择 |
| 身份不明 | 阻断 |

旧 UI 已退出时，新 UI 在以下条件全部满足时也可撤回意图，按原选择恢复附着。

- 交接尚未授权，阶段为 `stopping` 或 `released`。
- 扩展仍持有进程锁，且记录中的扩展 PID 有效。

已授权的交接不适用此例外。普通启动只在交接锁忙时重试，间隔 25 ms，最多四次。UI 销毁时取消等待。

### 单核装载

UI 和扩展分别以包内固定的内核 ID、家族和 ABI 调用 `bindCore`。同一进程重复绑定同一身份无副作用，错误身份不能覆盖已有绑定。绑定只核对身份，未绑定时校验、启动、重载和下发网络快照返回 `core_not_bound`。

[公共桥](../native/bridge/core_loader.h)随进程共享装载结果。[sing-box 适配器](../native/cores/sing-box/core_adapter.cpp)只解析打包时指定的库，首次配置校验、下发网络快照或启动会话可触发装载。完整解析后发布函数表，失败在本进程内保持，停止会话不卸载库。空会话清理和元数据查询不触发装载。

coreInfo 的 linked 表示允许尝试使用，loadState 才是该进程的即时装载状态。UI 启动时缓存的能力描述不能用于判断扩展是否已加载。装载失败返回 core_load_failed。

### 原生会话错误

[会话所有者](../native/bridge/session/session_owner.cpp)只将固定错误码写入失败结果和会话快照的 `error` 字段。[N-API](../native/bridge/session/session_napi.cpp) 同步异常和 Promise 拒绝使用相同的 `code` 与 `message`，不传递内核错误原文。

离线配置校验仅将 `invalid_config` 识别为配置无效，其他异常按操作失败处理。旧版已保存的 `core_check:*` 仍可映射为通用文案。内核自行输出的日志可能包含原始错误。

### 进程与通道中断

IPC 的连接状态独立于上述 VPN 状态机。通道断开先标记状态不可确认、停止显示有效连接，不能直接把 EOF 当成 Extension 死亡。EOF 后重连既有端点时，按[控制连接与退出](#控制连接与退出)判定服务是否终止。能够确认服务死亡时，会话已终止并附异常原因。

若仍无法确认则保持待同步，不假造诊断原因。VPN 服务本身已死亡时不要求它继续走 Stopping 或发出终态事件。

待同步期间用户再次点击连接也不能绕过旧会话核验。先恢复已有服务并取权威快照。若旧会话仍在运行则显示其状态，不重复启动。

只有通过已验证的平台路径确认旧会话终止并完成必要资源核验后，才可依据新的用户操作创建会话。无法确认时保留待同步并提供停止路径，不调用启动接口试探。生产端的存活/终止判据必须来自应用可使用的已验证能力，测试工具观察 PID 只能作为旁证，不能成为产品依赖。

| 事件 | 恢复规则 |
| --- | --- |
| 入口主进程退出 | 结束本次应用运行会话。重开时只恢复持久化配置，不恢复 `connected`，不自动启动 VPN |
| 仅 Extension 退出 | UI 清除旧 `serviceEpoch` 的操作和投影，显示中断或待确认。用户可以主动重连。新服务必须使用新的 `epoch` |
| 仅 IPC 中断 | 按[控制连接与退出](#控制连接与退出)重连已有服务并读取快照。不得调用 `startVpnExtensionAbility` 拉起新服务 |

用户停止或撤销授权优先。此时禁止恢复连接业务。为执行和确认停止，可以重连已有端点，也可以调用经验证的平台停止接口。IPC 失联时断开按钮仍应可用。停止未确认时显示正在停止或结果未知。持久化记录不能证明服务仍然存活。

首版不承诺系统级 kill switch，异常断开可能恢复系统直连。UI 存活时及时提示保护中断。入口进程也退出时，应用只能在下次打开时重新核验，无法保证发出通知。

## 编译选择与版本

当前构建脚本只接受一个已适配的具体 coreId。双核目标要求显式列出两个固定实现，核对包内容、符号、传递依赖和运行时装载记录。缺失、多余、未知或未适配的实现均拒绝。内核控制 API 默认不监听网络。若必须经本机 HTTP 控制器，须验证回环绑定、鉴权、端口生命周期与关闭清理，不暴露给局域网。

[内核注册表](../config/cores.json)登记 sing-box 的上游提交、补丁集、工具链、构建标签、ABI 声明与产物摘要。
[内核构建](../native/cores/sing-box/README.md#构建与校验)单独记录源码与产物清单。[应用构建脚本](../apps/harmony/build.py)校验库的格式、SONAME、导出符号、头文件和固定摘要。
mihomo 和 clash-rs 缺少构建适配，选择即失败。

设置列表仅显示应用版本名。关于页从已安装包读取 `versionName` 和括号内的 `versionCode`，从已绑定内核描述读取版本与上游提交前 12 位。两处版本文本支持长按本机复制。上游提交不包含本地补丁，完整构建身份以清单为准。

`debug` 和 `candidate` 各自输出 HAP、SPDX 清单和 `manifest.json`。清单中可核对以下信息。

- 内核身份与版本包括 `coreId`、`familyId`、`coreVersion`、`revision` 和 `abi`。
- `librarySha256` 标识输入库。`files` 记录产物信息。
- `baseCommit` 与 `source` 区分工作区构建和提交构建。只有隔离候选包额外记录 `installedDependenciesSha256`。
- `mode` 记录实际构建模式，须与 HAP 内 `module.json` 的 `app.debug` 一致；构建入口、默认模式与验收要求见[构建复用与清理](workflow.md#构建复用与清理)。

**双核发布目标。** 接入新实现时，固定上游 tag 和 commit、源码校验和、依赖锁及补丁。同时固定语言、SDK、Native 工具链和编译选项。发布构建拒绝 null 或浮动分支。发布记录还应覆盖应用、配置格式、兼容矩阵和 SDK 的版本。

同一 HAP 的清单和 SBOM 须覆盖所有随包内核。跨内核升级必须按目标内核与版本重新校验原配置，规则见 [ADR 0003](decisions/0003-clash-family-compatibility.md)。
