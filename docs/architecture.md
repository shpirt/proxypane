# 架构

本文定义目标架构；实验探针不代表该架构已实现，实施进度见 [当前状态](status.md)。当前基线为 HarmonyOS 7.0 / API 26，进程与控制协议见 [ADR 0004](decisions/0004-ipc-and-platform-baseline.md)。平台事实见 [平台研究](research/platform-feasibility.md)，内核依据见 [内核研究](research/core-feasibility.md)，家族与配置边界见 [ADR 0003](decisions/0003-clash-family-compatibility.md)。

## 分层与依赖

```mermaid
flowchart TD
  UI[ArkUI 手机界面] --> APP[应用用例与配置仓库]
  APP --> CLIENT[VPN 服务客户端]
  CLIENT --> HOST[VPN Extension 内的 SessionCoordinator]
  HOST --> PORT[CoreAdapter 统一接口]
  HOST --> PLATFORM[HarmonyVpnPlatform]
  PORT --> BRIDGE[C++ / Node-API / C ABI 桥接]
  BRIDGE --> SB[sing-box 适配器：编译选择]
  BRIDGE --> MH[mihomo 适配器：编译选择]
  BRIDGE --> RS[clash-rs 适配器：编译选择]
  PLATFORM --> VPN[系统 VPN / TUN / socket protect]
  SB --> CALLBACK[PlatformCallbacks]
  MH --> CALLBACK
  RS --> CALLBACK
  CALLBACK --> PLATFORM
```

UI 只消费统一数据和能力，不引用各内核配置结构、控制器端点、Go/Rust 符号或原生 fd。应用层负责导入、选择和持久化；VPN Extension 内的服务协调器拥有连接状态、运行实例与会话资源。UI 与 Extension 通过独立控制协议传递命令、响应、快照和事件；应用私有 LocalSocket 是首个传输 POC，不能因普通服务有 onConnect 就假设 VPN 有同样入口。实际进程部署及鉴权由 M1 验证。fd 不跨 UI IPC 以整数传递。

一次性控制 `call` 与持续观察 `subscribe` 共享协议、鉴权和实例身份，拥有各自请求/订阅关联与取消语义。物理连接数尚未固定：M1-004 可先验证单 LocalSocket 多路复用，若慢消费者影响控制响应，则评估拆分控制/事件连接。两种方式均须保证停止/取消及其响应可达，TUN 报文不进入 UI IPC。客户端复用单个连接，重连至少间隔约 500 ms 并退避：ArkTS `LocalSocket` 实例关闭后仍占用线程至 GC，快速重建会使新实例失效；服务端连接上限为半失效连接留出余量（[控制命令语义证据](evidence/2026-10-09-control-semantics.md)）。

启动输入不经 Want 传递：首次授权后系统以重建的 Want 启动 Extension，不含调用方参数（[授权证据](evidence/2026-10-09-authorization.md)）。UI 先把待启用配置与当前会话请求（非秘密 bootstrapId、协议版本、不可变配置引用）写入应用私有存储，Extension 读取并校验，缺失或过期即拒绝联网；不在 Want、日志或跨进程事件中传 fd 和凭据。授权观察器由单一 owner 注册并配对取消；拒绝原因只能从授权回调得知，已授权无弹窗的启动不能一直等待授权回调。

进程生命周期设计覆盖入口主进程死亡导致其他 Ability 连带终止，以及 VPN Extension 独立终止两类场景；实际终止范围与资源回收行为由 M1 真机验证。进程分离用于职责与部分故障隔离，不提供独立保活保证。页面销毁/前后台切换与主进程被杀是不同事件，必须分别测试。

计划使用 ArkTS/ArkUI + Stage 模型、平台官方 VPN Extension，以及 C++/Node-API 桥接。统一 ABI 与内核语言无关：Go 内核的 cgo/runtime 接入由 M1 验证；其他实现的 FFI、线程与运行时单独验证，不要求全部实现先包成 Go 库。TUN 包流直接留在原生层，不逐包穿过 ArkTS。

## 模块布局（实施时创建）

