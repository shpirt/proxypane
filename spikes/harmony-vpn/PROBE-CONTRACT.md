# M1 会话探针边界

本约定仅用于 [M1-001](../../docs/tasks/M1-001-vpn-spike.md) 和 [M1-002](../../docs/tasks/M1-002-native-core-spike.md) 的实验宿主，不是正式 CoreAdapter 或 IPC 协议。

## 独立会话与入口

- VPN 探针由 ArkTS 的 Extension 与控制组件管理，Go 探针由 Native 桥接管理；本阶段不互传 TUN 或启动真实内核。
- 页面通过三个实验页分别组合标量入口、`VpnProbePanel` 与 `GoLifecyclePanel`。各组件自行管理观察状态和订阅；离开组件时请求停止自己的实验会话、停止续租和解除观察。这是当前探针的收尾行为，不代表正式产品离开页面就停止后台 VPN，也不把页面消失等同于系统服务已停止。
- Go Node-API 入口使用 `goSessionStart(callback): number`、`goSessionStop(sessionId): Promise<string>`、`goSessionSnapshot(): string`。回调为 `(sessionId: number, sequence: number, checksum: number) => void`。字符串结果为有界 JSON 诊断快照，字段和单位由实现类型声明固定；所有输入在入口校验。
- sessionId 在单个进程内单调递增；不允许并行 Go 会话。未确认停止完成时拒绝下一次启动。旧会话停止请求不得停止新会话；重复停止须有明确、可验证的行为。
- VPN 控制命令必须关联启动尝试，明确授权结果、Extension 启动和 TUN 建立的区别。取消与迟到启动必须收敛，无法确认资源释放时报告未知或失败，禁止预填成功。

## Go 回调与停止

- Go 拥有 goroutine、分配及取消信号。跨 C ABI 只传标量或明确归 C/C++ 所有的回调上下文，不保留未经允许的 Go 指针。
- Go 生产 goroutine 通过 `PpGoSessionStartObserved` 接收的 C 函数地址直接反向调用 Native 校验器，传递 C++ context 地址与标量。context 保活至 Go join，校验器不调用 Node-API；返回非零使生产者终止，之后仍需 stop 完成清理。
- ArkTS 事件使用另一条链路：Go 容量4的 channel → Native 消费线程调用 `PpGoSessionNext` → 容量8的非阻塞 TSFN 队列。`Next` 只在调用期间写调用方的标量存储。Native 拥有消费线程、Node-API 工作项、TSFN 与上下文；Go 工作线程不直接操作 ArkTS 对象，不同步阻塞 ArkTS 事件线程等待回调。
- `goSessionStop` 完成必须晚于 Go 工作退出及该会话回调排空/抑制；完成后不得再向 ArkTS 交付该会话回调。队列关闭、启动失败、环境退出均有释放路径。停止会话不卸载 Go runtime。
- `produced` 计入已写入 Go channel 的事件；停止完成后应满足 `produced = delivered + dropped`。`reverseCallbacks` 发生在 channel send 前，取消竞争时可比 `produced` 多1；两者不强制相等。`callbackErrors` 与 `reverseErrors` 分别记录两个回调链路的错误。
- `queueFull` 只计入实际 `napi_queue_full` 返回，是 `dropped` 的子集；停止抑制或其它交付错误不能冒充队列拥塞。拥塞实验在第二轮的首次回调中故意延迟约400 ms，要求该轮实际观察到 `queueFull > 0`，否则报告未预期结果；该延迟仅用于故障注入。
- 启动在创建会话资源前准备返回 ID，返回值创建失败不会留下调用方无法停止的会话。停止在创建 Promise/工作项前抑制交付并取消生产；这些资源创建失败时保留会话所有权，报告失败且允许重试 stop，未完成 join/finalize 前仍阻止新会话。
- Promise 结算前转移一次性 deferred 的所有权及本次工作状态，允许同步续体安全地重复 stop；调用 resolve/reject 后不再复用旧句柄，即使返回失败。已完成清理但停止结果交付不确定时禁止新会话，资源快照不能代替调用方已经收到停止结果的证据。
- `activeWorkers` 来自 Go done 通道；`callbackQueueReleased` 表示 Native 队列已 finalize。`allocatedBytes` 是请求负载字节数，`totalAllocDeltaBytes` 是会话期间 Go runtime 累计堆分配增量；`heapAllocBytes`、`numGC` 为进程运行时读数。它们不能单独证明全部资源释放或长期无泄漏。

