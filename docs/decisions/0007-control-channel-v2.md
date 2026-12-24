# ADR 0007：控制通道 v2

- 日期：2026-10-11
- 状态：accepted
- 依据：UI 与 Extension 通信机制评审（2026-10-11）；[控制通道 v2 证据](../evidence/2026-10-11-control-v2.md)
- 关联：替代 [ADR 0004](0004-ipc-and-platform-baseline.md) “协议与传输”中的首个传输 POC 段，以及协议表的 hello（版本协商）、重试（去重窗口）与限额三行；ADR 0004 的进程职责、恢复语义、快照+事件、截止时间与停止确认继续有效。启动输入的交付方式替代 [ADR 0006](0006-baseline-and-m1-scope.md) 第 1 项中“从持久化会话请求读取”的表述

## 后续修订

以下决定保留初始协议。现行[控制连接与退出](../architecture.md#控制连接与退出)要求 [`VpnAbility.onCreate()`](../../apps/harmony/entry/src/main/ets/vpnability/VpnAbility.ets) 先核验启动标识和进程锁，准入失败时退出，不开放端点。重复停止回复 `already_stopping`。请求帧上限已调至 48 KiB，见 [`MAX_REQUEST_BYTES`](../../modules/contract/ControlProtocol.ts) 和 [`kMaxRequestFrame`](../../native/bridge/control/control_server_engine.h)。

## 背景

评审发现：拨号放弃后迟到的 `protect` 可能作用于被复用的描述符号；事件队列满时控制请求被静默丢弃，丢失 `accepted` 事件会使连接的全部帧被忽略；2 KiB 帧无法承载节点组等产品数据；架构与 ADR 0004 对启动输入给出两种交付方式；同包发布的 UI 与 Extension 不需要版本协商；通用去重缓存可由幂等命令代替；服务终止判据未定义。

## 决定

1. **套接字驱动启动。** Extension 无论收到什么 Want，都先在应用私有 `AF_UNIX` 端点提供控制、不创建 VPN；UI 在 `startVpnExtensionAbility` 之后以不小于 500 ms 的间隔重连，`hello` 后发送 `start{op, profileRef}`，Extension 收到后才创建 VPN。空闲上限（默认 10 秒）内未收到 `start`，Extension 调用 `stopVpnExtensionAbility` 结束自身。配置正文以不可变引用存于应用私有存储，启动凭据不经 Want 或控制帧传递。内核日志响应的隐私边界见 [ADR 0012](0012-kernel-logs.md)。首次授权后的系统启动与普通启动走同一路径。
2. **修订号相等代替版本协商。** `hello` 携带构建修订号，两端不一致即回复错误并关闭连接。UI 与 Extension 同一 HAP 发布，不一致只会出现在旧 Extension 跨越应用更新存活时。
3. **幂等命令代替去重缓存。** `start(op)` 对同一 `op` 返回该会话状态，其它 `op` 在会话存在时回复 `busy`；`stop` 重复时回复 `already stopping`；节点选择为设值语义。删除客户端实例标识、去重窗口与“结果未知”回复；超时后仍按 ADR 0004 先查询再决定是否重发。
4. **帧与事件。** 请求帧上限 16 KiB、响应帧 256 KiB、每连接待发 1 MiB；节点组等大列表分页。事件分三类：`state` 合并且必达（溢出即断开，客户端重新同步）；流量约 1 Hz 采样、新值覆盖旧值；日志不推送，客户端按游标从 Native 环形缓冲区拉取。
5. **传输背压。** 每个连接至多 8 帧已交 ArkTS 尚未处理，达到上限即暂停读取该连接，背压经内核缓冲传到发送方；`accepted` 或 `frame` 事件无法入队时关闭该连接；对端挂起或出错时直接移除。
6. **服务终止判据。** EOF 之后对既有端点重连得到 `Connection refused`，视为服务已终止；仅 EOF 或超时只表示待同步。系统 VPN 状态接口经验证后作为交叉核对，不作唯一依据。
7. **出口保护桥接只交出副本。** 平台 `protect` 只接收桥接以 `F_DUPFD_CLOEXEC` 复制并持有的副本，拨号自身的描述符由内核独立管理；副本在平台调用结算（含迟到）后才由 ArkTS 侧关闭，拨号放弃后尚未交给 ArkTS 的请求不调用平台。迟到的平台调用因此只能落在原 socket 上。
8. **UI 客户端可替换。** 客户端位于 `ControlTransport` 接口之后；请求超时后以新实例重连。是否改用复用 Native 引擎分帧的客户端，由 M2-002 依据 ArkTS `LocalSocket` 的稳定性证据决定。

## 替代方案

- 在调用 `protect` 前检查请求是否过期：只能缩小竞争窗口，平台调用与描述符解析之间仍可能发生复用。
- 保留版本协商与通用去重缓存：同包发布下没有收益，维护成本更高，去重也只覆盖窗口内的重试。
- 推送日志：慢消费者会被断开，重连又受 ArkTS `LocalSocket` 实例缺陷制约。
- 从持久化文件读取启动请求：需另行处理过期与陈旧文件，且与控制命令形成两条启动路径。

## 代价与验证

- 每次保护多一次 `dup`/`close`；平台调用永不结算时副本保留到 Extension 退出。
- Extension 在收到 `start` 前不持有 VPN，空闲上限后自行结束。
- 验证：主机测试覆盖分帧上限、背压、入队失败关闭与挂起移除，并以变异确认能拒绝相应缺陷；设备验证覆盖副本保护、迟到与过期路径、套接字启动、空闲自停与协议回归。正式协调器在 M2-002 复核。