| 目录 | 所有权与允许依赖 |
| --- | --- |
| `apps/harmony/entry/` | UIAbility、页面、正式资源；依赖应用服务与契约 |
| `apps/harmony/vpn/` | VpnExtensionAbility、IPC 与组装入口；唯一选择具体 provider 的位置 |
| `modules/domain/` | 配置元数据、策略组、连接状态、用例；不依赖平台 SDK/具体内核 |
| `modules/core-contract/` | CoreAdapter、事件、能力、错误和平台回调定义 |
| `modules/control-protocol/` | UI与VPN服务的请求/事件/快照契约、版本与传输抽象；独立于内核控制 API |
| `modules/clash-compat/` | Clash 共同配置/规则模型、控制 API 映射及兼容测试定义；不负责 TUN 或具体内核生命周期 |
| `modules/platform-harmony/` | 授权、VPN 生命周期、TUN、网络监听、存储/密钥接口 |
| `native/bridge/` | Node-API/C ABI、线程转接、内存与回调生命周期 |
| `native/cores/sing-box/` | sing-box 配置校验、libbox 集成与补丁 |
| `native/cores/mihomo/` | mihomo 配置校验、控制接口与补丁 |
| `native/cores/clash-rs/` | clash-rs 配置方言、控制接口与原生运行适配 |
| `tests/contract/` | 所有适配器复用的行为测试，fake 仅用于故障注入 |
| `tests/device/` | 真机测试脚本、夹具与脱敏证据索引 |

只允许组装入口与各适配器出现内核选择分支。各 provider 编译隔离；依赖和输出目录隔离，避免串用缓存。新增衍生品通过注册具体 provider 接入，不在公共层扩展硬编码的二选一分支。按职责建模块，不要求每一行同时成为独立发布包。

## 家族、实现与三类适配

`familyId` 表示 `sing-box` 或 `clash`；`coreId` 标识实际实现，例如 `sing-box`、`mihomo`、`clash-rs`。家族归属不代表某项配置/协议/API/平台能力已经支持；每个实现的固定版本另有配置方言与 API 能力清单。提供 Clash API 也不足以判定配置属于 Clash 家族。

每个 CoreAdapter 组合三类职责：ConfigAdapter 负责纯解析、规则语义和有效配置；ControlAdapter 负责节点组、选择、探测、统计和错误映射；RuntimeAdapter 负责 Native 加载、TUN、socket 保护、启动/取消/清理。Clash 衍生实现只有经过兼容测试的配置和 API 部分才复用；RuntimeAdapter 始终按具体实现验证。REST 接口相同不能替代本地 VPN 集成。

Clash API 兼容矩阵记录方法/路径、参数、响应字段、错误语义、流式事件与版本差异；只声明产品实际验证的操作。优先使用内核库内接口；若某实现必须经本机 HTTP 控制器，须专门验证回环绑定、鉴权、端口生命周期和关闭清理，不暴露给局域网。公共接口不以一个内核的 HTTP 端点为统一契约。

## CoreAdapter 行为约定 v0（提案）

下列为语言无关接口草案，M1 后再落实为 ArkTS 声明与 C 头文件。

| 操作 | 输入 / 输出 | 约束 |
| --- | --- | --- |
| `describe()` | → CoreDescriptor | familyId、coreId、固定版本/revision、ABI 版本、配置方言/控制 API 能力及不支持原因 |
| `validate(profile, policy)` | 原生配置 + 应用策略 → ValidationReport | 不联网、不启动 VPN；返回字段级诊断、兼容性和受控选项冲突 |
| `prepare(profile, policy, operation)` | → PreparedSession | 异步、可取消；生成 TunnelPlan 和所需能力；不得创建出站连接 |
| `start(prepared, platform, events, operation)` | → SessionHandle | 异步、可取消；仅在平台 ready 后启动；成功须达到可服务状态，不用“已加载动态库”冒充 connected |
| `cancel(operationId)` | → 清理完成 | 操作身份在 prepare 前创建，不依赖成功后的 SessionHandle；取消覆盖 prepare/start、晚到完成与未返回的资源 |
| `stop(handle, reason)` | → 完成 | 幂等；等待回调、线程和 fd 清理完毕，或返回明确清理失败并禁止新会话 |
| `snapshot(handle)` | → SessionSnapshot | 会话 ID、状态、流量、有限错误；为重连 UI 提供全量快照 |
| `listGroups(handle)` | → Group[] | 稳定的内核不透明标识，不解析展示名为身份 |
| `selectNode(handle, groupId, nodeId)` | → 结果 | 必须声明能力；成功后事件/快照一致 |
| `probe(handle, nodeIds, deadline)` | → ProbeResult[] | 有界并发、可取消、无凭据日志；探测 socket 同样经过平台保护 |

`CoreDescriptor` 的能力应区分 `supported / unsupported / unverified`；仅第一种允许启用产品控件。至少覆盖 `tunFd`、`egressBypass`（可支持的 process/socket 策略）、`tcp`、`udp`、`ipv6`、`dnsPolicy`、`routingModes`、`groups`、`nodeSelection`、`probe`、`traffic`、`networkChange`。具体配置的验证报告可进一步收窄能力。共同接口不等于所有能力有相同语义，差异由适配器映射并给出理由。

