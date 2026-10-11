# 控制命令语义与重连证据

## 对象与范围

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `2026-10-09-control-semantics` / [M1-004](../tasks/M1-004-ipc-spike.md)（去重窗口、截止时间与超时语义、100 次重连） |
| 时间 / 执行角色 | 2026-10-09，Asia/Shanghai；IPC 验证执行者 |
| 设备 / 系统 | 真机平板 WEB-W00，商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)`，API26 |
| 会话形态 | 控制模式（Native `AF_UNIX` 服务端 + ArkTS `LocalSocket` 客户端）+ sing-box + VLESS 出站 |
| 源码 | `92eafba` 加协议去重、客户端结果簿记与测试控件（未提交）；已归档 |
| 协议改动（实验） | 请求携带客户端实例 id `cid`（重连不变）；服务端按 `cid:id` 在同一服务 epoch 内保留 30 秒且至多 64 条已执行结果：同 id 同方法重放原结果并标 `dup`、不再执行；同 id 异方法拒绝为 `request id conflict`、不执行；早于保留窗口的 id 回答 `outside dedup window; result unknown`。客户端每个请求 3 秒截止，超时记为结果未知并置 `needsResync`；迟到回复只计数、不作为结果；无对应请求的回复记为异常并置 `needsResync`。`slow-snapshot` 为故障注入，4.5 秒后才回复 |

| 对象 | 字节数 / SHA-256 |
| --- | --- |
| 可恢复源码 `source.tar` | 876544 / `dfe46c7fd14ecf39c098f4fbb0002d95f3f153a08e726bda2046fd7a6ec9a211` |
| 安装 `entry-default-signed.hap` | 43490826 / `f9488742b65c8ea86e7c8b6d8ff6ea606b1dc1f0a05550d866c2c511d1528bab` |

原始 hilog 与崩溃日志保存在 `private-evidence/2026-10-09-control-semantics/`。首轮因测试脚本读取到前一会话的残留日志行而结果不可判定，已重做并单独存放。

## 实际观察

### 命令语义（两次独立会话，结果一致）

| 阶段 | 实际观察 | 结果 |
| --- | --- | --- |
| 往返时延（无负载） | snapshot 30 次 p50 1 ms、最大 5–7 ms；hello 10 次最大 2–6 ms。此前负载下快照 3 ms、停止 8 ms（[事件证据](2026-09-30-control-events.md)） | 记录 |
| 超时与迟到回复 | `slow-snapshot` 在 3 秒截止时以“结果未知”拒绝；4.5 秒的迟到回复计为 `late=1`，未解析为结果；`needsResync=1`，随后快照成功后清除 | `PASS` |
| 同 id 异方法 | 先以 id X 执行 snapshot，再以 id X 发送 stop：回答 `request id conflict`，服务仍运行（随后快照成功） | `PASS`：冲突请求不执行 |
| 窗口边界 | 以 id Y 执行后再发 68 个请求，重发 id Y：回答 `outside dedup window; result unknown` | `PASS` |
| 重复 stop | 同一 id 发送两次：首次 `stop accepted`，第二次 `dup=1` 且结果相同；服务端计数 `stopExecuted=1`、`dupReplayed=1` | `PASS`：只执行一次 |
| 停止到终态 | stop 接受后 242 ms、225 ms 收到 `stopped` 状态事件；随后 Extension 结束，控制端点随之关闭 | 记录 |
| 客户端簿记 | `timeouts=1 late=1 unexpected=0` | 无对应请求的回复路径未被触发，未单独验证 |

### 100 次重连（同一服务端）

| 节奏 | 实际观察 | 结果 |
| --- | --- | --- |
| 每轮间隔 500 ms | 100/100 成功，单轮最长 31 ms，epoch 不变；服务端 accepted 101、closed 100；UI 线程数在 35–45 间波动 | `PASS` |
| 无间隔（3 个会话） | UI 线程数每轮 +1（36 → 106），直至 GC 后回落；第 68–82 轮起出现 `LocalSocket` 实例失效：服务端未收到其关闭，后续 hello/snapshot 超时，最终 4 个半失效连接占满服务端连接上限（4）而拒绝新连接 | 发现平台约束 |

UI 进程描述符数在两种节奏下均保持 61–63（关闭修复有效）。全部会话无新增崩溃。

## 结论与限制

- 命令语义：**`PASS`**——去重窗口、冲突拒绝、窗口过期“结果未知”、截止时间超时进入待同步、迟到回复不作为结果、重复停止只执行一次，均在设备上按设计生效。依据实测，请求/响应截止时间取 3 秒（无负载最大 7 ms、负载下 8 ms，留足 GC 与调度停顿余量）；停止到终态取 10 秒（实测约 0.24 秒，另包含 sing-box 关闭时释放等待中保护请求与平台 `destroy`），超时后保持待同步并提供平台停止路径。
- **平台约束：ArkTS `LocalSocket` 客户端实例在 `close()` 后仍占用一个线程直到 GC；快速重建（约每 70 ms 一次）在数十次后使新实例失效。** 正式客户端须复用单个连接，重连至少间隔约 500 ms 并退避；服务端连接上限须为半失效连接留出余量，或改用 Native 客户端（UI 进程已有 Native 能力）。100 次重连在 500 ms 间隔下通过。
- 本证据不证明：无对应请求的回复（未请求的停止确认）路径；跨 Extension 重启的去重（epoch 变化即重新开始，按设计不承诺）；高负载下的截止时间；`LocalSocket` 线程占用的确切机制与阈值；Native 客户端方案。
