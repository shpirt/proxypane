# 架构

本文定义目标架构；实验探针不代表该架构已实现，实施进度见 [当前状态](status.md)。当前基线为 HarmonyOS 7.0 / API 26（[ADR 0006](decisions/0006-baseline-and-m1-scope.md)），进程与控制协议见 [ADR 0004](decisions/0004-ipc-and-platform-baseline.md)。已证实的平台事实见[平台事实索引](research/platform-feasibility.md#已证实事实索引m1)，内核事实见[内核事实索引](research/core-feasibility.md#已证实事实索引m1)。双内核目标与尚待验证的边界见 [ADR 0015](decisions/0015-dual-core-process-isolation.md)。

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

UI 只消费统一数据和能力，不引用各内核配置结构、控制器端点、Go/Rust 符号或原生 fd。应用层负责导入、选择和持久化；VPN Extension 内的服务协调器拥有连接状态、运行实例与会话资源。UI 与 Extension 通过独立控制协议传递命令、响应、快照和事件，协议与传输约定见 [ADR 0007](decisions/0007-control-channel-v2.md)。传输为 Extension 内的 Native `AF_UNIX` 服务端加 UI 的客户端，对端身份取自 `SO_PEERCRED`；Native 层只处理字节、身份、分帧与背压，协议在 Extension 的 ArkTS 线程处理。VPN Extension 没有 onConnect 入口，不使用 ArkTS `LocalSocketServer`（其结束连接后忙循环）。fd 不跨 UI IPC 以整数传递。

一次性控制 `call` 与持续观察 `subscribe` 共享协议、鉴权和实例身份，拥有各自请求/订阅关联与取消语义。单连接多路复用已验证：慢消费者在待发上限处被关闭，不影响其他订阅者的控制响应（[事件证据](evidence/2026-09-30-control-events.md)）。停止/取消及其响应必须始终可达，TUN 报文不进入 UI IPC。服务端对每个连接至多交出 8 帧待处理请求，满则暂停读取，请求不会因队列满被静默丢弃；已投递 `Accepted` 的连接保证 `Closed` 必达（投递被拒绝时入队并暂停 `accept` 新连接直至排空）。`ExtensionHost` 对单连接异步请求设在途上限（`stop` 与同步短操作豁免），超限立即返回 `busy` 以保障 `stop` 始终可达。事件分三类：状态合并且必达，流量按约 1 Hz 采样，日志由客户端按游标拉取而不推送。客户端位于 `ControlTransport` 接口之后，复用单个连接，重连至少间隔约 500 ms 并退避；ArkTS `LocalSocket` 实例关闭后仍占用线程至 GC，且在约百次重连后可能失去接收，请求超时后以新实例重连（[控制命令语义证据](evidence/2026-10-09-control-semantics.md)、[控制通道 v2 证据](evidence/2026-10-11-control-v2.md)）。Extension 的 ArkTS 线程同时承担每个出站 socket 的保护，控制处理须保持短小。

启动经控制通道完成，不依赖 Want：首次授权后系统以重建的 Want 启动 Extension，不含调用方参数（[授权证据](evidence/2026-10-09-authorization.md)）。Extension 启动后只开放控制端点、不创建 VPN；UI 连接并在 `hello` 后发送 `start{op, profileRef}`，Extension 才创建 VPN。空闲上限内未收到 `start`，Extension 自行调用 `stopVpnExtensionAbility` 结束（[控制通道 v2 证据](evidence/2026-10-11-control-v2.md)）。待启用配置以不可变引用存于应用私有存储；启动参数不通过 Want、日志或跨进程事件传递 fd 和凭据。授权观察器由单一 owner 注册并配对取消；拒绝原因只能从授权回调得知，已授权无弹窗的启动不能一直等待授权回调。

**VPN 服务生命周期。** 华为[《连接 VPN》服务生命周期](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/net-vpnextension)规定，调用 `startVpnExtensionAbility` 的应用进程退出，或 VPN 服务进程销毁时，系统会主动停止 VPN 连接。ProxyPane 的[调用方](../apps/harmony/entry/src/main/ets/control/EntryRuntime.ets)位于入口主进程。该规定没有把单个 UIAbility 的 `onDestroy` 列为触发条件，也没有保证两个进程同步退出。

[单独终止入口主进程](evidence/2026-09-30-control-ipc.md)后，真机先断开 VPN，随后 VPN Extension 进程退出。单独终止 Extension 时，VPN 停止，入口主进程仍可存活。[手机和平板移除最近任务](evidence/2026-12-17-dual-core-exit.md#补测--正式单核会话的任务移除)时均先收到 UIAbility 的销毁回调，再收到 VPN Extension 的销毁回调，随后检查确认原进程和隧道均已消失。仅退后台时连接保持。进程分离用于职责和故障隔离，不提供保活。

使用 ArkTS/ArkUI + Stage 模型、平台官方 VPN Extension，以及 C++/Node-API 桥接。统一 ABI 与内核语言无关：Go 内核经 cgo c-shared 接入已在 M1 验证；其他实现的 FFI、线程与运行时接入时单独验证。TUN 包流直接留在原生层，不逐包穿过 ArkTS。

## 模块布局

M2 起建立以下模块，按职责划分，不要求每个目录成为独立发布包：

| 目录 | 所有权与允许依赖 |
| --- | --- |
| `apps/harmony/entry/` | UIAbility、页面、应用用例与配置写入；声明 VpnExtensionAbility 并注入 `libproxypane.so`（HAR 不能声明 Ability）。页面只依赖 `modules/contract`、`modules/profile-store` 与 vpn 的 `CoreSelection`（内核标识与离线校验）；会话只经控制通道 |
| `apps/harmony/vpn/` | VpnExtensionAbility、会话协调器、平台 VPN 封装与组装入口；唯一选择具体内核的位置 |
| `modules/profile-store/` | 配置仓库（[ADR 0011](decisions/0011-profile-storage-transition.md)）；UI 写入，Extension 只读一个修订 |
| `modules/contract/` | 领域类型、CoreAdapter 与平台回调定义、控制协议（请求/事件/快照、版本、传输抽象）；不依赖平台 SDK 或具体内核 |
| `native/bridge/` | Node-API/C ABI、控制服务端、线程转接、内存与回调生命周期 |
| `native/cores/sing-box/` | sing-box 构建、配置校验与 libbox 集成 |
| `tests/` | 主机单元与契约测试、真机测试脚本与夹具；fake 仅用于故障注入 |

只允许组装入口与内核适配器出现具体实现分支。内核按 coreId 注册，编译与输出目录隔离。当前应用仅绑定包内固定的 sing-box，普通包没有切换入口。[ADR 0015](decisions/0015-dual-core-process-isolation.md) 定义了未来双核包的应用级选择方式。UI 与 Extension 在装载前核对包内清单和进程绑定，配置修订不能改变应用的内核选择。

## CoreAdapter 行为约定 v1（提案）

语言无关的接口草案，按 sing-box 的实际需要定义；M2-002 落实为 ArkTS 声明与 C 头文件，并以版本化 ABI 与契约测试控制后续内核接入时的变化。

| 操作 | 输入 / 输出 | 约束 |
| --- | --- | --- |
| `describe()` | → CoreDescriptor | familyId、coreId、固定版本/revision、ABI 版本、配置方言/控制 API 能力及不支持原因 |
| `validate(profile, policy)` | 原生配置 + 应用策略 → ValidationReport | 不联网、不启动 VPN；返回字段级诊断、兼容性和受控选项冲突 |
| `start(profile, policy, platform, events, operation)` | → SessionHandle | 异步、可取消；先由配置派生 TunnelPlan（此阶段不得联网），再按下文顺序启动；成功须达到可服务状态，不用“已加载动态库”冒充 connected |
| `cancel(operationId)` | → 清理完成 | 操作身份在 start 前创建，不依赖成功后的 SessionHandle；取消覆盖启动各阶段、晚到完成与未返回的资源 |
| `stop(handle, reason)` | → 完成 | 幂等；等待回调、线程和 fd 清理完毕，或返回明确清理失败并禁止新会话 |
| `snapshot(handle)` | → SessionSnapshot | 会话 ID、状态、流量、有限错误；为重连 UI 提供全量快照 |
| `listGroups(handle)` | → Group[] | 稳定的内核不透明标识，不解析展示名为身份 |
| `selectNode(handle, groupId, nodeId)` | → 结果 | 必须声明能力；成功后事件/快照一致 |
| `probe(handle, nodeIds, deadline)` | → ProbeResult[] | 有界并发、可取消、无凭据日志；探测 socket 同样经过平台保护 |

`CoreDescriptor` 的能力应区分 `supported / unsupported / unverified`；仅第一种允许启用产品控件。至少覆盖 `tunFd`、`egressBypass`（逐 socket 保护）、`tcp`、`udp`、`ipv6`、`dnsPolicy`、`routingModes`、`groups`、`nodeSelection`、`probe`、`traffic`、`networkChange`。具体配置的验证报告可进一步收窄能力。共同接口不等于所有能力有相同语义，差异由适配器映射并给出理由。

规则模式沿用原配置。全局模式为接管的业务流量选择代理兜底，直连模式使用受保护的直接出站。已有显式模式的配置保留作者定义的例外，应用不重排其优先级。模式与出口先校验再切换，无法确定映射时禁用相应能力。具体条件见 [ADR 0014](decisions/0014-routing-mode-derivation.md)。

[配置分析](../apps/harmony/vpn/SingBoxProfile.ts)将内核的选择组映射为三种全局出口绑定。共享组与节点页共用选择，离线展示默认值时仍允许内核恢复缓存。专用组仅供全局模式使用。无可写组时，能否开启全局模式仍由配置能力决定。[出口决策](../modules/contract/OutboundPolicy.ts)负责预览、选择沿用与策略解析。[会话协调器](../modules/contract/UiSessionController.ts)负责区分选中与运行修订、校验异步操作归属并发布确认值。[策略执行](../modules/contract/PolicyExecution.ts)核对重载回复，按顺序选择节点和切换模式。若共享组选择成功但模式失败，协调器刷新节点读回实际选择，保留原模式。[会话生命周期](../modules/contract/SessionLifecycle.ts)管理控制通道的附着、启动授权、订阅和停止请求复用。[前台探测](../modules/contract/ForegroundProbe.ts)根据协调器提供的实时状态管理静默计时器，退到后台或销毁时取消计时。

[策略决策](../modules/contract/PolicyDecision.ts)只根据当前状态选择下一步。模式或出口可热切时，先校验运行修订。DNS 变更优先重载选中修订，应用范围变化需要重建隧道。热切失败和重载失败各有独立的回退条件。配置页手动重载与策略重载共用回复校验。成功允许本次新操作的快照先到，失败回退要求原会话与目标修订仍有效。选择节点和改变模式是两个独立调用，后者失败时重新读取已切换的共享组。

[节点选择](../modules/contract/NodeSelection.ts)用分组的 `selectable` 和成员列表判断能否写入。只读组仍可显示当前成员。[节点控制器](../modules/contract/UiNodesController.ts)持有用户点选队列和本次重放进度。首页或节点页指定同组成员后，尚未下发的偏好让位于用户。已经下发的写入先等待结果，再核对会话身份。每次重放写入成功即使此前发起的列表读取失效，整轮结束后刷新分组。仅当前快照明确给出匹配的运行修订时才发起重放。其他组继续独立恢复。附着已有连接时保留共享组的运行值。

`operation` 包含预先分配的 ID、取消信号和 deadline。取消完成必须意味着未交付资源已释放；如取消与启动成功竞争，由协调器负责立即 stop 晚到 handle。超时触发同一清理流程，清理未确认前禁止下一次启动。

`platform ready` 指授权、平台VPN对象、底层网络与选定策略的执行入口已就绪，不代表TUN或内核已启动。start内部先创建TUN，再装好逐 socket 的拨号前保护回调，然后才允许内核联网（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）；任一步失败都纳入同一操作的逆序清理。

配置更新采用原子会话内热重载（`reload`）或受控停止/重启。在 `TunnelPlan`（TUN 地址/路由/应用分流规则）不变时，`ExtensionHost` 经 `reload` 控制方法调用 `SessionOwner::Reload`，非破坏性通过 `PpCoreCheckConfig` 预校验后，先挂起保护队列（`ProtectionQueue::Suspend`）并关闭旧内核（`PpCoreClose` + `debug.FreeOSMemory()`），再恢复队列并在同一 `tunFd` 上启动新内核（`PpCoreStart`）；预校验失败或 `tunnel_plan_changed` 时原会话保持连通；若关闭或重启内核失败则立即触发停机并退出 Extension，不保留半死状态。若 `TunnelPlan` 变化则回退为受控停止/重建 `:vpn`。新旧配置的就绪判定、错误、profileRef、有效策略与选中状态原子更新。

## 平台回调与资源所有权

| 接口/资源 | 约定 |
| --- | --- |
| `TunnelPlan` | VPN 地址、路由、DNS、MTU、IPv4/IPv6 策略的中立描述；平台无法兑现即拒绝启动。须设置 VPN DNS；平台在 VPN DNS 否定、错误或无应答时回退到其他 DNS，拦截须用肯定答复（[VPN DNS 证据](evidence/2026-10-09-vpn-dns.md)）。始终声明 IPv6（地址与 `::/0`），IPv6 路由的网关用链路本地 `fe80::`：以 `::` 为网关的路由会被操作系统内核拒绝而平台不报告失败；未声明 IPv6 时底层 IPv6 连接会绕过 VPN（[手机平台证据](evidence/2026-10-11-phone-platform.md)、[ADR 0008](decisions/0008-ipv6-bypass.md)） |
| Extension 启动输入 | 不依赖启动 Want 的参数：首次授权后系统以重建的 Want 启动 Extension（[授权证据](evidence/2026-10-09-authorization.md)）。启动输入只有控制通道的 `start{op, profileRef}`（[ADR 0007](decisions/0007-control-channel-v2.md)）；Extension 按引用读取并校验一个不可变修订，不可读或校验失败即拒绝联网 |
| `openTun(plan)` | 在 Extension 内通过已授权平台 API 获取 fd；只允许当前 session 调用，禁止内核自行打开 `/dev/net/tun` |
| TUN fd | 平台持有原 fd；适配器借用并为实际读写者取得独立副本；逐项记录 dup/close 的所有者，上游已 dup 的实现不得再无意重复 |
| 出口保护策略 | 逐 socket `protect`（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）；内核 TCP/UDP、DNS、资源获取、探测和节点连接都必须在发送前经保护回调，失败不联网 |
| `protectSocket(fd)` | 在 connect/send 前等待平台成功；失败关闭 socket。平台只接收桥接以 `F_DUPFD_CLOEXEC` 复制并持有的副本，副本在平台调用结算（含迟到）后关闭，拨号放弃后尚未交出的请求不调用平台（[控制通道 v2 证据](evidence/2026-10-11-control-v2.md)）。不使用 `protectProcessNet`，其不覆盖同进程 Native socket。平台对非 socket 描述符与已销毁的 connection 仍 resolve，停止开始后须由会话门禁拒绝保护请求，不能依赖平台报错（[重复启停证据](evidence/2026-10-09-repeat-cycles.md)） |
| 出站 socket | 拨号自身的 fd 由内核管理，超时或取消后可立即关闭；迟到的保护只能落在桥接持有的副本上，不会作用于复用该号码的其他连接 |
| `watchNetwork()` | 只返回底层网络变化；不把 VPN 自身当默认出口，按 generation 丢弃旧事件。切网后新建的受保护连接自动经当前网络外发，内核无需重新绑定接口（[手机平台证据](evidence/2026-10-11-phone-platform.md)）；网络变化只用于处理既有连接与 `Recovering` 状态 |
| `paths` / 密钥 | 由宿主传入当前配置会话目录与必要资源；拒绝绝对/越界路径。这是受控配置策略，同进程原生内核不具备独立 OS 沙箱隔离 |

同步原生回调与 ArkTS 异步 protect 的桥接是首阶段重点：Native 工作线程可等待有界完成，ArkTS/事件线程不得同步阻塞等待同一个回调；禁止跨线程直接调用持有的 ArkTS 对象。不同内核的 runtime/异步调度器单独适配。等待失败必须终止该连接。回调取消、超时和晚到的结果必须和 fd 生命周期一起验收。

API 22 起的 `protectProcessNet` 经实测不保护同进程 Native socket，不用于这条桥接（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）。保护失败与内核连接回流 TUN 须写入诊断日志，便于定位用户反馈。

应用控制面的订阅下载由独立 HTTPS 下载器负责：未连接时使用系统网络；已连接时按当前 VPN 路由获取，该路径不调用内核出口保护接口（接受平台 HTTP 客户端在下载瞬间 VPN 意外崩溃时可能回落直连的边界）。内核运行时的 provider/规则获取走受控资源接口并由逐 socket 保护覆盖；资源必须预先校验引用，不能由 validate 或 start 的配置派生阶段偷偷联网。需预取的启动资源在独立、显式、可取消的下载阶段准备完成后再 start。

配置列表不单独展示订阅域名或链接，详情和编辑表单显示完整订阅链接。控制器按目录刷新序号单独持有链接，不写入列表元数据或通用状态快照。添加和编辑时，输入校验、粘贴与提交失败用 Toast 提示，保留输入且不改变弹层高度。编辑时未修改链接只提交名称，关闭表单后清除草稿。首次添加时采用手填名称。留空时仅从最终 HTTPS 响应的 `Content-Disposition` 读取文件名建议，优先解析 UTF-8 的 `filename*`，其次解析 `filename`，去掉末尾的 `.json`。忽略缺失、格式异常、超长、含路径、疑似令牌或回显请求秘密的建议，回退到原订阅主机名。不会根据 URL 路径或查询串生成名称，不额外请求文件，不保存原始响应头。刷新时保留原名。参数规则见 [RFC 6266 §4.3](https://www.rfc-editor.org/rfc/rfc6266.html#section-4.3) 和 [RFC 8187 §3.2](https://www.rfc-editor.org/rfc/rfc8187.html#section-3.2)。

[配置弹层](../apps/harmony/entry/src/main/ets/components/ProfileSheets.ets)持有输入草稿，入口只指定要打开的弹层和配置标识。[弹层状态](../apps/harmony/entry/src/main/ets/control/ProfileSheet.ts)在同一个弹层中从更多操作切换到编辑或详情，沿用原配置标识。目标已删除时取消切换。点击遮罩或主动关闭时立即撤销可见状态，退场期间保留内容和目标，消失后再清理草稿并允许打开下一项。已提交的操作仍可完成存储和配置列表刷新。表单关闭或输入改变后，旧操作不得关闭新草稿或改写它的错误提示。粘贴只作用于发起读取时的表单和编辑目标，期间手动修改链接、关闭弹层或再次点击粘贴（含授权失败）会使未完成的粘贴失效。

[会话偏好](../modules/contract/SessionPreferences.ts)由应用入口持有。初次读取期间按顺序保存编辑请求，读取结束后合并并串行写入。仅文件缺失按首次使用处理。读取失败、文件大小非法或版本不兼容时，保留内存状态并提示用户，成功重读前禁止覆盖原文件。

因配置修订不可变（ADR 0009），VPN 连接期间允许新增、刷新订阅、重导本地配置：若刷新或重导后的正文与当前修订字节级一致，仅刷新元数据与配额（`changed: false`），不中断或重载 VPN；更新非运行中配置同样不中断 VPN；仅当**当前正在运行**的配置正文实际发生变更时，由 UI 协调器优先触发无断连热重载（`reload`），仅在 `tunnel_plan_changed` 时受控断开并自动重连。删除**当前正在运行**的配置与 `sweep` 仍要求先断开 VPN。

停止顺序：拒绝新命令/新拨号 → 取消任务 → 停止内核并回收其 TUN 副本 → 排空回调/解除监听 → 释放平台 VPN 与原 fd → 发布终态。启动任一步失败按逆序回收。平台 `destroy` 关闭原 fd，内核只关闭自有副本（[direct 证据](evidence/2026-09-29-singbox-direct.md)）。

上述是进程仍存活时的协作式清理。被系统杀死时不能依赖 onDestroy、finally 或终态事件执行；对端只使本地句柄/订阅失效，不能伪造清理成功。OS回收的 fd/进程资源与应用留下的入口文件分开验证，下次显式启动校验旧 serviceEpoch 后清理残留。

**每个 Extension 进程最多承载一次会话。** UI 发起的停止以进程终止为边界：Extension 进程在 `onDestroy` 后退出，再启动得到新进程，环境清理钩子未运行（[进程边界实验](evidence/2026-10-11-process-boundary.md)）。据此 Native 会话所有者（`native/bridge/session`）在首次启动时锁定所在进程，任一 ArkTS 环境退出也会锁定；锁定不随干净停止解除，此后的启动以 `process_session_used` 或 `process_environment_exited` 明确失败，无效输入不占用进程。所有者及其保护队列和派发器存活到进程结束，迟到的回调与内核线程不会触及已释放的状态。

| 环节 | 所有者与约定 |
| --- | --- |
| 内核启停 | `PpCoreStart/PpCoreClose` 在工作线程执行；停止先关闭保护入口以唤醒等待中的内核线程，再关闭内核。内核清理不确定时每次停止都失败，进程结束前不释放派发器 |
| 逐 socket 保护 | 每个会话一个线程安全函数把请求交给 ArkTS 线程；交付时才取出副本，平台调用结算后由 `sessionSettle` 关闭。派发器在其 finalize 回调持锁后才可能被运行时释放，所属环境退出后拒绝再派发 |
| 回调排空 | 停止成功后等待全部保护工作线程返回、已交出的副本全部结算，再释放派发器并等待其 finalize；每步有界，超时保留全部所有权、可重试，不以超时作为可关闭副本的依据 |
| 环境清理钩子 | 只锁定进程、记录诊断并关闭该环境派发器的入口；不关闭队列或已交出的副本，不释放状态。它可能不运行，任何清理都不依赖它 |
| Extension 结束 | 会话释放结算后，无论成功（Idle）还是失败（Failed），`ExtensionSession` 都通过 `stopVpnExtensionAbility` 结束 Extension，不在同一进程等待下一次启动；失败时由进程退出回收内核不确定的状态与平台 VPN。停止等待超时而释放未结算时 Extension 继续运行，直到释放结算或由 UI/系统结束 |

[鸿蒙适配层](../apps/harmony/vpn/HarmonyExtensionExit.ets)只在停止扩展抛出或异步返回数值错误码 `16000050` 时等待 500 ms，再尝试一次。每次请求前检查原扩展的 epoch 是否仍有效，销毁回调使其失效。重试不重复清理资源，也不主动重连。最后一次失败仍向上抛出，不能据此确认进程已退出。进程日志仅保留停止接口已知错误码和重试事件，其他异常统一记为停止失败。见[手机对照](evidence/2026-12-19-vpn-tunnel-liveness.md#异常清理后的手机重连)。

**隧道状态。** [手机对照](evidence/2026-12-19-vpn-tunnel-liveness.md)表明扩展仍能执行时接口可能已关闭。会话进入 Connected、处理有效的 hello 或 snapshot、执行已有流量采样时，ExtensionHost 通过临时套接字读取 `vpn-tun` 的 IFF_UP。探测只关闭自己的套接字。DOWN 或明确缺失（ENODEV、ENXIO）触发一次 1 秒后复查。重复请求不改变期限。恢复 UP、无法判断或退出连接态均取消复查。同一会话复查仍关闭或缺失时走原停止流程，不自动重连。没有常驻新定时器，无订阅且无控制请求时不保证即时发现。零流量不触发停止。

系统界面关闭 VPN、另一 VPN 抢占、低内存回收与崩溃等其它结束途径是否同样结束进程，仍待 M2-002 设备回归确认；出现进程存活而环境退出时，进程已锁定，按[契约缺口](research/platform-feasibility.md#m2-环境退出与在途保护的契约缺口)处理。

## 配置派生与 Extension 组装

**派生（不联网）。** sing-box 配置（方言 `sing-box-json`）经 `SingBoxProfile` 以白名单拾取（Pick-Up）与平台强制覆盖策略派生为 TunnelPlan 与内核配置。顶层仅拾取 `log`、`dns`、`inbounds`、`outbounds`、`endpoints`、`http_clients`、`route`、`experimental`（如 `services`、`ntp` 等桌面/服务端顶层块以 `ignored:*` 说明忽略，不静默丢弃）；`log` 仅拾取 `disabled`/`level`/`timestamp`（`log.output` 等忽略）；`experimental` 仅拾取 `cache_file`（不含 `path`）与 `clash_api.default_mode`（`external_controller`/`external_ui`/`secret` 等控制面字段全部忽略）。计划固定为：TUN `172.19.0.1/30` 与 `fdfe:dcba:9876::1/126`，路由 `0.0.0.0/0`、`::/0` 及两个 TUN 前缀，VPN DNS `172.19.0.2`，MTU 1400；应用范围默认为所有应用，首个 `tun` 入站的 `include_package`/`exclude_package`（按 HarmonyOS 包名解释，最多 256 项，并作为说明返回）映射为 `VpnConfig.trustedApplications`/`blockedApplications`，二者同时出现则拒绝（平台不允许同时配置）；非 `tun` 入站、多余 `tun` 入站及平台无法兑现的 `tun` 字段（如 `include_uid`、`route_exclude_address`、`platform` 等）以 `ignored:*` 说明忽略；平台映射一一对应，IPv6 路由网关为 `fe80::`，`/0` 标为默认路由，`checkTunnelPlan` 拒绝缺任一族默认路由的计划。内核配置只有一个平台拥有的 tun 入站（保留配置中的 tag，地址/MTU/栈等字段被替换并作为说明返回），路由首条为 VPN DNS 劫持规则，`auto_detect_interface` 恒为 true（逐 socket 保护经接口控制进入）。以下安全红线仍以字段级诊断码拒绝，不静默丢弃：缺少 DNS 服务器、没有 `type` 的旧格式服务器，或使用 `dhcp`/`mdns`（经指定接口查询且无逐 socket 保护；`type: "local"` 自 `pp-box-4` 起由 `harmonyLocalTransport` 接管，经受保护拨号器向 `HarmonyNetworkMonitor` 采集的物理网络 DNS 服务器发包，不再读取 `/etc/resolv.conf` 或走未保护 mDNS）；拾取后配置中任意位置的拨号选项 `bind_interface`、`inet4_bind_address`、`inet6_bind_address`（固定 sing-box 设置这些选项时跳过承载逐 socket 保护的接口控制）与 `routing_mark`、`netns`、`protect_path`（需应用不具备的权限或 Android 专用助手），路由的 `default_interface`/`default_mark`/`override_android_vpn`/`dhcp_lease_files` 与 `auto_detect_interface: false`、绝对或越出工作目录及含 `$` 的文件路径（`*_path`/`*_directory`/`*_file`/`*_files`、`output`，以及 rule-set 的 `path`/`initial_path`〔含 `{tag}` 展开〕、geoip/geosite 与 hosts DNS 服务器的 `path`；传输与 DoH 的 `path` 是 URL 路径，不受此限）、超过 1 MiB（UTF-8）。UI 导入/订阅刷新在通过上述派生后，还会调用离线的 `bridge.checkConfig`（`PpBoxCheckConfig`）在入库前完成内核级校验，Extension 启动运行同一派生。

**Extension 组装。** `VpnAbility.onCreate` 先核对启动标识和扩展进程锁，再独立核对内核绑定，成功后打开控制端点（`files/vpn-control.sock`）。每条连接先通过 `hello`，修订号包含应用版本码、安装更新时间、内核 ID 和桥 ABI。握手失败后丢弃该连接的排队帧。其余请求还须带本进程 epoch；首个 `start{op, profileRef}` 创建进程内唯一的 `ExtensionSession`（`ResourceSessionDriver` → `ProfilePreparation` → `HarmonyTunnel` + `NativeCoreResource`），同 op 重复返回快照，其它 op 回复 `busy`，干净停止后也一样；10 秒内无 `start`、或启动前收到 `stop`、或会话释放结算后，Extension 结束自身：先发出在途回复并冲刷终态事件，关闭所有客户端（引擎冲刷待发数据，等待上限 1.5 秒），停止端点，再调用 `stopVpnExtensionAbility`。状态变更以微任务合并为 `state` 事件推送给订阅者；`Connected` 且有 `traffic` 订阅者时以链式 1 秒定时器采样 `vpn-tun` 字节计数并以无损十进制字符串推送 `traffic` 事件；`logs` 请求按单调游标从 [服务内存环](#诊断包)（`sessionLogs`）拉取日志。[路由计划](../apps/harmony/vpn/singbox/RoutingPlan.ts)统一计算界面能力与可选出口，[规则派生](../apps/harmony/vpn/singbox/RouteDerivation.ts)按计划写入运行时副本，不开放控制端口。启动和重载时，`ResourceSessionDriver` 在发布成功前经 `CoreResource.applyPolicy` 先应用已选出口，再设置模式。在线进入全局时，应用生成的内部选择器重申目标。原生选择器沿用内核选中项，首页与节点页共用分组读取结果，用户主动选择出口时才切换成员。`ExtensionHost` 通过 `get_mode`/`set_mode` 与 `select` 控制方法实现不重启 `:vpn` 的路由模式与全局出口热切换（重载期间拒绝并发 `set_mode`/`select`，并对单连接异步请求施加上限、豁免 `stop` 以防长操作阻塞停机），并在 `ServiceSnapshot` 中携带权威 `profileRef` 与有效 `policy`（`waiting` 阶段省略）；同时通过 `HarmonyNetworkMonitor`（需 `ohos.permission.GET_NETWORK_INFO`，显式排除 `BEARER_VPN`）监听物理网络变化并防抖调用 `sessionResetNetwork()`（`PpBoxResetNetwork`），由 `ExtensionHost` 串行应用最新的 `sessionSetLocalDns`，失败时在下次通知重试。UI 经 `ControlSessionClient` 与 `ControlTransport`（`LocalSocketTransport`）连接：启动与连接前先 `attach` 既有端点，不直接猜测或重复 `startVpnExtensionAbility`；请求超时或意外 EOF 进入 `syncing` 并丢弃旧传输实例按退避重连与自动重订阅，仅在重连遇到端点不存在/拒绝连接（`ECONNREFUSED`/`ENOENT`）时判定 `service_ended`；快照不含内核或平台原始错误。会话释放后回复中的 `phase` 已为 `ending`，客户端据此确认服务结束。

### 熄屏清理

熄屏时，音乐播放、消息收发等后台业务仍可能需要 VPN。原先熄屏调用 `DevicePause()`，依赖亮屏时的 `DeviceWake()` 恢复。如果亮屏事件漏送或唤醒调用失败，URLTest 等周期任务可能持续停摆。清理空闲连接本身无需配对恢复，因此移除由屏幕事件驱动的暂停和唤醒，接受周期任务继续运行可能带来的额外耗电。这一风险尚未证实是后台断网的原因。

`HarmonyScreenMonitor` 仅订阅 `usual.event.SCREEN_OFF`。已连接时由宿主调用 `sessionCloseIdleConnections()`（`PpBoxCloseIdleConnections`），交给内核各出站与 DNS 传输回收空闲连接。清理期间的重复事件合并，重载或停止期间跳过，失败仅记录，后续熄屏仍可触发。屏幕状态不控制内核暂停，亮屏无需配对恢复，重载后不重放。

## 会话与事件

[UI 会话状态机审计与 UML](reviews/2026-12-20-ui-session-state-audit.md) 记录了 `0a979a1` 的状态转移、并发边界和重构评估。

`modules/contract`、`modules/profile-store` 与 `apps/harmony/vpn` 已注册为本地源码 HAR，通过包名入口（`.ets` 文件经子路径，如 `@proxypane/vpn/HarmonyTunnel`）引用，保留 `useNormalizedOHMUrl`。

**应用分流。** [UiAppProxyEditor](../modules/contract/UiAppProxyEditor.ts) 维护两份独立名单和本次编辑的模式。跟随配置的只读名单来自当前路由能力中的 `profileApps`，使用平台覆盖前的已校验应用范围。会话运行时按运行中的配置版本读取，离线时按选中配置读取。缺少分析结果时显示不可用。内置应用目录提供名称和选择入口，更新目录不改写已保存的包名。名单变更通过偏好存储串行保存，保留上次确认的策略。首页和设置共用分流编辑器，打开及退出提交前都检查配置写入与会话状态。在线写入配置时提示配置更新中，自动重载和回退重连期间沿用配置页的会话忙态，收到启动应答后仍须等服务确认。遇到冲突只提示一次，退出时恢复已确认的策略。离线写入配置期间仍可编辑分流。进入应用选择器时保留草稿。退出分流页时只提交一次变更，由会话协调器负责校验、按需重连和确认策略。失败时界面回到会话当前策略，写入失败另行提示。

**入口与状态。** [Index](../apps/harmony/entry/src/main/ets/pages/Index.ets) 保留导航、窗口环境、跨页交互与页面生命周期。每个入口创建一个 [EntryRuntime](../apps/harmony/entry/src/main/ets/control/EntryRuntime.ets)，负责装配客户端、控制器、通知和授权监听，并向页面发布状态。入口退出时先标记已销毁，停止日志和连接读取，释放分流编辑器，解绑前后台事件，停止会话同步与测速，释放观察者并关闭控制通道。初始化中途失败沿用同一释放路径。隧道依然由扩展进程持有，页面销毁不会主动断开 VPN。

**命令与展示。** [会话操作](../modules/contract/SessionOperations.ts)从相同的状态派生展示忙碌、命令互斥和停止抢占权限。短策略写入保持开关外观，阻止再次启动，允许停止抢占。进入受控重启后由切换流程独占停启。首页电源键启用和点击共用 [powerAction](../apps/harmony/entry/src/main/ets/control/SessionPresentation.ets)，普通启动在 runConnect 再核对会话状态。重连与策略重启在各自的操作范围内执行内部启动。

**配置与会话。** [UiProfileController](../modules/profile-store/UiProfileController.ts) 发布选中配置和逐项更新错误。[ProfileBinding](../apps/harmony/entry/src/main/ets/control/ProfileBinding.ets) 负责存储、校验和离线节点投影。列表和正文读取共享同一刷新序号，更新的读取开始后，旧结果与旧错误都失效。选择或更新配置后，只有最新一次读取及节点投影成功，且选中项的标识、正文和链接修订与操作结果一致，才会请求在线重载。运行配置由会话协调器发布，允许与选中配置不同。会话协调器将切换进度关联到发起时的配置修订，重连只由本次操作的结果结算。配置控制器根据会话忙态、启动阶段和正在执行的配置操作统一判断能否写入。切换期间不接受或排队新的选择、刷新、导入、编辑保存或删除，删除确认返回时也要重新检查。用户仍可查看详情或主动断开。已有配置写入时，手动重连与在线策略修改在停机前返回。启动 VPN 的配置忙态检查只看实际写入，避免受控重连被自身阻止。重连时允许旧服务受控停止。新服务在启动应答前后结束都要解除切换限制，迟到的应答不能恢复已结束的运行配置。[首页流量与会话展示](../apps/harmony/entry/src/main/ets/control/SessionPresentation.ets) 分开更新，计时和上下行读数仅供首页使用。配置表单共用一套弹层状态，草稿留在表单组件。节点页与设置页分别管理自己的弹层，分流页管理手动输入包名的弹层。

**订阅更新。** 同一进程下的入口按 EL2 存储目录共用一个 [ProfileStore](../modules/profile-store/ProfileStore.ts) 写入队列。下载在队列外执行。读取链接和提交正文、额度或错误时，队列内核对发起更新时的配置标识、链接与正文修订。删除、换链接、更新正文后，过期响应不写入存储，也不计入列表的更新结果。仅改名不影响下载。

**入口可见性。** [EntryLifecycle](../apps/harmony/entry/src/main/ets/control/EntryLifecycle.ts) 合并页面与 Ability 的前后台信号，按实际可见的导航目的地决定读取范围。Ability 先写进程事件再发信号，页面已显示时也要重读可见的进程记录。入口销毁时先停止接收可见性变化，再解绑相同回调并释放各控制器。销毁后返回的初始偏好和配置正文不再投影到界面。

**连接通知。** [VpnNotificationController](../modules/contract/VpnNotification.ts) 维护通知目标、权限查询和用户授权操作的忙状态。启动时先记录目标，再查权限。并发被动查询共享一次读取，用户发起的授权或设置使旧读取失效。发布和撤销串行，收尾前重新检查目标。页面销毁后不再启动授权或回写界面，已交给系统的调用由平台完成。

**连接读取。** 入口运行期间，连接页保留筛选和暂停选择，详情及菜单随页面关闭。由 `EntryRuntime` 把可见性、会话标识和暂停意图传给 [UiConnectionsController](../modules/contract/UiConnectionsController.ts)。控制器拥有单个定时器和一个在途读取。首页与设置页只取计数，连接管理读取分页列表，其他页面和后台停止轮询。暂停允许手动刷新，执行断开或清理后只补读一次。切换视图时旧请求由控制客户端收尾，控制器丢弃迟到结果并停止翻页。切换会话清空旧快照，销毁后不再发布状态。

**日志读取。** [LogSession](../apps/harmony/entry/src/main/ets/control/LogSession.ts) 持有 [UiLogReader](../modules/contract/UiLogReader.ts)，由其管理当前服务的游标、有限历史和一个定时器。日志页和进程面板各自订阅并在销毁时退订，搜索、筛选和分栏开合跟随日志页。日志页在前台可见且会话可用时才读取。按序补读满页，每轮限制页数，批次结束后统一更新视图并按负载安排下一次请求。暂停、离页、退到后台或控制通道中断时取消定时器并使未完成的读取失效。已发送的请求由控制客户端负责结算。新服务的首个快照会清除旧记录和游标，同一服务恢复时可继续读取。清空当前显示保留游标。在线时服务按本代次记住已确认的清空位置，之后从零请求也只能读取该位置之后的记录。离线时仅清当前阅读器缓存并记住位置。此操作不擦除内存字节或已保存文件。级别与关键词仅筛选已读取的历史，不改变游标或累计未读取量。

### 应用语言

[语言匹配](../modules/contract/Localization.ts)按系统偏好顺序选择支持的语言。中文优先使用明确的文字标记，未标记时港澳台使用繁体，其他地区使用简体。没有匹配项时使用英语。手动选择优先，[展示偏好](../apps/harmony/entry/src/main/ets/control/DisplayPreferences.ets)通过 PersistenceV2 保存语言和连接筛选，恢复跟随系统时重新读取偏好列表。

[入口页](../apps/harmony/entry/src/main/ets/pages/Index.ets)监听系统配置变化和前台事件，销毁时注销。系统语言偏好不可读时尝试系统语言，再回退到英语。无法创建指定语言的资源管理器时临时使用系统资源，保留用户选择供下次刷新重试。配置、测速地址或手动包名表单打开时，等表单关闭后再读取最新系统语言，避免重建控件丢失草稿。生效语言变化时替换[资源读取器](../apps/harmony/entry/src/main/ets/control/Language.ets)，按新语言重建控件，重新投影会话和配置错误，通过原通知队列更新同一条通知。运行时和 VPN 会话由原所有者持有。模板按语言缓存，参数只替换一次。节点名称、订阅名称和应用目录中的品牌名按原文显示。取舍见 [ADR 0013](decisions/0013-localization.md)。

### 进程日志

系统日志、进程历史和内核原文的分工见[日志开发指南](logging.md)。

[存储层](../apps/harmony/entry/src/main/ets/control/LifecycleLog.ets)按应用与 VPN 进程分别追加事件。每个进程在当前文件达到 16 KiB 后于下次写入前轮转，只保留一个上一段。旧版文件只读，手动清空时一并删除。

扩展记录隧道创建、接口初值与变化、异常复查确认、清理开始与结果、平台销毁调用完成和停止扩展请求。UI 记录组件生命周期及重新接入。组件回调不代表进程生死。详情显示毫秒，跨进程同毫秒的序号不能证明因果先后。

新文件可读 v1 与 v2 事件。v2 用随机服务 epoch 两半按位异或得到本机关联值，不落盘原始 epoch、操作 ID 或 PID。只有唯一的 UI 会话启动请求能关联对应的扩展及被动接入事件。缺失或歧义时保留在未归组记录中。关联值不参与控制，也不导出。损坏行或超限段会跳过并在本次读取中提示，文件系统读取错误仍上报。

界面与诊断包共用[分组规则](../modules/contract/ProcessHistory.ts)。从磁盘仍有的事件中按时间、序号排序，再按连接尝试分组。按各组首条记录从新到旧取最近最多 20 次，合计最多 170 条。下一组放不下就停止，只有最新一组单独超限时取其末尾 170 条。连接组缺少起始事件时，展开详情和导出文件均标明。应用与服务的未归组事件另取最近 30 条，排在末尾。

两类事件只在读取时分配独立额度。频繁切换前后台仍可能通过文件轮转覆盖旧连接，清空后继续运行的连接也可能缺少开头。

### 诊断包

[内核日志不自动脱敏](decisions/0012-kernel-logs.md)。Native 保留原文，移除 ANSI 颜色控制序列，清理控制字符，每条按 UTF-8 边界限制在 1024 字节以内。服务内存环按正文 1 MiB 和 4096 条双限淘汰，序号按服务代次递增。每页最多 64 条，同锁返回最新序号。界面一次最多展示本轮最新 256 条，累计保留 512 条，主动跳过的可读记录不计入服务覆盖数。缓存只保留最近 512 个覆盖区间的序号和数量，清空后扣除区间中已清空的部分，更早区间不计入缓存缺口。在线完整导出按服务响应单独统计。运行日志的更多菜单是唯一导出入口。复制可见日志和导出诊断包均先提示隐私风险，取消不写剪贴板或文件。复制取点击时的筛选结果。

确认导出时固定当时的显示缓存，内核日志采集结束后重新读取进程记录。在线从已知清空位置之后顺序读服务环，以首次响应的最新序号为上界。导出不受筛选或暂停影响，不推进已读位置。一次只发一个请求，最多 64 页。采集预算 5 秒，按系统启动时钟检查请求和响应，过期页不计入结果。已发出的请求由控制客户端结算。离页、服务换代、停止或采集中观察到清空位置前移时中止，不能把旧页拼回结果。若并发刷新先确认了比首个导出响应更新的清空位置，同样中止导出。反过来，显示刷新提交时剔除已清空的行，并按最新清空位置截去本批已清空的缺口。

读取失败且会话仍有效时，仅以确认时同代缓存补充已读游标后的记录，排除已知清空范围和首响应上界之外的记录。首个请求就失败时只使用已有缓存，标明读取失败。离线导出只包含显示缓存。这两种情况下无法获知其他客户端尚未同步的清空。清空约束按最近确认位置生效，不承诺跨客户端即时擦除。

摘要标明来源、UTC 时间范围、已知覆盖数和完整性。`complete` 仅表示从清空位置到固定上界没有已知缺口，无法证明上游生成过哪些日志。`logs` 响应的可选 `mode` 是成功启动或重载后提交的等级或 `disabled`。摘要只描述首个响应时的策略，不能代表重载前的记录。离线、重载中或无可信值时写 `unknown`。不从当前选中配置猜测，不传配置正文。

[报告模块](../modules/contract/DiagnosticReport.ts)生成摘要、未经脱敏的内核日志及按连接分组的进程日志。摘要、进程事件及空记录提示固定使用英语，内核日志不翻译。进程事件只写时间、角色与事件码对应的固定文案，连接用包内序号表示。归档中的时间使用 UTC。

入口页持有的[导出器](../apps/harmony/entry/src/main/ets/control/DiagnosticExport.ets)一次只处理一个请求。它在应用临时目录中仅压缩指定的三个文件，使用系统文件选择器返回的 URI 写入 ZIP。取消选择不写出文件。调起系统选择器进入后台时保留请求。入口页销毁后不再更新界面，不再打开选择器或接受迟到的目标。已开始打开的目标继续完成复制和关闭，保存适配器负责清理本次临时目录。

### 会话资源与状态迁移

资源驱动独占每次准备返回的平台与内核资源；平台封装不自行派生路由，Native 适配负责 TUN 副本、保护副本和回调的最终释放，进程内的会话上限与 Extension 结束见[平台回调与资源所有权](#平台回调与资源所有权)。驱动在销毁平台 VPN 前等待在途保护与 Native 回调排空，失败保留对应所有者供重试。sing-box 的一次性关闭若失败，或 New/Start 返回错误而无法确认内部清理结果，保留清理未确认状态并拒绝进程内重启；后续停止仍返回失败，不把第二次 Close 的已关闭错误解释为成功。仅进程结束后才能重新核验资源；不能据此跳过平台 VPN 与回调释放验证。当前实现边界及验证见下方任务。

下图描述跨层会话流程。[扩展协调器](../apps/harmony/vpn/SessionCoordinator.ts)只维护[五种会话状态](../modules/contract/Session.ts)。授权由[应用入口](../apps/harmony/entry/src/main/ets/control/EntryRuntime.ets)协调，配置准备与底层网络变化由[扩展组装层](../apps/harmony/vpn/HarmonyExtensionAssembly.ets)接入。图中的 Authorizing、Preparing、Recovering 表示这些步骤，不能作为扩展状态值读取。

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Authorizing: connect
  Authorizing --> Preparing: granted
  Authorizing --> Idle: denied or cancelled
  Preparing --> Starting: validated and platform ready
  Starting --> Connected: core ready
  Connected --> Recovering: underlying network changed
  Recovering --> Connected: recovered
  Preparing --> Stopping: failure or cancel
  Starting --> Stopping: failure or cancel
  Connected --> Stopping: disconnect or revoked
  Recovering --> Stopping: failure or cancel
  Stopping --> Idle: resources released
  Stopping --> Failed: cleanup unresolved
  Failed --> Idle: cleanup verified
```

扩展受理启动后异步获取资源，允许停止请求取消启动。UI 执行器拒绝忙碌时的重复启动。按[控制协议](../modules/contract/ControlProtocol.ts)，握手建立 `epoch`，请求用 `id` 匹配应答，启动和重载用 `operationId` 区分操作。[控制客户端](../modules/contract/ControlSessionClient.ts) 丢弃旧传输的帧、没有待处理请求的应答，以及 `epoch` 不匹配或 `seq` 不递增的事件。订阅事件只有状态和流量，策略组及日志按请求读取。

错误包含 `code`、`stage`、`retryable`、脱敏说明和诊断 ID，统一错误码包括权限拒绝、权限撤销、配置无效、能力不支持、TUN 创建失败、socket 保护失败、内核启动失败、网络丢失、清理失败。界面按错误码展示文案。

**重启交接。** [UI 协调者](../apps/harmony/entry/src/main/ets/control/CoreHandoff.ets)在停止前持久化操作标识。[原生桥](../native/bridge/core_handoff.cpp)用短时排他锁串行检查和原子替换私有文件 `core-handoff.v1`。扩展用另一把锁标记进程存活，持有到进程退出。UI 每次启动扩展都签发一次性随机标识，Want 只携带该标识，不能指定内核。扩展读取 `parameters.ppLaunch`，直接字段缺失时兼容[授权弹窗的单层包装](evidence/2026-12-20-vpn-authorization.md#定位) `parameters.myParams.ppLaunch`。只向原生桥提交一次，直接值无效或被拒绝时不再尝试其他路径。准入时消费标识，重新签发或保存交接意图都会作废旧许可，撤销交接也不会恢复旧许可。待交接期间拒绝新扩展。在线交接要求停止成功、扩展确认资源释放、旧 PID 消失且进程锁空闲。无会话时也要确认扩展不在。新 UI 核实旧进程退出后装载，成功提交才允许再次启动。同步拒绝撤回意图，返回结果未知时不自动重试。冷启动遇到已授权交接时接管，遇到写入意图后未授权或装载未提交的中断时恢复原固定选择，身份不明则阻断。若旧 UI 已退出，且仍处于未授权的 stopping 或 released，扩展仍持锁且记录的扩展 PID 存活时，新 UI 也可撤回意图并按原选择恢复附着。该例外不适用于已授权的交接。普通启动仅在交接锁忙时每隔 25 ms 重试，最多四次，销毁时取消等待。当前只有 sing-box，普通包没有换核入口。

**单核装载。** UI 和扩展分别以包内固定的内核 ID、家族和 ABI 调用 `bindCore`。同一进程重复绑定同一身份无副作用，错误身份不能覆盖已有绑定。绑定只核对身份，未绑定时校验、启动、重载和下发 DNS 返回 `core_not_bound`。 [公共桥](../native/bridge/core_loader.h)随进程共享装载结果。[sing-box 适配器](../native/cores/sing-box/core_adapter.cpp)只解析打包时指定的库，首次配置校验、下发本地 DNS 或启动会话可触发装载。完整解析后发布函数表，失败在本进程内保持，停止会话不卸载库。空会话清理和元数据查询不触发装载。coreInfo 的 linked 表示允许尝试使用，loadState 才是该进程的即时装载状态。UI 启动时缓存的能力描述不能用于判断扩展是否已加载。装载失败返回 core_load_failed。

**原生会话错误。** [会话所有者](../native/bridge/session/session_owner.cpp)只将固定错误码写入失败结果和会话快照的 `error` 字段。[N-API](../native/bridge/session/session_napi.cpp) 同步异常和 Promise 拒绝使用相同的 `code` 与 `message`，不传递内核错误原文。离线配置校验仅将 `invalid_config` 识别为配置无效，其他异常按操作失败处理。旧版已保存的 `core_check:*` 仍可映射为通用文案。内核自行输出的日志可能包含原始错误。

IPC 的连接状态独立于上述 VPN 状态机：通道断开先标记状态不可确认、停止显示有效连接，不能直接把 EOF 当成 Extension 死亡。EOF 之后对既有端点重连得到 `Connection refused` 才视为服务已终止。能够确认服务死亡时，会话已终止并附异常原因；若仍无法确认则保持待同步，不假造诊断原因。VPN 服务本身已死亡时不要求它继续走 Stopping 或发出终态事件。

待同步期间用户再次点击连接也不能绕过旧会话核验：先恢复已有服务并取权威快照；若旧会话仍在运行则显示其状态，不重复启动。只有通过已验证的平台路径确认旧会话终止并完成必要资源核验后，才可依据新的用户操作创建会话。无法确认时保留待同步并提供停止路径，不调用启动接口试探。生产端的存活/终止判据必须来自应用可使用的已验证能力，测试工具观察 PID 只能作为旁证，不能成为产品依赖。

入口主进程死亡：按整个应用运行会话结束设计恢复，重新打开只恢复持久化配置，不恢复 connected 或自动重启 VPN。Extension 单独死亡：存活 UI 清除旧 serviceEpoch 的操作/投影，显示中断或待确认，并允许用户显式重新连接；新服务必须有新 epoch。仅 IPC 中断：可有界重连到仍存在的服务并取快照，但不得调用 startVpnExtensionAbility 拉起新服务。用户停止/撤销授权优先，禁止恢复连接业务；允许为执行和确认停止而重连已有端点，或使用经验证的平台停止接口，不能因IPC失联就让断开按钮失效。停止未确认时显示正在停止/结果未知，不提前宣告已断开；持久化记录不是服务存活证据。

首版不承诺系统级 kill switch，异常断开可能恢复系统直连；UI 存活时及时表示保护中断，入口也被杀时只能在下次打开重新核验，不能承诺退出后仍可发出应用通知。

## 编译选择与版本

当前构建脚本只接受一个已适配的具体 coreId。双核目标要求显式列出两个固定实现，核对包内容、符号、传递依赖和运行时装载记录。缺失、多余、未知或未适配的实现均拒绝。内核控制 API 默认不监听网络；若必须经本机 HTTP 控制器，须验证回环绑定、鉴权、端口生命周期与关闭清理，不暴露给局域网。

[内核注册表](../config/cores.json) 中 sing-box 已固定构建输入（上游提交、工具链、构建标签、ABI 声明与产物摘要），由 [`apps/harmony/build.py`](../apps/harmony/build.py) 校验；mihomo、clash-rs 为候选实现、当前无构建适配，选择即失败。各实现接入时固定上游 tag + commit、源码校验和、依赖锁、补丁、相应语言/SDK/Native 工具链及编译选项；发布构建不接受 null 或浮动分支。产物记录 appVersion、familyId、coreId、coreVersion、coreRevision、bridgeAbiVersion、configSchemaVersion、兼容矩阵版本、SDK 版本和源码版本，分别命名与生成 SBOM。

同一 HAP 的清单和 SBOM 须覆盖所有随包内核。跨内核升级必须按目标内核与版本重新校验原配置，规则见 [ADR 0003](decisions/0003-clash-family-compatibility.md)。
