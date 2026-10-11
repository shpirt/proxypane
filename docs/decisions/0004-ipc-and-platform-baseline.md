# ADR 0004：控制 IPC 与 API 26 开发基线

- 日期：2026-09-22
- 状态：accepted（职责与协议语义）；基线理由、首次 Want 引导与“出口保护策略”一节已由 [ADR 0006](0006-baseline-and-m1-scope.md) 替代，传输 POC 段及协议表的 hello、重试、限额三行已由 [ADR 0007](0007-control-channel-v2.md) 替代，传输实测见 [M1-004](../tasks/M1-004-ipc-spike.md)
- 依据：[项目章程](../project-charter.md) 的平台范围、[平台研究](../research/platform-feasibility.md) 的 API 声明，以及下文列出的 deepseek-harness 通信机制
- 替代：最初 HarmonyOS 6/API 20 硬性基线；保留 [ADR 0001](0001-platform-and-core-boundary.md) 的平台/内核分层和 [ADR 0003](0003-clash-family-compatibility.md) 的家族边界

## 立项时确定什么

立项现在确定进程职责、状态所有者、命令与事件语义、失败恢复和传输抽象；M1 结束前用 SDK/真机证据固定实际进程部署、端点引导、传输 API 与资源释放。不能让业务代码先依赖一个未证实可用的系统 RPC 入口。

当前选择 HarmonyOS 7.0 / API 26 作为最低开发基线，公开发布兼容性仍需真机验收。API 26 的授权结果回调，以及 API 22 起的首次 Want 参数和进程级网络保护，有机会减少旧基线的授权推断、无参数引导和逐 socket 回调负担。本项目不为 API 20 维护平行兼容实现。

## API 26 实际核验

2026-09-22 核验的 ETS SDK 元数据为 apiVersion=26、platformVersion=26.0.0、version=26.0.0.105、Release。`VpnExtensionAbility` 仍只声明 context/onCreate/onDestroy，没有 onConnect/onDisconnect；NetworkKit 重导出的是同一声明。`startVpnExtensionAbility` 只返回 Promise<void>，没有返回远端控制对象。`connectServiceExtensionAbility` 声明面向 ServiceExtensionAbility，`connectAppServiceExtensionAbility` 声明限 PC/2-in-1，均不能据此认定手机 VPN 有直连 RPC 入口。源码位置与官方链接见 [平台研究](../research/platform-feasibility.md)。

`createVpnObserver().onAuthorizationResult` 是 API 26 新增能力，只在用户点击授权弹窗时通知，而且只保留最后注册的回调；它不是持续 VPN 状态订阅。已授权且没有弹窗时，启动流程不能永远等授权回调，应结合启动返回/错误、Extension 握手与实际会话状态推进。

## 进程与数据职责

```mermaid
flowchart LR
  subgraph U[UI 所在进程]
    UI[ArkUI 与应用用例] --> CLIENT[VpnControlClient]
  end
  CLIENT <-->|命令 / 响应 / 快照与事件| SERVER
  subgraph V[平台托管的 VPN Extension 所在进程]
    SERVER[VpnControlServer] --> OWNER[SessionCoordinator]
    OWNER --> CORE[当前编译内核的 Native Adapter]
    OWNER --> PLATFORM[平台 VPN 与出口保护]
    CORE <-->|同进程 FFI| PLATFORM
  end
```

这是目标职责/部署图，实际 PID 和平台生命周期由 M1 确认。VPN Extension 一侧是会话与内核实例的唯一所有者；UI 持有只读投影并发起命令。内核与 VPN 资源所有者同进程，通过 Node-API/C ABI/语言适配桥接，不为了 IPC 再创建第三个后台守护进程。

TUN 包流与原生 fd 不进入 UI 控制协议。设计覆盖入口主进程死亡导致其他 Ability 连带终止，以及 VPN Extension 独立终止两类失败场景；连带终止的实际范围、PID、终止原因与系统回收行为待真机验证。进程分离不构成保活方案。

| 事件 | 恢复语义 |
| --- | --- |
| 页面离开、UI订阅解绑 | 仅释放观察资源，不等同主进程死亡，不主动断开VPN |
| 入口主进程被杀 | 按全应用会话终止处理；再次打开只恢复配置，核验实际状态，不自动重新连接 |
| VPN Extension 单独被杀 | UI可继续存活；废弃旧epoch的状态/操作，确认死亡后显示异常中断，由用户显式启动新服务 |
| 仅IPC断连或超时 | 状态待同步；可重连既有服务取快照，但不得自动拉起Extension，不能仅凭EOF或无回应断言进程已死 |
| IPC失联时用户再次连接 | 先同步已有服务；旧会话仍运行则不重复启动。仅在旧会话终止和必要资源状态已确认后，才按新的用户操作创建；未知时提供停止路径，不用启动接口试探 |
| 用户断开或撤销授权 | 停止意图优先，禁止恢复连接业务；允许为执行/确认停止重连既有端点或调用已验证的平台停止接口，未确认前显示正在停止/结果未知，迟到回执不得恢复connected |

