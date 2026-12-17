# API26 Go 桥接修复与 VPN 最小回归

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 ID / 任务 | `2026-09-27-bridge-recovery`；[M1-002](../tasks/M1-002-native-core-spike.md)、[M1-001](../tasks/M1-001-vpn-spike.md) |
| 执行 / 时间 | 内核与平台验证执行者；2026-09-27，Asia/Singapore |
| 设备 / 系统 | 实体平板 `WEB-W00`；商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)`，API26，`arm64-v8a`；本次结果不能替代手机验收 |
| 开发工具 | DevEco Studio `26.0.0.821`、CLI `1.3.0-stable`；ETS、Native、toolchains SDK `26.0.0.105` / API26；OHOS clang `15.0.4` |
| 源码 | `45f5b44b121e2de59bf347af654ea477b6321c6b` 加未提交桥接修复及探针改动；55个输入文件的可恢复源码和清单已固定 |
| 应用 / 安装 | `com.example.proxypane.vpnspike`，1.0.0 / 1000000；显式 `go` 模式，SDK 构建、开发签名及真机安装通过 |
| 内核构建 | 最小 Go 探针，未接入 sing-box；固定 OHOS Go `957d11845bd3facef7ac2a1334bf77c40745ca4a`，bootstrap 后为 Go `1.26.7` |
| 网络 / 配置 | Go 会话实验不发网络请求，不需要代理节点、订阅或业务流量配置；网络能力未验收 |
| 进程与外部观察 | 实际 ArkUI 结果、实验应用进程及崩溃记录查询；完成会话正常停止后，最终强制停止实验应用 |

本证据对应的源码归档 `source.tar`、基线差异 `source.diff`、输入清单 `source-files.json`、签名产物和原始观察在验收时已归档。2026-12-17 清理了旧实验工程与二进制，保留原始观察，无法完整还原当时的签名包。归档和当时源码的55个文件已逐项对照清单，摘要全部匹配。清单原始 JSON 文件的 SHA-256 为 `5e8630392df27078ae968194ea6aefee2a267f101f6963ba19fea4b65835274d`，源码归档 SHA-256 为 `1bfb4f9cefed5a732bce6177168d18b21789dda630d55a276a8e7f794111844d`。签名仅注入私有构建副本，签名材料和设备连接信息不入库；留存规则见[开发流程](../workflow.md#验收记录与临时文件)。

| 受检产物 | 字节数 | SHA-256 |
| --- | --- | --- |
| `entry-default-signed.hap` | 3245148 | `b26fbc034f3bccffbd91f3e73d770d3c969bc3417524075d2b3e91318f87b39b` |
| HAP 内 `libs/arm64-v8a/libnativeprobe.so` | 124368 | `f5642141ad6a77291f88413104d93d361dc0ed63d26d5a62684f53ee441b98e6` |
| HAP 内 `libs/arm64-v8a/libppgoprobe.so` | 1527256 | `5972ace2997f5009598b9c48017bedb2a0f6a02680c3e7ff3bb1397ce09017f8` |
| HAP 内 `libs/arm64-v8a/libc++_shared.so` | 1262504 | `f69947af100b652e349ae51e4a4888bcc7a327db9085272d318176ef1782bf0f` |

留存 HAP 的实际摘要已复核。打包前 OHOS Go 库 SHA-256 为 `3d692ad7d46ad794d700982719e8a0c9c0b5be102bcc35c62ad159368e602fc6`，生成头文件为 `6abc7b0d4f9076f0cf3d4fb1a970fc3fa3847d9d136c4188861b03ce786d582f`；包内经 SDK 处理的库单独记录，不混用两者摘要。

## 场景与验收

本轮针对一次性 Promise deferred 的所有权与同步续体重入修复进行回归。结算前转移 deferred，避免旧 token 被再次结算；停止工作被取消时，先清理本次工作标志，再拒绝 Promise，使同步续体可以创建独立的清理重试。后一个分支仅由宿主故障夹具注入，不宣称已在真机触发环境退出或取消工作。

按[宿主构建说明](../../spikes/harmony-vpn/README.md)及[Go 构建说明](../../spikes/native-core/README.md)固定输入，安装上表同一 HAP。进入 `tab-go-session`，依次执行 `goLifecycleRun` 和 `goCongestionRun`，每组等待 `10/10` 并读取完整结果。两组均包含立即取消、忙时启动拒绝、旧会话停止拒绝、重复停止及故意回调异常；每轮停止后观察80 ms。拥塞组第二轮在首次 ArkTS 回调内故意停留约400 ms，使独立生产者填满容量8的 TSFN 队列，要求实际出现 `napi_queue_full`，不能用普通丢弃计数替代。

| 步骤 | 实际观察 | 结果 | 本地原始证据标识 |
| --- | --- | --- | --- |
| 标准宿主 Go 尝试构建 | 已安装 Go `1.26.5` 低于模块要求 `1.26.7`，版本检查拒绝；未降低模块声明或自动下载工具链 | `FAIL` | `go/installed-host-c-shared.log` |
| 固定源码恢复工具链、构建 Go 库 | bootstrap 获得固定 Go `1.26.7`；host c-shared 与 OHOS c-shared 构建、ELF/导出检查通过 | `PASS` | `go/summary.json`、`go/ohos-sha256.json` |
| 宿主 Go race 与 C ABI 夹具 | `go test -race -count=1 -timeout=30s -v .` exit 0；C ABI 实际反向回调、参数拒绝、提前释放、旧 ID、join 后静默和重启通过 | `PASS` | `go/host-race.log`、`go/host-c-fixture.log` |
| Native 故障夹具 | 使用实际 SDK/生成头编译受检 C++；12项 host 控制流场景通过，含同步重复 stop 和取消工作后的同步清理重试 | `PASS` | `bridge/fault-results.json`、`bridge/faults-current.stdout` |
| 旧 deferred 重用负对照 | 隔离无效变体在同步重复 stop 时被一次性 token 断言拒绝，exit 1，符合负对照预期 | `PASS` | `bridge/faults-negative-stale-deferred.stderr` |
| SDK 构建、签名和安装 | 上表签名 HAP 构建并安装成功，进入 Go 探针页 | `PASS` | `build.txt`、`signed-build.txt`、`install.txt` |
| 普通10轮真机会话 | 完成10/10；89次 ArkTS 回调，实际队列满计数0 | `PASS` | `normal-report.txt` |
| 拥塞10轮真机会话 | 完成10/10；105次 ArkTS 回调，实际队列满计数12 | `PASS` | `congestion-report.txt` |
| 回归结束后外部观察 | 实验应用进程仍存在；针对该应用的崩溃记录查询无记录 | `PASS` | `post-go-pid.txt`、`post-go-crash.txt` |

宿主 race 测试包含100次短会话观察，不能计作真机100次启停或长期内存压力验收。Native 夹具使用 Node-API/Go stub；它验证受检 C++ 的故障控制流，不实现 ArkTS、Go runtime 或 HarmonyOS 环境退出。负对照是故意构造的无效变体，不作为历史故障原因的复现证明。

| 真机观察项 | 普通组 | 拥塞组 |
| --- | --- | --- |
| 完成轮数 / 会话 ID | 10/10；1–10 | 10/10；11–20 |
| 序列 / checksum / 停止后回调错误 | 0 / 0 / 0 | 0 / 0 / 0 |
| busy / stale 预期拒绝 | 10 / 9 | 10 / 9 |
| 重复停止结果一致 | 10次 | 10次 |
| 清理 / 未预期错误 | 0 / 0 | 0 / 0 |
| 故意回调异常 | 1次，末轮清理成功 | 1次，末轮清理成功 |
| GC 计数 | 0→8 | 8→20 |
| 最后独立快照 | 与最后停止结果相同 | 与最后停止结果相同 |

全部20轮停止快照均为 `activeWorkers=0`、`callbackQueueReleased=true`、`reverseErrors=0`，并满足 `produced=delivered+dropped`。拥塞组第二轮实际为 `produced=39`、`delivered=27`、`dropped=12`、`queueFull=12`；后续会话继续成功启动、停止。Go→C 反向调用与 channel→Native→TSFN→ArkTS 两条链路均有实际观察，定义见[实验桥接契约](../../spikes/harmony-vpn/PROBE-CONTRACT.md)。

## 同产物 VPN 最小回归

Go 回归后串行检查同一 HAP 的 VPN 探针，初始外部观察无 `vpn-tun`。首次请求后的实际结果为 `authorization=allowed`，Extension 返回缺失或无效 bootstrap 的 `stopped/hasTun=false` 回执，UI 收敛至 `attempt=none`，外部无 TUN。该受控拒绝与清理路径为 `PASS`；本轮未捕获授权弹窗操作，首次同意的完整时序仍为 `NOT RUN`。引导信息缺失的原因未定位，不能据此判断系统参数传递行为。

显式再次点击启动后，Extension 为 `created/hasTun=true`，其进程不同于 UI；同进程 fd 查询为 `F_GETFD=0`、`fstat errno=13`，外部 `vpn-tun` 出现。点击停止后 `destroy` resolve，两个查询均为 `errno=9`，UI 为 `attempt=none`，外部 TUN 消失，本次建立和停止为 `PASS`。观察不证明 fd 身份连续性、策略路由或数据流量。原始结果为 `vpn-auth-layout.json`、`vpn-retry-layout.json`、`vpn-stop-layout.json`，并分别与 `vpn-rejected-interfaces.txt`、`vpn-created-interfaces.txt`、`vpn-stopped-interfaces.txt` 对照；原始 PID 不作持久身份入库。

独立技术审查为 `PASS`：修复控制流、ABI/消费者、固定源码与产物，以及上述原始观察和计数已分别核对，未发现本轮范围内的阻断项；不替代未执行的设备场景。

## 结果与限制

本次桥接短会话与针对性拥塞回归总体为 `PASS`，结论限于上述固定源码、产物和 API26 平板。它支持当前一次性 deferred 修复后的重复停止、再次启动、实际队列满后的交付与清理行为；没有对真机故障逐一注入，不能据此关闭全部运行时风险。

Go 回归结束时各会话工作线程与回调队列均已完成清理，应用进程仍存活；随后 VPN 会话也正常停止。最终 `aa force-stop` 成功，外部进程列表未见实验应用，网络接口无 `vpn-tun`，应用崩溃记录查询无记录，清理为 `PASS`；证据为 `final-force-stop.txt`、`final-processes.txt`、`final-interfaces.txt`、`final-crash.txt`。最终强制停止不作为环境清理 hook 的验证，短时 GC 与堆分配读数不能证明长期无泄漏。

以下为 `NOT RUN`：本轮 Native-only 重建、本产物在手机上的回归、长期 GC/内存压力、多环境及环境销毁、真机启动分配失败、后台/锁屏/切网、真机100次启停、实际 sing-box 流量，以及 VPN 首次授权完整时序、拒绝/撤销矩阵、TUN 读写、出口保护、DNS/IPv4/IPv6。

后续内核编译、目标加载及配置检查按 [M1-002](../tasks/M1-002-native-core-spike.md) 的独立实验推进。真实 TUN 与出站集成仍依赖平台契约验证。本次结果不将 M1-002 或 M1 整体标记完成。
