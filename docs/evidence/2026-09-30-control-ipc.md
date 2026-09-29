# 控制 IPC 最小链路证据

## 对象与范围

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `2026-09-30-control-ipc` / [M1-004](../tasks/M1-004-ipc-spike.md)；平台生命周期观察同时关联 [M1-001](../tasks/M1-001-vpn-spike.md) |
| 时间 / 执行角色 | 2026-09-30，Asia/Shanghai；IPC 验证执行者 |
| 设备 / 系统 | 真机平板 WEB-W00；商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)`，API26 / SDK `26.0.0.105`；按[设备类型规则](../evidence-rules.md#记录格式)无需在手机重复 |
| 源码 | `e71b927` 加本次控制协议、服务端、客户端、`SO_PEERCRED` 读取与故障注入改动（未提交） |
| 构建 / 安装 | `native-only`、arm64-v8a、debug；私有副本调试签名、HDC 覆盖安装；启动参数 `aa start ... --ps probeControl 1` |
| 进程 | UI（entry）与 VPN Extension 为不同进程；PID 仅作本次观察编号 |
| 传输 | 应用私有 `LocalSocketServer`（Extension）与 `LocalSocket`（UI），端点为 Extension `filesDir` 下的 socket 文件；UI 与 Extension 使用各自 context 的同一路径 |
| 协议 | 换行分隔 JSON，单帧 ≤2048 字符，服务端连接 ≤4；`hello` 返回 `serviceEpoch`、服务端与对端 PID；`snapshot`、`stop` 必须携带当前 epoch；未知方法或无法解析的帧回复错误并关闭连接；客户端请求 3 秒截止，超时或断开一律视为“待同步” |
| 身份 | 服务端对接受的连接调用 `getSocketFd()`（API 23 起），由 Native 以 `getsockopt(SO_PEERCRED)` 读取内核记录的 pid/uid/gid，只接受与自身相同的应用 uid；不使用消息中的任何身份字段 |
| 生命周期 | 控制模式下 VPN 不再依赖 UI 文件租约，只在显式停止（控制通道或文件命令）或 180 秒上限时停止；页面离开只退订 |
| 故障注入 | 测试专用：控制请求 `kill` 与 UI 按钮使对应进程 `raise(SIGKILL)`，语义等同 `kill -9`（shell 对应用进程 `kill` 返回 `Operation not permitted`） |

| 对象（最终构建） | 字节数 / SHA-256 |
| --- | --- |
| 可恢复源码 `source-final.tar` | `7f1fc6b1b971916cbe43ae6a4d91952e2760c763a2774edef1396afd9f1ccff9` |
| 实际安装 `entry-default-signed.hap` | 43167768 / `efe5bb6accdc83c5fdcfd8de51c1ebe7aae543979cf3f6c91adbc3e6a762d7fb` |
| 对应 unsigned HAP | 42758820 / `df9ff35c90ddc33e1c4be6e678d2f48de7e99c997626ec04364d86a6da7e59d9` |

场景使用三个构建：A（`ada2fccd…`）为首轮；B（`7a166b98…`）修正服务端处理器竞态；C（最终，上表）仅在 B 上增加两个 SIGKILL 注入入口。A、B 的源码未单独归档，差异见下文。原始状态、hilog、崩溃基线与源码/HAP 保存在 `private-evidence/2026-09-30-control-ipc/`。

## 实际观察

| 场景 | 构建 | 实际观察 | 结果 |
| --- | --- | --- | --- |
| 1 建链、身份、快照 | A、B | Extension 监听；UI 连接后 `SO_PEERCRED` 给出对端 pid 等于 UI 进程、uid 等于应用 uid；`hello` 返回 epoch 与服务端 pid，`snapshot` 返回 Extension 权威状态 | `PASS` |
| 2 旧 epoch | A、B | 携带错误 epoch 的 `snapshot` 被拒绝（`stale epoch`），连接保持，随后正常请求成功 | `PASS` |
| 3 无效帧 | A、B | 未知方法帧得到错误回复后服务端关闭连接；客户端标记待同步 | `PASS`；伴随平台问题，见下 |
| 4 重连 | A | 无效帧后重连，`hello` 3 秒超时 | `FAIL`：服务端在异步取得 fd/身份后才注册 `message` 处理器，先到的 `hello` 丢失 |
| 4 重连（修正后） | B | 改为收到连接即同步注册处理器、身份核验前排队帧；客户端主动断开后重连、无效帧后重连均成功且 epoch 不变 | `PASS` |
| 5 UI 进入后台 20 秒 | B | 后台期间 `vpn-tun` 与两个进程持续存在；回到前台后 `snapshot` 返回同一 epoch 与服务端 pid | `PASS`：VPN 不再随 UI 后台停止 |
| 6 仅断开控制通道 | B | UI 关闭通道后 VPN 继续；重连取得同一会话 | `PASS` |
| 10 经控制通道停止 | B | 回执 `stop accepted`；约 190 ms 后系统报告 VPN 断开；Extension 完成清理（原 fd `EBADF`、无 `vpn-tun`）后以 code 0 退出 | `PASS`；回执与资源释放分别观察 |
| 7 仅杀 Extension | C | Extension 以 signal 9 退出；约 200 ms 后系统报告 VPN 断开、`vpn-tun` 消失；UI 存活，控制客户端收到关闭并标记待同步，文件快照显示 `STALE / not live`；重连得到 `2301111 Connection refused`（残留 socket 文件不被视为存活）；无自动重启 | `PASS` |
| 8 仅杀 UI（entry）进程 | C | UI 以 signal 9 退出；约 50 ms 后系统报告 VPN 断开；约 240 ms 后 Extension 以 code 0 退出（系统正常停止，`onDestroy` 执行并删除 socket 文件） | 行为已观察：UI 进程死亡连带停止 VPN 与 Extension，与官方指南“调用 startVpnExtensionAbility 的应用进程退出时停止 VPN”一致 |
| 9 重新打开应用 | C | 新 UI 进程显示无活动尝试、不自动启动；连接返回 `2301002 No such file or directory` | `PASS` |
| 身份拒绝（不同 uid 的客户端） | — | 无法在该设备构造其它 uid 访问应用私有端点的客户端 | `NOT RUN` |
| 崩溃与清理 | — | 崩溃报告无新增；结束后无 `vpn-tun`、无探针进程 | `PASS` |

**平台问题：服务端结束连接后的忙循环。** 场景 3 中服务端关闭连接后，`LocalSocketServer` 的 `error` 事件以 code `-1`、空消息高频触发。随后用构建 D（`0686dc02…`，在 C 上增加 4 种服务端关闭变体与计数，源码 `source-storm.tar` SHA-256 `7609fcd9…d8cf`）逐一在新会话中触发，其后 30 秒不重连，经文件快照读取计数（不新建连接）：

| 变体 | 开始时刻 | 30 秒错误数 | Extension CPU（约 30 秒） |
| --- | --- | --- | --- |
| A 回复后 `close()` | 关闭后 3 ms | 401,581 | 1:16 |
| B 直接 `close()` | 关闭后 5 ms | 459,718 | 1:16 |
| C 回复、1 秒后 `close()` | 恰在延迟关闭时 | 424,878 | 1:15 |
| D 回复后 Native `shutdown(SHUT_RDWR)`，不调用 ArkTS `close()` | 3 ms | 420,064 | 1:18 |
| E 对照：客户端主动关闭 | — | 0 | 0:01 |

均不会自行停止（约 13,000 次/秒）。F：A 之后 10 秒有新客户端连接时，`error` 事件停止，但 Extension CPU 继续增长（10 秒约 +10 s）；线程视图显示系统线程 `OS_NET_LSAccRD` 持续约 103% 单核，控制请求仍可正常应答。G：同一逻辑的构建（`557f9412…`）以测试开关跳过 `getSocketFd()`/`SO_PEERCRED`，A 与 B 在 30 秒内仍分别产生 391,091 与 446,402 次错误、CPU 1:18，与调用 `getSocketFd()` 的同构建对照（374,825 次）一致，因此与本项目的身份读取无关。开源 OpenHarmony `communication_netstack`（`1e8886fb`，2025-09）中，该线程即 `local_socket_exec.cpp` 的 epoll 接收循环（`OS_NET_LSAccRD`，`UNKNOW_ERROR = -1` 与观察到的错误码一致）：连接关闭路径先 `shutdown`/`close` 再对已关闭 fd 执行 `EPOLL_CTL_DEL`，且接收处理在找不到客户端时只回调错误、不从 epoll 移除该 fd。这与水平触发下的持续回调吻合，但商业版源码不可见，具体触发路径未证实。

结论：服务端以任何方式结束已接受的连接都会使平台 LocalSocketServer 进入忙循环，新连接只会掩盖事件、不停止循环；客户端关闭不受影响。先前“约 13 秒后停止”实为重连掩盖。

## 结论与限制

- 总体结论：应用私有 LocalSocket 在 API 26 上可承载 UI↔VPN Extension 的控制链路；对端身份可由内核 `SO_PEERCRED` 获得，不依赖消息字段；`hello`/epoch、权威快照、旧 epoch 拒绝、无效帧关闭、重连与停止回执在平板上通过。
- 关键生命周期事实：VPN 可在 UI 后台、页面离开和仅断开 IPC 时继续运行；但 **UI（entry）进程死亡会使系统停止 VPN 并结束 Extension**，Extension 单独死亡时系统也会停止 VPN。因此“UI 进程被杀后 VPN 继续运行”在当前平台不可实现，产品只能承诺在应用进程存活期间保持连接；系统回收后台 UI 进程的实际策略另需观察。
- 实现约束：服务端须同步注册连接处理器，身份核验前排队；**使用 ArkTS `LocalSocketServer` 时服务端不得结束已接受的连接**（包括超限、身份拒绝与协议违规路径），只能回复错误并停止处理、由客户端关闭，否则平台线程持续占用一个 CPU 核心。ADR 0004 “违规帧拒绝并关闭”在该传输上需改为此方式，或改用由应用自己管理的 Native `AF_UNIX` 服务端后重新验证。
- 本证据不证明：不同 uid 的身份拒绝；连续事件/增量同步、去重、背压、分帧拆包/粘包与超限压力；100 次重连；长时间后台与系统内存回收；与 sing-box 数据路径的组合；多个客户端并发；超时数值的合理性。