## VPN 控制与所有权

- VPN Extension 拥有 VPN connection 与 TUN 原始 fd；本阶段 Go 不借用它。关闭由 connection 生命周期实验观察，不单独 `close` 或 `dup` 原始 fd。控制页面不以跨进程传递的 fd 整数执行 Native 操作。
- 配置明确使用地址 `192.0.2.2/32`、目的路由 `192.0.2.1/32`、仅包含实验包的 `trustedApplications`，不设置默认路由或 DNS，不发送测试流量、不配置真实节点或订阅。实际路由隔离仍需设备观察；本阶段未实现出口保护或 sing-box 数据路径。
- 临时控制通道在同模块 `filesDir` 下保存命令和快照，每个文件单写入者、先写临时文件再替换，输入限制为2048字节并校验版本、epoch、序列和时间。UI 每250 ms续租，租约有效期2秒；停止意图不可被后续 start 覆盖，Extension 对租约过期、取消和迟到创建进入清理。
- `filesDir` 可见性、租约和快照只服务本实验，不是 M1-004 的正式 IPC / 鉴权方案，也不传凭据或 fd。启动参数只传该次尝试的非秘密 epoch；旧 epoch、倒退序列及过期快照不能表示当前状态。持久化快照不是存活证明。
- 授权观察器由 UI 控制器配对注册/取消；已授权启动不能依赖再次出现授权回调。授权结果、Extension 启动 Promise、TUN 创建、connection destroy 与平台停止分别记录。清理无法确认时保留 `cleanup-unconfirmed` / `UNKNOWN`，平台停止 Promise 成功不能替代 fd 和系统观察。

## VPN fd 观察

`inspectVpnFd(fd): string` 仅允许在拥有 fd 的 Extension 进程调用。输入须为一个非负 int32 整数；Native 执行只读 `fcntl(F_GETFD)` 与 `fstat`，不转移所有权、不关闭或复制描述符。返回 JSON 版本2恰有以下7字段，ArkTS 入口按版本、字段数、类型、范围与错误码/元数据一致性校验：

| 字段 | 含义 |
| --- | --- |
| `version` | 固定为 `2` |
| `fdFlags` | `F_GETFD` 返回值，失败为 `-1` |
| `fcntlErrno` | `F_GETFD` 成功为0，否则为该次调用的 errno |
| `statErrno` | `fstat` 成功为0，否则为该次调用的 errno |
| `device` | `fstat` 成功时的无符号十进制 `st_dev` 字符串，失败为空字符串 |
| `inode` | `fstat` 成功时的无符号十进制 `st_ino` 字符串，失败为空字符串 |
| `character` | 元数据成功且为字符设备时为 `true`，元数据失败时为 `false` |

仅当两次查询均返回 `EBADF`（`fcntlErrno=9` 且 `statErrno=9`）时，探针将描述符标记为“在这两次观察时关闭”。查询不是原子操作；结果不一致、其它错误、fd 仍开放或可能已复用时均不能确认原 TUN 释放。即使元数据可读且前后相同，也不能证明 fd 持续指向同一资源；元数据不同同样不能证明原资源的关闭过程。必须结合 connection 生命周期与系统侧观察，不以 `device` / `inode` 建立连续身份假设。

## 观察与验收

Go 观察实际回调序列、计算校验值、工作数量、GC/内存统计、停止后的静默及再次启动；进程级线程/RSS 仅作外部旁证，Go runtime 保留线程不直接等于会话泄漏。VPN 观察授权、生命周期、系统服务/TUN 状态与清理结果，日志按实验包过滤并脱敏。

构建和设备结果记录在所属任务及设备证据中；此接口约定本身不代表实现或真机验收通过。
