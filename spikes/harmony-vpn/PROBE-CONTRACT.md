# M1 会话探针边界

本约定适用于 [M1-001](../../docs/tasks/M1-001-vpn-spike.md)、[M1-002](../../docs/tasks/M1-002-native-core-spike.md) 和 [M1-004](../../docs/tasks/M1-004-ipc-spike.md) 的实验宿主。正式应用的接口与控制协议见[架构](../../docs/architecture.md)。

## 独立会话与入口

- VPN 探针由 ArkTS 的 Extension 与控制组件管理。TUN 本地回送由同进程 Native 实验线程读写。`go` 模式的独立回调实验不接收 TUN，只有 `singbox` 模式能启动真实内核。
- 标量、VPN 和 Go 会话各有独立实验页。离开 `GoLifecyclePanel` 时请求停止 Go 会话。离开 `VpnProbePanel` 时解除观察，仅非控制模式取消当前文件租约尝试。页面消失不能证明系统服务已停止。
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

- VPN Extension 拥有 VPN connection 与 TUN 原始 fd。它在同一进程把 fd 借给本地回送器或 sing-box 适配层，读写方各自管理副本。Extension 等待停止完成后调用 `connection.destroy()`，不单独 `close` 原 fd。控制页面不跨进程传递 fd 整数。
- 基础 UDP 回送使用地址 `192.0.2.2/32`、目的路由 `192.0.2.1/32`、仅包含实验包的 `trustedApplications`，MTU 1400、仅 IPv4、`isBlocking: false`，不设置默认路由或 DNS。实际路由隔离仍需设备观察。
- [文件通道](entry/src/main/ets/vpn/ProbeChannel.ets)在同模块 `filesDir` 下保存命令和快照，不传递凭据或 fd。每个文件只有一个写入者，先写临时文件再替换，单文件上限为 3 KiB。读取时校验版本、`epoch`、序列和时间。旧 `epoch`、倒退序列及过期快照不能表示当前状态，持久化快照不能证明会话存活。
- 文件租约有效期为 2 秒，UI 每 250 ms 续租。停止意图不可被后续 `start` 覆盖。普通模式在租约过期或取消后清理资源，迟到的创建结果也须清理。[控制模式](#控制-ipc控制模式)建立后，VPN 生命周期与 UI 租约分离。
- 授权观察器由 UI 控制器配对注册/取消；已授权启动不能依赖再次出现授权回调。授权结果、Extension 启动 Promise、TUN 创建、connection destroy 与平台停止分别记录。清理无法确认时保留 `cleanup-unconfirmed` / `UNKNOWN`，平台停止 Promise 成功不能替代 fd 和系统观察。

## 受控 TUN 本地 UDP 回送

本实验在 `native-only` 和 `go` 模式均可用，只验证应用 UDP socket → 系统 TUN → Native 读写 → 原 socket 的本地路径，不访问外部 UDP 服务，不使用 Go、sing-box 或出口保护。四个 Node-API 入口如下；所有 fd/sessionId 均校验为有限 int32 整数，marker 必须为36字符的小写 UUID 格式：

| 入口 | 调用方与结果 |
| --- | --- |
| `tunEchoStart(borrowedFd, marker): number` | Extension 传本进程的非负 TUN fd 和本次 epoch，返回正 sessionId；原 fd 所有权不转移 |
| `tunEchoSnapshot(sessionId): string` | Extension 获取该会话的有界 JSON 观察；旧 ID 或未知会话被拒绝 |
| `tunEchoStop(sessionId): Promise<string>` | 先取消并唤醒读写线程，再由 Native async work 执行 join/关闭并返回快照 |
| `tunEchoSend(marker): Promise<string>` | UI 进程的 Native async work 发送一次固定 UDP 报文、等待精确回复并关闭自有 socket |

`Session::Start` 只读检查借用 fd 已有 `O_NONBLOCK`，否则拒绝；用 `F_DUPFD_CLOEXEC` 创建副本，不对原 fd 或副本执行 `F_SETFL`，避免修改共享的文件状态标志。Native 拥有副本、工作线程及非阻塞 `eventfd` 唤醒资源；原 fd 始终由 Extension 的 connection 生命周期管理。读写线程以100 ms为最大 poll 片段、15秒为单次会话截止时间，超时记录失败并退出读写；线程退出不代表副本已关闭，仍须 stop 完成清理。

回送器只接受目的 `192.0.2.1:39079`、payload 等于本次 marker 的 IPv4 UDP 报文，并检查固定长度、无 IP options/分片、有效 IP 与非零 UDP 校验和；其它报文计入拒绝且不转发。回复交换源/目的地址和端口、重算校验和后写回同一 TUN。UI 只在当前 epoch 的新鲜 `created` 快照表明 reader 正在运行时允许发送；发送器有3秒截止时间，核对回复来源地址、端口、长度及 marker，并关闭自己创建的 socket。它不调用 protect，因为该流量就是要进入受控 TUN。

停止入口在分配 Promise/工作项前先执行 `Cancel`；`Cancel` 只设置取消标志并写唤醒 fd，不执行 join 或 close。正常停止由 Native 工作线程 join 后关闭副本与唤醒 fd，关闭失败保留诊断且不按同一数字重试。Extension 必须收到有效快照并确认 `activeWorkers=0`、`duplicateClosed=true`、`wakeClosed=true`，才继续观察原 fd、调用 platform destroy、再观察原 fd；读写错误与资源释放结论分开记录。停止交付或资源状态不确定时不能声称清理成功或直接重启；环境退出的兜底不替代正常停止及进程终止实验。

回送快照为 JSON v1，恰有9字段：`version`、`state`、`readPackets`、`writePackets`、`rejectedPackets`、`activeWorkers`、`duplicateClosed`、`wakeClosed`、`error`。状态为 `running/stopping/stopped/failed`，计数须为非负安全整数，`activeWorkers` 不大于1，且 `writePackets + rejectedPackets <= readPackets`。发送结果为 JSON v1，恰有5字段：`version`、`sent`、`received`、`closed`、`error`。两种入口结果均限制512字符，错误限制120字符，并由 ArkTS 校验。只有实际 `sent/received/closed` 全为 true 且无错误时，UI 才显示单次 `UDP exact reply PASS`；它不表示 TUN、平台会话或全部资源已释放。

## 受控 IPv4 TCP 保护对照

启动 UI 时以 `aa start ... --ps probeEndpoint <IPv4>:<端口>` 注入一次性端点；UI 与 Extension 均只接受单播 IPv4（排除 0/8、回环、链路本地、组播/保留及 `192.0.2.0/24`）和1024–65535端口（另允许 443，以便用不回显的公网 HTTPS 服务器只判定能否连上），非法值不创建连接。配置端点后，VPN 额外加入该地址 `/32` 路由，TUN 读线程以 `tunEchoStart(fd, marker, watchPort)` 统计发往该端口（任意地址）的 IPv4 TCP 包及至多8个源端口，经 `tunEchoWatch(id)` 读取；这些包计入拒绝，不应答、不转发。

| 入口 | 调用方与结果 |
| --- | --- |
| `tcpProbePrepare(address, port, marker): number` | 创建非阻塞、close-on-exec、未连接的 IPv4 TCP socket，由 Native 拥有；同时最多4个 |
| `tcpProbeDescriptor(id): number` | 只把描述符号借给同进程 `connection.protect()`；运行开始后不可再取 |
| `tcpProbeSettle(id, outcome)` | 恰一次：`protected`、`unprotected` 或 `rejected` |
| `tcpProbeBind(id, interfaceName, method)` | 实验：结算前把未连接的 socket 以 `SO_BINDTODEVICE`（`device`）、`SO_BINDTOIFINDEX`（`index`）或绑定到该接口的 IPv4 地址（`address`）绑定，返回 `ok`、`errno=<n>`、`no-interface`、`no-address` 或 `unsupported` |
| `udpBoundQuery(address, port, name, interfaceName, method)` | 实验：未保护的 IPv4 UDP DNS 查询（组播地址时为 mDNS），先按 `none`/`device`/`index`/`address` 绑定，1.5 秒等待回复；JSON v1：`bind`、`sent`、`received`、`localPort`、`closed`、`error` |
| `tcpProbeRun(id): Promise<string>` | 仅 `protected`/`unprotected` 连接、发送标识并核对精确回显（3秒截止）；`rejected` 或未结算直接关闭，connect 计数为0。结果 JSON v1 恰9字段 |
| `tcpProbeUnusedFd(): number` | 观测时未打开的描述符号（1000–4095），供无效描述符对照 |

Extension 在创建 VPN 后先执行 B/BI（未保护，分别以 `SO_BINDTODEVICE` 与 `SO_BINDTOIFINDEX` 绑定到 `wlan0` 后连接端点，绑定失败则结算为 rejected；[接口绑定证据](../../docs/evidence/2026-10-13-bind-escape.md)），启动参数 `--ps probeBindExperiment 1` 时另把 `224.0.0.251/32` 路由进 TUN，继续执行 BA（TCP 只绑定地址）、BN（绑定不存在的接口）、UN/UD/UI/UA（UDP DNS 未绑定与三种绑定）与 MN/MD（mDNS 未绑定与按名称绑定），并跳过 X、N、T 以留在 15 秒 TUN 窗口内；TUN 观察另统计目的端口 53/5353 的 UDP 包及源端口（JSON 增加 `udp`、`udpSourcePorts`）。之后再顺序执行 X（未保护到 `192.0.2.1`）、U（未保护到端点）、N（`protect(-1)` 与未打开描述符，随后 rejected）、P（`protect` resolve 后才 protected），最后读取 TUN 观察；UI 的 `tcp-ui-control` 执行未保护的 UI-U/UI-X。N 之后另以 T 记录对非 socket 描述符（本 Extension 的 TUN fd）调用 `protect` 的平台返回；停止时在 `destroy` 之后以 D 对已销毁的 connection 调用 `protect`，记录平台返回。T、D 只记录结果，D 的 socket 一律结算为 `rejected`，不连接。Promise 结果只作记录；出口由端点日志、物理网卡抓包与 TUN 源端口捕获判定。停止时 Extension 先等待 TCP 序列结束再停止读线程和 destroy。局域网目的地址不受 VPN 路由约束，见 [TCP 保护证据](../../docs/evidence/2026-09-29-tcp-protect.md)。

## sing-box 会话（`singbox` 模式）

按[探针构建步骤](README.md#构建)打包包含 [Go 会话包装](../../native/cores/sing-box/adapter/main.go)的 `libppsingbox.so`。脚本校验 ELF、SONAME 与探针所需的 `PpBox*` 头文件声明，并移除其他模式输入。

指定 TCP 端点或注入代理出站后，[`ProbeVpnAbility.createTun`](entry/src/main/ets/vpn/ProbeVpnAbility.ets) 用 `172.19.0.1/30` 创建 VPN，加入 `192.0.2.1/32`、`172.19.0.0/30` 和实验所需的目的路由。`startBox` 将平台原 fd、sing-box 配置、`filesDir` 和保护回调传给 `boxStart`。

探针的 [Native 桥接](entry/src/main/cpp/singbox_session.cpp)将配置对象放入 `options`，另设 `policy.mode` 为 `rule`，再把完整请求交给 [`pp-box-9` 适配层](../../native/cores/sing-box/adapter/routing.go)。策略生效后，[`openHarmonyTun`](../../native/cores/sing-box/adapter/harmony_tun.go) 复制原 fd 并设为非阻塞。`harmonyTun` 持有副本，入站关闭时通过内嵌的 `os.File` 关闭副本。

| 入口 | 调用方与结果 |
| --- | --- |
| `boxStart(fd, config, workDir, onProtect): Promise<string>` | `config` 为最多 16 KiB 的 UTF-8 配置 JSON。Native 工作线程包装请求并执行 `PpBoxStart`，结果为 `{version, started, error}` |
| `onProtect(requestId, fd)` → `boxProtectSettled(requestId, code)` | Go 拨号在 connect 前经线程安全函数请求保护，最多等待 5 秒。超时、拒绝或停止中均使拨号失败。迟到回执返回 `false` 并计数 |
| `boxStop(): Promise<string>` | 拒绝新保护请求并唤醒等待中的拨号，再执行 `PpBoxClose`。即使启动失败也须调用。结果为 `{version, closed, error}`，确认关闭后才销毁平台 VPN |
| `boxSnapshot(): string` | 状态、Go 侧保护计数和 `tunOpened`，以及 Native 请求、成功、拒绝、超时、迟到和副本计数 |

逐 socket 保护时，桥接用 `F_DUPFD_CLOEXEC` 复制拨号 fd，持有副本并交给 ArkTS 调用 `connection.protect(fd)`。ArkTS 回执 0 或错误码后桥接才关闭已交付的副本，迟到回执也会触发关闭。若拨号在交付前已放弃，桥接直接关闭副本并计入 `expired`。快照中的 `dupsOpen` 表示桥接仍持有的保护副本数。

快照中的 `tunNameQueried` 和 `tunNameMatched` 对应 [`PpBoxMetric`](../../native/cores/sing-box/adapter/main.go) 的保留项 3 和 4，均恒为 0。适配器使用固定名称 `vpn-tun`，这两个字段无法验证接口名。

探针通过 `PlatformLogWriter` 和 `LogFromGo` 将内核日志写入 HiLog，标签为 `SingBox`。普通模式的会话定时器为 45 秒，控制模式为 180 秒。

在逐 socket 保护实验中，`probeProtectFault` 可注入 `reject`（立即回执 -99）、`timeout`（不回执）或 `late`（7 秒后回执成功）。注入 `timeout` 时，拨号等待 5 秒后失败，已交付的保护副本仍计入 `dupsOpen`，直到进程退出才由系统回收。注入 `late` 时，桥接收到迟到的保护回执后关闭副本，已超时的拨号仍然失败。

套接字启动时通过 `start.fault` 传入故障类型，还可选 `stall`（阻塞 ArkTS 线程 6 秒后对副本调用 `protect`）或 `skip`（跳过 `protect` 并回执成功，观察拨号是否回流 TUN）。

代理模式：`aa start ... --ps probeOutbound <base64 JSON>` 注入一个标签为 `proxy` 的 `vless`/`shadowsocks` 出站（拒绝 `detour` 与绑定选项；内容不记录、不持久化）。此时 VPN 另加 `1.1.1.1/32`、`1.0.0.1/32` 路由，规则把 `1.1.1.1:80` 交给 `proxy`、`1.0.0.1:80` 交给 `direct`。UI 的 `http-ui-trace` 调用 `httpProbeGet(address, 80, 'cp.cloudflare.com', '/cdn-cgi/trace')`（5 秒上限，只返回 `connected/bytes/status/ip/closed/error`，不返回正文；该 Host 以纯 HTTP 返回 200 与客户端公网地址 `ip`，用于判断由哪个底层网络承载）。`httpProbeGet` 接受 IPv4 或 IPv6 字面量。IPv6 实验：套接字启动模式的 `start` 可带 `ipv6`（启动参数 `probeIpv6`）：`off` 为仅 IPv4 的 VPN；`route` 加入 TUN 地址 `fdfe:dcba:9876::1/126` 并把 `2606:4700:4700::1001/128` 路由进 VPN、由 sing-box 交给 direct；`block` 加入同一地址并路由 `::/0`，sing-box 拒绝全部 IPv6。IPv6 路由的网关为 `fe80::`：以 `::` 为网关时内核拒绝该路由（系统日志 `SendNetlinkMsgToKernel Error ret = -22`），平台不向应用报告。`start` 另可带 `variant`（启动参数 `probeVariant`）只改变一项 `VpnConfig`：`blocking`（`isBlocking: true`）、`internal`（`isInternal: true`）、`gua`（TUN 地址改为 `2001:db8:9876::1/64`）、`nodefault`（`::/0` 不设 `isDefaultRoute`）。UI 的 `http-ui-trace6` 依次请求被路由的 `2606:4700:4700::1001` 与从不路由的 `2606:4700:4700::1111`。Extension 在 `create` 后以 hilog 标签 `VpnNet` 记录提交的地址与路由，以及系统对各网络报告的接口、地址与路由（需 `ohos.permission.GET_NETWORK_INFO`）。实测条件与限制见 [direct 数据路径证据](../../docs/evidence/2026-09-29-singbox-direct.md)。

保护覆盖（测试专用，需同时注入端点与出站）：`--ps probeCoverage 1` 加入远程 rule-set（`http://<端点>/rs.json`，被一条 reject 规则引用，下载失败即启动失败）、`urltest` 组（`proxy`、`direct`，探测 `http://<端点>/generate_204`）与 DoH 服务器 `223.5.5.5`（`final` 及 `default_domain_resolver`），并删去端点的放行规则；VPN 另加 `223.5.5.5/32` 路由，未保护的 sing-box socket 会回流进 TUN 并被拒绝。`--ps probeProtectMode process|process-early` 改为在 `create` 后/前调用一次 `protectProcessNet`，保护回调只回执 0 而不调用 `protect`，仅供对照。端点见 [`tests/coverage_endpoint.py`](tests/coverage_endpoint.py)，结果见 [保护覆盖证据](../../docs/evidence/2026-10-08-protect-coverage.md)。

## 控制 IPC（控制模式）

探针沿用 [ADR 0007](../../docs/decisions/0007-control-channel-v2.md) 的 v2 协议，使用换行分隔的 JSON。[探针协议](entry/src/main/ets/vpn/ControlProtocol.ets)仍声明 `MAX_REQUEST_BYTES = 16 * 1024`，但收发路径未使用该常量。实际帧上限由[共用引擎](#native-服务端)执行。[正式应用协议](../../modules/contract/ControlProtocol.ts)的 `parseRequest` 还按相同上限检查 UTF-8 字节数。

[`NativeControlServer`](entry/src/main/ets/vpn/NativeControlServer.ets) 校验 `hello` 的 `rev`（`proxypane-control-2`），匹配时返回 `epoch`、`serverPid` 和 `peerPid`，不匹配时回复 `revision mismatch` 并关闭连接。其他请求须携带当前 `epoch`。旧值收到 `stale epoch`，格式无效或方法未知时回复错误并关闭连接。

[`ControlClient`](entry/src/main/ets/vpn/ControlClient.ets) 的请求截止时间为 3 秒。超时或断链后需重新同步，不能据此判定服务死亡。`connectWithRetry` 的重试间隔至少为 500 ms。

测试命令包括 `kill`（回复后 SIGKILL 服务进程）、`slow-snapshot`（截止后才回复）、`stress-start` 和 `stress-stop`（每秒约 200 个 `tick` 事件）。UI 可调用 `killSelf()` 终止自身，或用 `stuckClientOpen(path, line)` 和 `stuckClientClose()` 模拟只写不读的慢消费者。

控制模式支持两种启动方式。

- **Want 引导（`probeControl=1` 且 `probeEpoch` 有效）**　沿用文件租约启动。未指定 TCP 端点或使用 `singbox` 模式时，Extension 创建 VPN 后在 `filesDir/vpn-control.sock` 提供控制。如需启动 sing-box，须先确认内核启动成功。其他模式指定 TCP 端点时走回送实验路径，不开放控制套接字。
- **套接字启动（`probeControl=idle`，或 Want 不带有效 `probeEpoch`）**　Extension 生成自己的 `epoch`，先开放控制端点，收到 `start` 后才创建 VPN。请求包含 `op` 和可选的 `outbound`、`fault`、`ipv6`、`variant`。若在 `probeIdleMs`（1000–300000，默认 10000）内未收到启动请求，Extension 进入 `stopped` 并调用 `vpnExtension.stopVpnExtensionAbility` 结束自身。同一 `op` 重复启动时返回该会话状态，其他 `op` 收到 `busy`。重复停止时回复 `already stopping`。

控制模式下，离开页面时 [`ProbeController.detach`](entry/src/main/ets/vpn/ProbeController.ets) 解除页面监听和授权观察，不关闭 IPC 客户端。显式调用 `controlDisconnect()` 可断开控制连接，VPN 继续运行。

若 `startVpnExtensionAbility` 尚未返回结果时测试计时器 `probeCancelAfterMs` 到期，UI 放弃本次尝试。此后即使授权通过，UI 也不连接、不发送 `start`。UI 入口包括 `vpn-socket-start`（带 `probeControl=idle`）、`vpn-socket-start-bare`（不带任何 Want 参数，模拟首次授权后的系统启动）、`vpn-socket-stop`（经通道停止、等待终态后停止 Extension）和 `vpn-idle-probe`（只启动不发送 `start`）。

### Native 服务端

探针和正式应用共用 [Native 控制引擎](../../native/bridge/control/control_server_engine.h)。请求帧上限为 48 KiB，响应帧上限为 256 KiB，均不计末尾换行符。最多同时连接 4 个客户端，每条连接待发数据最多 1 MiB，主动关闭时最多等待 1 秒发完。

[`controlServerStart(path, ownUid, onEvent)`](../../native/bridge/control/control_server.cpp) 启动单工作线程。事件 `accepted/frame/closed/rejected` 经非阻塞线程安全函数送达 ArkTS，队列容量为 256。`controlServerSend(client, frame)` 和 `controlServerClose(client, reason)` 只使用客户端 ID，fd 由工作线程持有并关闭。`controlServerStop()` 等待工作线程关闭全部连接并退出，再删除端点并返回最终统计。

[引擎](../../native/bridge/control/control_server_engine.cpp)在单个客户端已交给 ArkTS 的待处理请求达到 8 帧时暂停读取该连接。N-API 层在回调返回后确认处理完成。`accepted` 或 `frame` 事件无法入队时关闭该连接（`event queue full`）。对端挂起或出错时直接移除。

探针的 `subscribe` 在同一 ArkTS 回合登记订阅并返回带 `seq` 的初始快照。后续事件帧（`id 0`、`ev`、`seq`、`ts`）的 `seq` 连续递增。发送被拒的订阅者被移除并由引擎关闭。ArkTS `LocalSocketServer` 路径已移除（忙循环缺陷见[控制 IPC 证据](../../docs/evidence/2026-09-30-control-ipc.md)）。探针页的完整状态同时写入 HiLog 标签 `VpnStatus`，便于在小屏设备上脚本化观察。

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

Go 观察实际回调序列、计算校验值、工作数量、GC/内存统计、停止后的静默及再次启动；进程级线程/RSS 仅作外部旁证，Go runtime 保留线程不直接等于会话泄漏。VPN 观察授权、生命周期、系统服务/TUN 状态与清理结果；本地回送还须对照发送结果、Native 读写/拒绝计数、停止后线程及副本关闭、原 fd 与系统接口状态。日志按实验包过滤并脱敏。主机替代 fd/poll 测试不证明目标 TUN 或目标 `eventfd` 的行为，单次本地 UDP 往返也不证明 TCP、外部出口保护或代理流量。

构建和设备结果记录在所属任务及设备证据中；此接口约定本身不代表实现或真机验收通过。

## 重复启停观察

`processStats(): string` 返回调用进程 `/proc/self` 的 `{version, fds, threads}`（不可读时为 -1；计数含读取时打开的目录描述符），仅供测试。UI 状态行以 `uiStats=` 携带 UI 进程读数；Extension 在 sing-box 启动完成与清理结束时以 hilog 标签 `VpnCycle` 记录 `running`/`cleaned` 及读数。外部 `hdc shell` 不能读取应用进程的 fd 目录，线程数与 RSS 可从外部读取。