不依赖被杀进程的 onDestroy/finally/最终事件；UI失联后不显示仍有效的connected，无法确认死亡原因时如实显示待同步。服务端死亡后不能要求它补交清理回执。残留入口文件只供经身份/epoch校验的发现与清理，不能作为服务存活证据，也不能直接读取旧状态恢复连接。

即使系统自行重建 Extension，新实例也只建立控制端点，不根据旧 Want、持久化 connected、未决旧命令或上次配置自动启动内核；必须收到新 epoch 上由当前用户操作产生的启动意图。进程强杀不触发配置回滚启动，回滚只属于仍存活会话中的受控配置更新。

## 协议与传输

`VpnControlClient` 面向应用用例暴露类型化请求与订阅；`ControlTransport` 仅负责 call、订阅流、取消和关闭，业务层不引用 LocalSocket、HTTP 或 RemoteObject。公共控制协议独立于 sing-box/Clash 控制 API；后者仍封装在各 CoreAdapter 内部。

一次性控制与流式观察共用上述逻辑协议；共用一条物理连接不是已锁定的要求。M1-004 可从单连接多路复用开始，验证日志/采样拥塞时控制请求和响应的时延、队列及清理；不满足要求再评估分离连接，保持同一服务实例和统一接口语义。事件流不承载 TUN 报文。

首个传输 POC 选择应用私有 LocalSocket：SDK 有公开客户端/服务端 API；真正的扩展可用性、双方私有目录可见性、鉴权与清理由 M1-004 验证。API 26 可以用首次 Want 参数传递非秘密的 bootstrapId/协议版本，但不把 Want 当持久双向通道，也不在其中放配置凭据或 fd。服务实例变化后旧入口/凭据失效；通信端点和访问凭据只能通过经验证的应用私有机制交付。

若 LocalSocket 不满足平台限制，记录最小失败证据后评估其他公开 IPC 路径；不因普通服务有 onConnect 就复用其连接方式。无需将 deepseek-harness 的 HTTP/WebSocket/Node stdio 或整套类型生成器带入应用。

| 协议项 | 约定 |
| --- | --- |
| hello | 校验调用者身份，再交换 protocolMajor/minor、serviceEpoch、具体 coreId/version 和能力；不兼容主版本拒绝控制命令 |
| 命令 | connect、disconnect、cancel、selectNode 等都有 requestId；接收回执与实际执行完成分开，accepted 不等于 connected |
| 重试 | requestId 只关联请求；服务端显式定义同 epoch 的去重窗口与请求内容一致性，窗口过期返回未知结果，不提供 exactly-once 承诺；断连后先查询，不盲重发状态修改命令 |
| 观察 | 首帧包含与序列 S 一致的完整快照；在同一串行状态步骤建立订阅，随后只发送大于 S 的增量，避免订阅与快照之间漏事件 |
| 重连 | serviceEpoch 标识服务实例，sessionId 标识 VPN 会话，connectionGeneration 标识本次通道；重连取新快照并丢弃旧通道响应，服务重启后不沿用旧操作句柄 |
| 取消 | 客户端停止等待不等于服务端操作已取消；显式 cancel 操作须返回清理终态，晚到的启动成功必须被协调器回收 |
| 违规处理 | 待 M1-004 验证：控制通道遇到不可解析、超限、未知方法或状态前置不满足的帧时，拒绝并关闭该连接，同时计数并记录；事件/日志通道可丢弃坏帧或旧数据，但必须报告丢失计数。不静默忽略控制通道的无效帧 |
| 截止时间 | 每个命令有命名的截止时间和理由；超时结果落入“未知/待同步”，不假定成功或失败，也不据此重放状态修改命令。M1-004 实测后取：请求/响应 3 秒（无负载最大 7 ms，负载下 8 ms）；停止受理到终态 10 秒（实测约 0.24 秒，含 sing-box 关闭与平台 destroy）。去重窗口 30 秒、64 条，见[控制命令语义证据](../evidence/2026-10-09-control-semantics.md) |
| 停止确认 | 待 M1-004 验证：停止确认必须对应同一 epoch 内已接收的停止请求；没有对应请求的停止确认或终态事件按协议错误处理，丢弃并标记待同步。“已接收”“资源已释放”“外部核验通过”分别表述，前者不推出后者 |
| 限额 | 请求、响应、订阅、待决命令和日志队列必须有界；流量统计合并采样，日志可丢弃但报告丢失，关键状态溢出要求重新同步 |
| 鉴权与输入 | callerId 是关联信息，不能自证身份；使用已验证的本地身份/私有凭据，校验协议数据、方法、长度和状态前置条件 |

