# API26 VPN 与 Go 会话组合验证

## 环境与受检产物

| 字段 | 内容 |
| --- | --- |
| 任务 / 日期 | [M1-001](../tasks/M1-001-vpn-spike.md)、[M1-002](../tasks/M1-002-native-core-spike.md)；2026-09-26，Asia/Shanghai |
| 执行 / 审查 | 平台与内核验证执行者；独立技术审查 |
| 设备 | 实体手机；商业 HarmonyOS `7.0.0.109(SP6C00E105R3P3)`，API26 Release，`arm64-v8a` |
| 构建 | DevEco CLI 1.3.0-stable；DevEco 26.0.0.821；Native SDK 26.0.0.105；显式 `go` 模式，固定 OHOS Go 1.26.7 候选 |
| 应用 / 签名 | `com.example.proxypane.vpnspike`，1.0.0 / 1000000；实际 HAP profile 为 `debug`，SDK `hap-sign-tool verify-app` exit 0 |
| 源码 | `42d30f3136ead511fc29b921ad93779308adfb63` 加本次会话探针改动；构建输入摘要见下 |
| 网络范围 | 仅配置实验包的 `trustedApplications`、`192.0.2.2/32` 地址及 `192.0.2.1/32` 路由；不配置默认路由或 DNS，不生成业务流量，不接入 sing-box |
| 观察 | 实际 ArkUI 字段、同进程 Native fd 查询、设备 `ifconfig -a`、`/proc/net/route` 与进程列表；原始设备和签名输出不入库 |

宿主输入清单包含 `spikes/harmony-vpn/` 下43个受检文件，排除 Markdown、忽略的构建/工具目录和注入的 Go 产物。每行按宿主相对路径排序，格式为 `<SHA256>  <相对路径>\n`，完整 UTF-8 清单 SHA-256 为 `1c342d6857d47b40d6fec69656f949458df5c5a9d6be938d477092553cf33be8`。源码的空签名配置在私有构建副本中注入调试配置；签名材料不属于该源码清单。设备测试后逐项核对运行和构建输入未变，说明文档修改不改变受检二进制。

| 产物 | 字节数 | SHA-256 |
| --- | --- | --- |
| `entry/build/default/outputs/default/entry-default-signed.hap` | 3229852 | `3d2333f7be9b3fe81a5a5fd0bfe93def19a4937ce556452dfaf4eeea9e8078fd` |
| HAP 内 `libs/arm64-v8a/libnativeprobe.so` | 122520 | `875d25bddd5619d30568f6548c2629f12050b88417b4bcb555a8af61c7fcecbd` |
| HAP 内 `libs/arm64-v8a/libppgoprobe.so` | 1527128 | `69f4e33331c63309f5e8689af552360b685b5381074524259bc52e7f3b5dcf28` |

