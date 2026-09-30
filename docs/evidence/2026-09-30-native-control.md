# Native 控制服务端证据

## 对象与范围

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `2026-09-30-native-control` / [M1-004](../tasks/M1-004-ipc-spike.md)；替代 [控制 IPC 证据](2026-09-30-control-ipc.md) 中的 ArkTS `LocalSocketServer` 服务端 |
| 时间 / 执行角色 | 2026-09-30，Asia/Shanghai；IPC 验证执行者 |
| 设备 / 系统 | 真机手机 SGT-AL00（Mate 80 Pro），USB 调试；商业 HarmonyOS `7.0.0.109(SP6C00E105R3P3)`，API26 / SDK `26.0.0.105` |
| 源码 | `f6cd634` 加本次 Native 控制服务端、桥接、ArkTS 协议层与探针界面改动（未提交）；已归档 |
| 构建 / 安装 | `native-only`、arm64-v8a、debug；私有签名副本位于已忽略的 `build/signed-probe/`，`devecocli signature generate` 取得含本机的调试签名后 HDC 覆盖安装 |
| 传输 | Extension 内 Native `AF_UNIX` 流式服务端（`control_server_engine`）：单工作线程以 `poll` 持有监听 fd、唤醒管道与全部连接；连接接受时以 `SO_PEERCRED` 核对 uid，帧为换行分隔且 ≤2048 字节，连接 ≤4，每连接待发 ≤64 KiB，服务端可在回复冲刷后自行关闭连接（1 秒上限）。UI 仍用 ArkTS `LocalSocket` 客户端 |
| 协议 | 与控制 IPC 证据相同（`hello`/epoch、`snapshot`、`stop`、旧 epoch 拒绝、无效帧回复后关闭）；由 ArkTS 协议层经 `controlServerSend/Close` 使用 Native 传输 |
| 观察方式 | 状态文本同时写入 hilog（标签 `VpnStatus`），脚本按控件 id 点击并读取日志；进程 CPU 以 `ps` 时间列采样 |
| 环境背景 | 实验前第三方 VPN 应用在手机上运行；产品负责人停止其 VPN 后 `vpn-tun` 消失，其进程仍驻留 |

| 对象 | 字节数 / SHA-256 |
| --- | --- |
| 可恢复源码 `source.tar` | `7e25ef403561ddf49833f021e7f02f7391f299e8d1cac63e886f925490491d85` |
| 实际安装 `entry-default-signed.hap` | 2127465 / `eee3843a4db2a6311b6ee3c59d6669b9147a30d54ecf9fea7c36ac37ae10baf6` |
| 对应 unsigned HAP | 2061534 / `95e82960e2022f4dc9f0cff602a3b035157ac76b511b75b00c499e35e899b3ed` |

原始日志、状态、脚本、崩溃基线与源码/HAP 保存在 `private-evidence/2026-09-30-native-control/`。

## 主机验证

`python3 spikes/harmony-vpn/tests/run_control_server_engine_tests.py` 以真实宿主 `AF_UNIX` 连接验证：内核身份、粘包/拆包重组、回复后服务端关闭（客户端先读到回复再读到 EOF）、超长帧错误后关闭、对端关闭、第 5 个连接被拒并关闭、不读取的客户端超出待发上限后被关闭、事件投递失败计数、停止关闭全部连接并删除端点、无描述符泄漏，以及 uid 不符的客户端在任何帧之前被拒。移除 uid 检查或长度检查的变体分别在对应断言失败。该测试首轮暴露关闭原因在客户端条目删除后被读取（引用悬空），已改为按值传递后通过。宿主结果不证明目标沙箱或调度行为。

## 实际观察

| 场景 | 实际观察 | 结果 |
| --- | --- | --- |
| 建链、身份、快照 | `hello` 返回 epoch、服务端与对端 pid；快照为 Extension 权威状态 | `PASS` |
| 旧 epoch | 被拒绝（`stale epoch`），连接保持，随后快照成功 | `PASS` |
| 仅断开通道与重连 | UI 关闭后 VPN 继续，重连取得同一会话 | `PASS` |
| 无效帧 | 回复错误后由 Native 服务端关闭（`serverClosed=1`、`ioErrors=0`）；随后重连成功；10 秒后 Extension CPU 仍为 0 | `PASS` |
| 服务端关闭后的 CPU（Native） | 回复后关闭、延迟 1 秒关闭各一次，其后 30 秒 Extension CPU 均保持 `00:00:00` | `PASS` |
| 服务端关闭后的 CPU（ArkTS 对照） | 同一手机以 `probeControl=arkts` 回复后关闭：30 秒内 406,958 次 `error` 事件，Extension CPU 0:54 | 平台缺陷在手机上同样复现 |
| UI 后台 20 秒 | `vpn-tun` 与两个进程持续存在；回到前台后快照为同一会话 | `PASS` |
| 经控制通道停止 | 回执 `stop accepted`；约 230 ms 后系统报告 VPN 断开；Native 服务端正常停止；Extension 以 code 0 退出 | `PASS` |
| 仅杀 Extension | 以 signal 9 退出，约 250 ms 后系统报告 VPN 断开；UI 存活并待同步，重连 `2301111 Connection refused` | `PASS` |
| 仅杀 UI | 以 signal 9 退出，约 43 ms 后系统报告 VPN 断开；Extension 的 `onDestroy` 正常停止 Native 服务端并以 code 0 退出 | 与平板观察一致 |
| 重新打开 | 无活动尝试、不自动启动；连接 `2301002 No such file or directory` | `PASS` |
| 崩溃与清理 | 崩溃报告无新增（最新仍为 2026-09-26 的旧记录）；结束后无 `vpn-tun`、无探针进程 | `PASS` |

## 结论与限制

- 总体结论：Native `AF_UNIX` 服务端在手机上承载与 ArkTS 版本相同的控制协议与生命周期语义，并允许服务端在违规、超限与身份拒绝时自行关闭连接而不引发平台忙循环；ArkTS `LocalSocketServer` 的缺陷在手机上同样复现。M1-004 首个控制传输改用“Native 服务端 + ArkTS `LocalSocket` 客户端”。
- 生命周期结论与平板一致：VPN 可在后台与 IPC 断开时持续，Extension 或 UI 进程死亡都会使系统停止 VPN。
- 本证据不证明：设备上不同 uid 的拒绝（仅主机验证）；快照+增量事件、去重、慢消费者与背压下停止请求时延；100 次重连；与 sing-box 数据路径的组合；长时间运行与系统回收。