具体编码、分帧格式、上限和超时值在 M1-004 实测后写入协议规格，不预设桌面级消息限额。字节流必须验证拆包/粘包、超限拒绝和半断开；客户端解绑必须停止投递并等待资源释放后才能建立替代观察流。

## 出口保护策略

不变量是内核出站连接在发送前已经被排除在 VPN 捕获之外。优先验证 `protectProcessNet()` 是否能可靠覆盖 VPN 宿主及其中 Native 内核，且不意外改变 UI 下载等流量的出口；API 描述没有足够细节让本项目预先认定保护范围只等于当前 PID。

若范围、时序和释放都满足要求，可用进程级保护减少跨语言逐 socket 回调。否则仍在 API 26 上使用逐 socket 的 protect(fd)，无需因此恢复 API 20 兼容分支。策略在会话启动前确定，失败拒绝启动，不在运行中静默切换。所有 TCP/UDP、DNS bootstrap、探测和内核资源下载都必须由所选策略覆盖。公开接口未声明 unprotect，不假设有配对撤销；主进程/Extension死亡与重启后均需重新建立和验证保护，不能复用旧epoch的成功记录。

## deepseek-harness 的参考范围

下列路径相对于 deepseek-harness 项目根目录，以符号名定位；行号会随上游变化，不再记录。符号存在性于 2026-09-29 在其本地检出（提交 `639ed01539`，未 fetch）核对，2026-09-22 的原始核验保留其结论。这些只是机制来源，不要求参考项目位于固定路径，也不说明这些机制在 HarmonyOS 上可用。

| 参考事实 | 本项目采用的机制 |
| --- | --- |
| 业务 RPC 与 carrier 接口：`packages/client/connection/src/rpc.ts` 的 `ClientConnectionRpc`、`HostConnectionRpc` | 类型化 call/open 与具体传输分离 |
| 快照与增量流：`packages/api/gateway/src/client/snapshot-stream.ts` 的 `RemoteSnapshotStream.consume` | 每个连接 generation 恰好一个开头快照；增量先于快照到达按协议违规处理 |
| 连接生命周期：`packages/client/connection/src/client/connection.ts` 的 `ConnectionController` | 代际计数、中止当前源、退避重连；“等待停止投递”的细节未在 2026-09-29 复核 |
| Host 与 Client 状态职责：`docs/subsystems/web-client.md` | VPN 服务拥有事实，UI 持有投影（该文档内容未在 2026-09-29 复核） |
| SDK 协议：`packages/sdk/protocol/README.md` | 请求/通知分离可参考；不复制 stdio 实现 |
| 主进程与 Host 的控制消息：`apps/desktop/src/host-process.ts` 的 `isDesktopHostEvent`、`exitsWithin`、`DesktopHostUncleanExitError` | 无效消息判失败而非忽略；命令带截止时间且超时按未知处理；未请求的停止确认判失败；确认已退出与退出是否干净分开。其 SIGTERM/SIGKILL 升级依赖父进程，不适用于平台托管的 Extension |
| 控制通道与输出流分离：`.agents/notes/implemented/architecture/2026-09-11-subprocess-control-pipe.md` | 协议不与诊断输出共用流；测试须含对端先写与双向同时写，仅“调用方先发再回显”不足以暴露阻塞死锁 |

参考项目 Web/桌面业务是 Typert Remote，SDK 才是逐行 JSON-RPC 2.0。它的 rpcId 不能推导出幂等保证，本地描述符版本也不等于线上版本协商。本项目的版本握手、去重策略、消息/诊断限额和平台鉴权需单独实现验证。

## 退出条件

[M1-001](../tasks/M1-001-vpn-spike.md) 固定 API 26 权限、进程及保护语义；[M1-004](../tasks/M1-004-ipc-spike.md) 固定可用传输和协议编码；M1-002 使用同一宿主完成真实内核数据路径。SDK 声明存在、桌面通信成功或 mock 测试都不能替代这些真机证据。