注入前 Go 库/头文件摘要与[既有异步会话证据](2026-09-22-go-sessions.md#源码与构建)一致，本轮未修改 Go runtime 或会话实现。包内库经过 SDK 处理，摘要与源库分别记录。相同输入另建 `native-only` 产物，构建及 HAP 库清单检查为 `PASS`，本轮没有以该产物重复装机。

## VPN 启停与 fd 观察

本轮使用已授权状态，不等待授权回调作为启动成功条件。UI 和 Extension 在同一 HAP 的 `filesDir` 中交换有界、带版本/epoch/序列与短租约的实验命令和快照；跨进程通信实际完成，UI 与 Extension 的 PID 不同。此文件通道只服务实验，不能作为 [M1-004](../tasks/M1-004-ipc-spike.md) 的正式 IPC 验收。

早期 `FileIO.statSync(TUN fd)` 返回 `13900012`，Native `fstat` 在有效 TUN fd 上也返回 `EACCES=13`；权限错误无法证明 fd 关闭。最终探针分别调用只读 `fcntl(F_GETFD)` 与 `fstat`，保留两次结果，仅两者均为 `EBADF=9` 时确认观测时号码已关闭。SDK 依据为 API26 Native 的 `sysroot/usr/include/fcntl.h`、`sys/stat.h`、`aarch64-linux-ohos/bits/fcntl.h` 及 `asm-generic/errno-base.h`，2026-09-26 核验。两次查询非原子，任何不一致或未知结果均不放行重启；元数据不是 TUN 实例的唯一身份。

| 实验 | 实际观察 | 结果 |
| --- | --- | --- |
| 连续20次正常启动 | 每次 `created`、`hasTun=true`，`F_GETFD=0`、`fstat errno=13`；外部观察 `vpn-tun` 存在且 UP | `PASS`，仅证明本探针建立 TUN |
| 对应20次停止 | 每次 `destroy` resolve 后 `fcntl errno=9`、`fstat errno=9`；再执行 Extension stop，UI `attempt=none`、`hasTun=false`；外部观察 TUN 消失 | `PASS`，没有手动 close 或 dup 原 fd |
| 进程观察 | 20个正常会话分别观察到不同的 Extension PID，均不同于存活 UI PID；不归档 PID 数值 | `PASS`，不推导强杀时的连带终止语义 |
| 两次“请求后立即取消” | 同 epoch 的终态为 `Late start rejected; no connection created`；启动 Promise 返回后正常停止 Extension，外部无残留 TUN | `PASS`，限已授权条件，未覆盖授权弹窗中的迟到同意 |
| 活动会话离开探针页 | 页面停止意图后 TUN 消失；回到 VPN 页 `attempt=none`，没有自动启动 | `PASS`，是探针的约定，不是正式产品页面退出策略 |

设备的 `ip` 命令不可用；`/proc/net/route` 未展示本实验的策略路由。上述“仅实验路由”是受检配置，不是完整策略路由或真实出口行为的结论。没有发送受控流量，未验证路由覆盖、DNS、IPv6、`protect` 或 `protectProcessNet`。

2026-09-22 的一次首次授权尝试曾出现 observer `allowed`、start Promise resolve，但没有收到有效 Extension 快照，原因未定位。本日已授权路径可重复运行，不能据此关闭首次授权问题。首次拒绝、弹窗期间取消/迟到同意、设置撤销授权以及错误注入仍为 `NOT RUN`。

## Go 与原有入口回归

同一签名 HAP 在上述 VPN 实验停止后，执行一组10轮 Go 短会话。实验方法及两条独立回调链路见[既有证据](2026-09-22-go-sessions.md#场景与验收)。

| 观察项 | 实际结果 |
| --- | --- |
| 完成 / 回调 | `10/10`，89次 ArkTS 回调；sessionId 1–10 |
| 序列 / checksum / 停止后新增 | `0 / 0 / 0` |
| busy / stale / 重复停止 | 精确预期拒绝 `10 / 9`；重复停止相同结果10次 |
| 清理 / 未预期异常 | `0 / 0`；故意回调异常1次，最后会话 `callbackErrors=1` 后仍完成停止 |
| 每轮停止快照 | `activeWorkers=0`、`callbackQueueReleased=true`、`reverseErrors=0`；`produced=delivered+dropped` |
| GC / 最后一轮分配 | `numGC 0→8`；最后一轮 `allocatedBytes=65536`、`totalAllocDeltaBytes=66488`、`heapAllocBytes=558896` |
| 最后一次独立读取 | 与停止结果相同；每轮80 ms静默观察通过 |

Go 生产线程直接进入 C++ 的反向回调与 channel→Native 消费线程→TSFN 路径均有实际结果；取消竞争允许反向回调数比已入 channel 的事件数多1。本轮结果为 `PASS`，不据小规模分配和短观察窗口宣称长期稳定或无内存泄漏。

随后原有 C++ 调用返回42，Go 标量/拒绝10项检查全部通过。最终仅停止实验应用，进程列表中实验包进程数为0，外部 TUN 不存在；安装保留。强制停止进程只证明退出后的系统状态，不作为 Go 环境清理 hook 的验收。

## 复现与审查边界

从仓库根按[宿主说明](../../spikes/harmony-vpn/README.md)构建。签名仅注入私有副本，包验证后执行 `devecocli run --skip-build --module entry`。在唯一目标设备上，依次使用 `tab-vpn-session`、`vpn-start`、`vpn-stop`、`vpn-cancel-start`，每次点击后用 `devecocli ui layout --format json` 重新读取结果并独立核对系统接口；Go 使用 `tab-go-session` 与 `goLifecycleRun`。更换设备或多个设备连接时必须明确目标，不能复用此记录作为新设备的结果。

独立技术审查覆盖跨线程所有权、Go 停止与 TSFN finalize、取消后的迟到启动、文件租约单写者及未知清理阻止重启；发现的停止失败不可重试、回调异常后无法回收、过早允许新会话等问题已修正并复核。fd v2 解析器另经独立54项正负例检查，包括25种 errno 组合。这些静态/宿主检查不代替上表真机观察。

本次没有验证真实内核流量、TUN 读写/副本所有权、出口保护、通知、竞争 VPN、切网/后台、进程非对称终止、正式 IPC，以及 Go 的长期压力、多环境、TSFN 队列满和环境销毁。M1-001、M1-002 与 M1 整体仍未达到全部验收条件。