`policy.routingMode` 为 rule/global/direct：rule 使用验证后的原生规则；global 将应用接管的业务流量路由到显式选定的代理出站；direct 将这些业务流量走受保护的直接出站。安全拒绝规则、DNS 策略和内核自身控制流量不随模式改变。适配器只在无歧义派生有效配置时声明支持；无法确定最终出站或映射的配置拒绝相应模式，不伪造节点组。模式改变先校验再受控停止/重启。

`operation` 包含预先分配的 ID、取消信号和 deadline。取消完成必须意味着未交付资源已释放；如取消与启动成功竞争，由协调器负责立即 stop 晚到 handle。超时触发同一清理流程，清理未确认前禁止下一次启动。

`platform ready` 指授权、平台VPN对象、底层网络与选定策略的执行入口已就绪，不代表TUN或内核已启动。start内部先创建TUN，再装好逐 socket 的拨号前保护回调，然后才允许内核联网（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）；任一步失败都纳入同一操作的逆序清理。

配置更新首版采用校验后受控停止/重启，禁止 UI 直接调用内核 reload。候选启动失败时仅在旧会话彻底释放后尝试一次恢复上一有效配置；两者均失败则明确断开。新旧配置的就绪判定、错误和选中状态必须原子更新。

## 平台回调与资源所有权

| 接口/资源 | 约定 |
| --- | --- |
| `TunnelPlan` | VPN 地址、路由、DNS、MTU、IPv4/IPv6 策略的中立描述；平台无法兑现即拒绝启动。须设置 VPN DNS；平台在 VPN DNS 否定、错误或无应答时回退到其他 DNS，拦截须用肯定答复（[VPN DNS 证据](evidence/2026-10-09-vpn-dns.md)） |
| Extension 启动输入 | 不依赖启动 Want 的参数：首次授权后系统以重建的 Want 启动 Extension。Extension 从应用持久化的当前会话请求读取并校验，缺失或过期即拒绝联网（[授权证据](evidence/2026-10-09-authorization.md)） |
| `openTun(plan)` | 在 Extension 内通过已授权平台 API 获取 fd；只允许当前 session 调用，禁止内核自行打开 `/dev/net/tun` |
| TUN fd | 平台持有原 fd；适配器借用并为实际读写者取得独立副本；逐项记录 dup/close 的所有者，上游已 dup 的实现不得再无意重复 |
| 出口保护策略 | 逐 socket `protect`（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）；内核 TCP/UDP、DNS、资源获取、探测和节点连接都必须在发送前经保护回调，失败不联网 |
| `protectSocket(fd)` | 在 connect/send 前等待平台成功；失败关闭 socket。不使用 `protectProcessNet`，其不覆盖同进程 Native socket。平台对非 socket 描述符与已销毁的 connection 仍 resolve，停止开始后须由会话门禁拒绝保护请求，不能依赖平台报错（[重复启停证据](evidence/2026-10-09-repeat-cycles.md)） |
| 出站 socket | fd 保持有效直到保护完成；取消/超时必须等待或解除正在执行的保护操作，避免 fd 复用后误保护其他连接 |
| `watchNetwork()` | 只返回底层网络变化；不把 VPN 自身当默认出口，按 generation 丢弃旧事件 |
| `paths` / 密钥 | 由宿主传入当前配置会话目录与必要资源；拒绝绝对/越界路径。这是受控配置策略，同进程原生内核不具备独立 OS 沙箱隔离 |

同步原生回调与 ArkTS 异步 protect 的桥接是首阶段重点：Native 工作线程可等待有界完成，ArkTS/事件线程不得同步阻塞等待同一个回调；禁止跨线程直接调用持有的 ArkTS 对象。不同内核的 runtime/异步调度器单独适配。等待失败必须终止该连接。回调取消、超时和晚到的结果必须和 fd 生命周期一起验收。

API 22 起的 `protectProcessNet` 经实测不保护同进程 Native socket，不用于这条桥接（[ADR 0005](decisions/0005-egress-protection-and-core-toolchain.md)）。保护失败与内核连接回流 TUN 须写入诊断日志，便于定位用户反馈。

应用控制面的订阅下载由独立 HTTPS 下载器负责：未连接时使用系统网络；已连接时按当前 VPN 路由获取，连接期间 VPN 断开则取消此次更新，由用户重试，不能静默改走直连。该路径不调用内核出口保护接口，进程保护也不得未经验证改变其出口。内核运行时的 provider/规则获取走受控资源接口并由当前出口保护策略覆盖；资源必须预先校验引用，不能由 validate/prepare 偷偷联网。需预取的启动资源在独立、显式、可取消的下载阶段准备完成后再 prepare。

仅观察断开事件再取消下载可能存在竞态。若 M1/M2 无法证明应用下载可以绑定 VPN 会话并在失效后停止发送，首版连接期间禁用订阅更新，提示断开后手动刷新；不能用事后取消声称不会产生直连请求。

