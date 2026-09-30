# 控制 IPC 快照+事件与背压证据

## 对象与范围

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `2026-09-30-control-events` / [M1-004](../tasks/M1-004-ipc-spike.md)；基于 [Native 控制服务端](2026-09-30-native-control.md) |
| 时间 / 执行角色 | 2026-09-30，Asia/Shanghai；IPC 验证执行者 |
| 设备 / 系统 | 真机手机 SGT-AL00（Mate 80 Pro），USB 调试；商业 HarmonyOS `7.0.0.109(SP6C00E105R3P3)`，API26 |
| 源码 | `72405d4` 加本次订阅、事件、压测与慢消费者测试改动（未提交）；已归档 |
| 构建 / 安装 | 探针模式 `native-only`；私有签名副本 `build/signed-probe/`。该副本的增量构建残留了上一轮 `singbox` 模式的 `libppsingbox.so`，被打入安装包但未被加载：包内 `libnativeprobe.so` 的 `DT_NEEDED` 仅为 `libace_napi.z.so`、`libc++_shared.so`、`libc.so`，且该构建未编译 sing-box 入口。此后签名副本构建前须先 `clean` |
| 协议增量 | `subscribe` 在同一 ArkTS 回合内登记订阅并返回带 `seq` 的开局快照；事件帧为 `id 0`、`ev`（`state`/`tick`）、`seq`、服务端发送时刻 `ts`；VPN 阶段变化推送 `state` 事件。测试专用 `stress-start`/`stress-stop` 以约 200 事件/秒推送约 250 字节的 `tick`（30 秒上限） |
| 客户端检查 | 以开局 `seq` 为起点逐一核对 `seq` 连续性，统计缺口、重复、订阅前事件与基于 `ts` 的事件时延；所有请求记录往返时间 |
| 慢消费者 | UI 进程内测试专用 Native 客户端：连接端点、发送一次 `subscribe` 后从不读取 |

| 对象 | 字节数 / SHA-256 |
| --- | --- |
| 可恢复源码 `source.tar` | `9e20e84b85f556e91935d0bced9d260b426df27eadf3c4ded496a742932f9d91` |
| 实际安装 `entry-default-signed.hap` | 43374897 / `484c0fb285cc3d71a3e54f3a0c86757b50eb2f6c8b30fcb675b02d0aa146759b` |
| 对应 unsigned HAP | 42962605 / `f6da3672bce68273606696813d738f664c767ecc51c400003d9e4e81c63447a6` |

原始状态、hilog、脚本与源码/HAP 保存在 `private-evidence/2026-09-30-control-events/`。

## 实际观察

| 场景 | 实际观察 | 结果 |
| --- | --- | --- |
| E1 订阅后压测 5 秒 | 开局 `seq=1`；收到 977 个事件（约 195/秒），缺口 0、重复 0、订阅前事件 0；时延平均 1 ms、最大 11 ms；压测期间 Extension CPU 累计约 1 秒 | `PASS` |
| E2 压测进行中重新订阅 | 断开并重连后在事件流中订阅，开局 `seq=2872`，随后 581 个事件缺口 0、重复 0，即首个事件为 2873 | `PASS`：快照与事件之间无空隙 |
| E3 慢消费者 | 压测中接入不读取的客户端：约 2–3 秒后服务端以 `output overflow` 关闭它（`sendOverflow=1`、`subscriberDropped=1`，`ioErrors=0`、`eventsDropped=0`）；同期正常订阅者累计 2,839 个事件缺口 0；此时快照往返 3 ms；再接入第二个不读取的客户端时正常订阅者仍无缺口 | `PASS` |
| E4 压测+慢消费者下停止 | 停止请求往返 8 ms（`stop accepted`）；约 235 ms 后系统报告 VPN 断开；订阅者在通道关闭前收到 2 个 `state` 事件；Native 服务端正常停止，Extension 以 code 0 退出 | `PASS` |
| 崩溃与清理 | 崩溃报告无新增；结束后无 `vpn-tun`、无探针进程 | `PASS` |

## 结论与限制

- 总体结论：在该手机上，开局快照+增量事件无空隙、无重复；慢消费者超出每连接 64 KiB 待发上限后被服务端关闭且不影响其他订阅者；事件洪泛与慢消费者同时存在时，快照与停止请求的往返仍为个位毫秒。被关闭的订阅者须重连并以新快照重新同步。
- 本证据不证明：事件与控制分离连接的必要性（单连接已满足本次负载）；更高事件速率、更大帧或长时间运行；客户端侧积压（UI 事件线程繁忙时）；请求去重窗口与超时后的状态语义；100 次重连；与 sing-box 数据路径的组合；各命令截止时间的正式取值。
