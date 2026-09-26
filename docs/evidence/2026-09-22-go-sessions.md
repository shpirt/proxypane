# Go 异步会话设备证据

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `M1-go-sessions-20260922`；[M1-002](../tasks/M1-002-native-core-spike.md) |
| 执行 / 日期 | 内核验证执行者；2026-09-22，Asia/Shanghai；2026-09-26 复核源码及留存库摘要并整理证据，未将该复核记为再次真机执行 |
| 验证类型 / 设备 | 真机；1台实体 phone，`arm64-v8a` |
| 系统 / SDK | 商业 HarmonyOS `7.0.0.107(SP8C00E105R3P3)`，API26 Release；工具版本沿用[标量探针证据](2026-09-22-native-probes.md#关联与环境) |
| 源码 | `42d30f3136ead511fc29b921ad93779308adfb63` 加未提交会话探针；受检关键源文件摘要见下文 |
| 应用 / 安装 | `com.example.proxypane.vpnspike`，1.0.0 / versionCode 1000000；开发调试签名，CLI 安装与启动 |
| Go 构建 | 复用固定 `151@957d11845bd3facef7ac2a1334bf77c40745ca4a` 的 OHOS Go 1.26.7 编译器，未重新 bootstrap 或增加 runtime 补丁；`openharmony/arm64`、`c-shared`、显式 Go 模式 |
| 网络 / 进程 | 本地计算和回调实验；在 entry 宿主运行，未向 Go 传递 TUN、建立网络连接或接入 sing-box |
| 观察方法 | CLI 点击真实探针按钮后读取 UI 布局；ArkTS 独立计算 checksum、统计回调并检查停止后静默，结合 Native / Go 快照核对工作退出和队列释放 |

本记录保留执行时的脱敏观察值。原始 UI 布局和完整宿主源码清单未作为本证据附件保留，不能据此重新核对当时每一行原始输出；下列签名 HAP 摘要为执行时记录，2026-09-26 未重新计算该 HAP。关键源码与留存 Go 库可按摘要复核，不将它们等同于完整受检宿主快照。

## 源码与构建

以下四个关键源文件的执行时摘要与 2026-09-26 工作区复核一致：

| 文件 | SHA-256 |
| --- | --- |
| `spikes/native-core/main.go` | `2ef7e95c7b12715f9463a9b980714f6544e79daea278ec7d0c25d9abc8c25be0` |
| `spikes/native-core/session.go` | `a60be482548da68916bf7a1a43897dc8edd0dd2da32903c8490a9789a6fd4783` |
| `spikes/harmony-vpn/entry/src/main/cpp/go_session.cpp` | `1cbb487af9591317f54e98d40593b456a7c82bb1b57eb7b82f3f9103de84b62e` |
| `spikes/harmony-vpn/entry/src/main/ets/components/GoLifecyclePanel.ets` | `4cbfc93fe47be7c9bc89f6ffca5cc89daf3adc448c19d3522ba031c69bea3929` |

| 构建产物 | SHA-256 | 复核范围 |
| --- | --- | --- |
| OHOS `artifacts/libppgoprobe.so`，2254264 bytes | `145464ad088f2c2230bc88c137d4e2e007f7056bfff037f626811eedd4405e6f` | 2026-09-26 对留存源库重新计算，与执行时记录一致；不是 HAP 内 strip 后的库摘要 |
| OHOS `artifacts/libppgoprobe.h`，2769 bytes | `6abc7b0d4f9076f0cf3d4fb1a970fc3fa3847d9d136c4188861b03ce786d582f` | 2026-09-26 重新计算，与执行时记录一致 |
| `entry/build/default/outputs/default/entry-default-signed.hap` | `5d750625c3cb4308c32c845f68da6f444edba7762ac25dc171cb5d5bba4d107e` | 2026-09-22 构建和装机记录；本日未重新计算 |

下面的命令在 `spikes/native-core/` 的受检源码执行，`go` 指向所需的显式工具链；工作目录、缓存、生成头文件和产物均在隔离目录。OHOS 的 `<WRAPPER>` 使用既有 Native SDK clang、`--target=aarch64-linux-ohos`、sysroot 和 `-D__MUSL__`。完整环境边界见[构建探针说明](../../spikes/native-core/README.md)，保持 `GOENV=off`、`GOWORK=off`、`GOTOOLCHAIN=local`、`GOPROXY=off`、`GOSUMDB=off`。

```sh
go test -race -count=1 .
GOOS=openharmony GOARCH=arm64 CGO_ENABLED=1 CC="<WRAPPER>" \
  go build -p=4 -trimpath -buildmode=c-shared \
  -ldflags=-extldflags=-Wl,-soname,libppgoprobe.so \
  -o "<ARTIFACTS>/libppgoprobe.so" .
CGO_ENABLED=1 go build -trimpath -buildmode=c-shared \
  -o "<HOST>/libppgoprobe.dylib" .
cc -x c observer_test.c.fixture -I"<HOST>" -L"<HOST>" -lppgoprobe \
  -o "<HOST>/observer_test"
```

| 检查 | 实际结果 | 边界 |
| --- | --- | --- |
| 宿主 Go race 测试 | `PASS`，`ok proxypane.example/native-core-probe 2.270s` | 检查序列/checksum、互斥启动、再次启动、立即取消、channel 背压取消、重复取消、done 后生产不增长及保留负载释放；宿主结果不替代 OHOS 执行 |
| OHOS 会话库及宿主 `c-shared` 构建 | `PASS` | 分别生成目标库与宿主 ABI 夹具所用库 |
| 在 `<HOST>` 执行 `./observer_test` | `PASS` | 实际 C 函数指针与 context 反向回调、参数校验、回调返回非零时终止、join 后80 ms计数不增长、再次启动及实际累计分配；不覆盖 Node-API |
| Go 模式宿主构建、签名、装机并启动 | `PASS` | 真机结果如下；调试签名不代表发行签名或发布资格 |

## 场景与验收

公共边界见[会话探针约定](../../spikes/harmony-vpn/PROBE-CONTRACT.md)。本实验存在两条独立链路：Go 生产 goroutine 直接调用 C 函数指针，由 Native 校验参数；Go channel 再由 Native 消费线程读取，经 TSFN 向 ArkTS 交付。没有把 Go 直接反向调用 Native 记为直接调用 ArkTS。

Go 每20 ms生成32 KiB负载，保留最近4块，每8次请求一次 GC。两端独立校验加权 checksum。Go 拥有生产者、取消信号和容量4的 channel；Native 拥有消费线程、容量8的 TSFN 队列及 C++ context，context 保活至 Go join。停止请求开始抑制新的 ArkTS 交付，Promise 完成前等待 Go / Native 工作退出和 TSFN finalize；不卸载 Go runtime。

真机连续执行两组 `goLifecycleRun`，每组10轮。首轮立即取消，第2–9轮各运行约240 ms，第10轮故意在 ArkTS 回调抛出异常；每轮停止后独立等待80 ms，比较 ArkTS 回调总数与停止快照，并再次读取当前快照。

| 观察项 | 第一组（sessionId 1–10） | 第二组（sessionId 11–20） | 结果 |
| --- | --- | --- | --- |
| 完成轮次 / ArkTS 回调总数 | `10/10` / `89` | `10/10` / `89` | `PASS` |
| 序列错误 / checksum错误 / 停止后回调 | `0 / 0 / 0` | `0 / 0 / 0` | `PASS` |
| 会话活动时拒绝再次启动 | `busyRejected=10` | `busyRejected=10` | `PASS` |
| 旧 ID 停止请求被拒绝 | `staleRejected=9` | `staleRejected=9` | `PASS` |
| 停止完成后重复 stop 返回相同快照 | `duplicateMatched=10` | `duplicateMatched=10` | `PASS` |
| 清理检查错误 / 未预期异常 | `0 / 0` | `0 / 0` | `PASS` |
| 故意抛异常的回调次数 | `exceptionCallbacks=1` | `exceptionCallbacks=1` | `PASS` |
| 最后会话 `heapAllocBytes` | `525056` | `499112` | `PASS`，记录观测值，不作泄漏或性能结论 |
| 最后会话 `totalAllocDeltaBytes` | `33128` | `33128` | `PASS`，为最后一个会话的累计分配增量，不是整组总量 |

20行逐轮结果均为 `activeWorkers=0`、`callbackQueueReleased=true`、`reverseErrors=0`，且 `produced = delivered + dropped`。正常运行轮观察到最终序号 `seen=11`，`produced` 为11或12，丢弃为0或1，符合停止期间抑制剩余事件的行为。两组第10轮均记录 `callbackErrors=1` 后成功停止；这是注入的预期异常，不是静默忽略失败。非立即取消轮均观测到实际 Go → C 反向回调。

反向回调位于 channel send 之前，取消竞争时 `reverseCallbacks` 可比 `produced` 多1；该差异不当作事件遗漏。进程 `numGC` 从0到8、再到16，证明此短实验中发生 GC。每轮停止后的80 ms内，ArkTS 独立回调计数不增长，当前快照与停止结果一致；这是有界静默观察，不推导任意时长、页面销毁或环境退出时也成立。

## 结果与限制

- 本次真机短会话、跨线程交付、Go → C 反向回调、少量分配与 GC、立即取消、旧 ID 拒绝、重复停止和回调异常后清理为 `PASS`。这些证据补充既有标量调用，M1-002 整体仍为 `in_progress`。
- 清理证据限于20个会话的停止结果、队列 finalize、Go 工作退出及80 ms独立静默观察；没有测量完整进程线程/RSS/fd基线，不宣称所有 native 资源或 runtime 常驻内存归零。
- 长期内存压力、100次启停、TSFN 队列拥塞及创建失败注入、多 Node-API 环境竞争、页面销毁/环境退出清理、后台/锁屏/进程死亡，以及 TLS/运行时完整兼容性均为 `NOT RUN`。原因是本轮只执行前台短会话矩阵；宿主 channel 背压测试不能覆盖真机 TSFN 队列满。
- sing-box、TUN/出口保护、网络流量、切网和 `c-archive` 比较均为 `NOT RUN`，本实验未集成这些路径。后续补测仍由 [M1-002](../tasks/M1-002-native-core-spike.md) 承接。