停止顺序：拒绝新命令/新拨号 → 取消任务 → 停止内核并回收其 TUN 副本 → 排空回调/解除监听 → 释放平台 VPN 与原 fd → 发布终态。启动任一步失败按逆序回收。实际 API 如拥有 fd 的隐式关闭语义，以 M1 实测为准并更新契约。

上述是进程仍存活时的协作式清理。被系统杀死时不能依赖 onDestroy、finally 或终态事件执行；对端只使本地句柄/订阅失效，不能伪造清理成功。OS回收的 fd/进程资源与应用留下的入口文件分开验证，下次显式启动校验旧 serviceEpoch 后清理残留。

## 会话与事件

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

服务串行化状态迁移，耗时操作在工作线程异步执行，不能用等待 start 的命令队列阻塞 disconnect/cancel。重复 connect 合并，disconnect 可取消启动。每次会话有 `sessionId`，命令有 `requestId`，事件有单调 `sequence`，丢弃旧会话/乱序事件。事件至少有状态变更、流量快照、脱敏日志、策略组更新、结构化错误。流量累计使用可无损表达 64 位数值的序列化形式；日志和采样队列有界并支持退订。

错误包含 `code`、`stage`、`retryable`、脱敏说明和诊断 ID，统一错误码包括权限拒绝、权限撤销、配置无效、能力不支持、TUN 创建失败、socket 保护失败、内核启动失败、网络丢失、清理失败。平台/内核原始错误仅进入脱敏诊断，不作为 UI 文案契约。

IPC 的连接状态独立于上述 VPN 状态机：通道断开先标记状态不可确认、停止显示有效连接，不能直接把 EOF 当成 Extension 死亡。能够确认服务死亡时，会话已终止并附异常原因；若仍无法确认则保持待同步，不假造诊断原因。VPN 服务本身已死亡时不要求它继续走 Stopping 或发出终态事件。

待同步期间用户再次点击连接也不能绕过旧会话核验：先恢复已有服务并取权威快照；若旧会话仍在运行则显示其状态，不重复启动。只有通过已验证的平台路径确认旧会话终止并完成必要资源核验后，才可依据新的用户操作创建会话。无法确认时保留待同步并提供停止路径，不调用启动接口试探。生产端的存活/终止判据必须来自应用可使用的已验证能力，测试工具观察 PID 只能作为旁证，不能成为产品依赖。

入口主进程死亡：按整个应用运行会话结束设计恢复，重新打开只恢复持久化配置，不恢复 connected 或自动重启 VPN。Extension 单独死亡：存活 UI 清除旧 serviceEpoch 的操作/投影，显示中断或待确认，并允许用户显式重新连接；新服务必须有新 epoch。仅 IPC 中断：可有界重连到仍存在的服务并取快照，但不得调用 startVpnExtensionAbility 拉起新服务。用户停止/撤销授权优先，禁止恢复连接业务；允许为执行和确认停止而重连已有端点，或使用经验证的平台停止接口，不能因IPC失联就让断开按钮失效。停止未确认时显示正在停止/结果未知，不提前宣告已断开；持久化记录不是服务存活证据。

首版不承诺系统级 kill switch，异常断开可能恢复系统直连；UI 存活时及时表示保护中断，入口也被杀时只能在下次打开重新核验，不能承诺退出后仍可发出应用通知。

## 编译选择与版本

构建输入的 `core` 必须是注册表中的具体 coreId，例如 `sing-box`、`mihomo`、`clash-rs`；`clash` 仅是家族，不能作为不明确的构建实现。未知/未指定/尚无构建适配的值失败；开发顺序不构成发布时隐藏默认值。每个产物只链接选中内核，关闭非必要监听端口和动态内核加载。控制 API 默认不监听网络，必要本机控制器按上文规则隔离。未来 Hvigor/CMake 实现须检查包内容与符号，不只检查界面显示名称。

[候选内核清单](../config/cores.json) 当前不是构建锁。各实现接入时固定上游 tag + commit、源码校验和、依赖锁、补丁、相应语言/SDK/Native 工具链及编译选项；发布构建不接受 null 或浮动分支。产物记录 appVersion、familyId、coreId、coreVersion、coreRevision、bridgeAbiVersion、configSchemaVersion、兼容矩阵版本、SDK 版本和源码版本，分别命名与生成 SBOM。

同一产品可构建多个内核变体，每包恰含一个具体实现；独立包名并行安装、商店允许哪些变体、签名升级与数据迁移由发布渠道决策决定。跨实现升级必须按目标版本重新校验原配置；共同 Clash 配置可验证后复用，实现专属扩展不兼容时禁止启用并说明字段原因。
