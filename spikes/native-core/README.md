# 最小 Go Native 构建探针

本目录属于 [M1-002](../../docs/tasks/M1-002-native-core-spike.md)。固定使用 OHOS Go 候选 `151` 的提交 `957d11845bd3facef7ac2a1334bf77c40745ca4a`（`go1.26.7`），只验证宿主工具链构建、`openharmony/arm64` 的 `c-shared` 编译与 ELF 导出。候选比较与来源限制见 [内核研究](../../docs/research/core-feasibility.md#ohos-go-来源与版本约束)。此提交不包含另一候选的 `binary-sign-tool` 构建依赖。

从仓库根运行，参数替换为本机安装位置；工作目录须为不存在的新目录，使用仓库外临时目录或已忽略的 `build/` 子目录：

```sh
python3 spikes/native-core/build_probe.py \
  --go-source <OHOS_GO_CLONE> \
  --native-sdk <NATIVE_SDK_ROOT> \
  --bootstrap-root <HOST_GO_GOROOT> \
  --work-dir <NEW_BUILD_DIRECTORY>
```

`NATIVE_SDK_ROOT` 包含 `llvm/` 和 `sysroot/`。宿主需 Git、tar、bash、Python 3.9+、可运行的 Go bootstrap 及宿主 C 工具链；固定源码要求 bootstrap 至少 Go 1.24.6。脚本只读取源 clone 的固定 Git 对象，忽略其工作区状态，不进行 fetch/checkout 或依赖下载。`GOTOOLCHAIN=local`、Go 缓存、临时目录和 GOPATH 均显式设置，`GOMAXPROCS=4`；每次从新目录导出并构建，不修改全局 Go 配置。

产物为 `artifacts/libppgoprobe.so`、cgo 生成的同名 `.h` 和 SHA-256 摘要。链接参数显式设置 SONAME 为 `libppgoprobe.so`，供 Native 宿主按名称链接和打包。各阶段命令和原始输出留在工作目录 `logs/`，失败即停止并指出对应日志。原始日志可能含本机路径，不入库。检查实际 ELF64/AArch64/DYN、生成头文件 ABI、SONAME 与标量与会话动态导出，并保存动态依赖和 Go build info；这些检查不执行目标库。

标量导出是 `int64_t PpGoAdd(int32_t a, int32_t b)`，先扩展至 int64 再相加，覆盖全部 int32 输入。不传递指针、不分配跨 ABI 所有权，也不表示正式内核接口。Native 宿主调用时以生成头文件为准。库加载、线程/TLS/GC、回调、启停、签名、安装和真机行为仍须独立验证；本探针不集成 sing-box，也未比较 `c-archive` 的运行时行为。

## 有界会话探针

会话 ABI 位于 `session.go`；Native 通过 start/next/cancel/join/release 调用，
`next` 仅在调用期间写入调用方提供的两个标量，不保留指针。Go 拥有一个生产
goroutine、容量 4 的事件通道及取消信号；Native 消费线程经容量 8 的非阻塞
线程安全通道交付 ArkTS。每 20 ms 生成 32 KiB 数据，保留最近 4 块以产生实际
堆分配，每 8 次请求一次 GC。加权 checksum 为
`sum(((i + sequence) % 256) * ((i % 251) + 1)), i=0..32767`；接收端独立计算。

取消后 join 等待 Go 生产者退出；Native 消费者排空或丢弃余项后退出。
宿主 stop 的 Promise 还等待线程安全通道 finalize；在停止请求开始即抑制新
ArkTS 交付。停止完成后的 `produced = delivered + dropped`，`callbackErrors`
单独记录交付中出现的异常；每次交付失败会停止生产，但仍须调用 stop 完成清理。
`activeWorkers` 来自 Go done 通道，`callbackQueueReleased` 表示 Native 通道已 finalize。
`allocatedBytes` 是请求的负载字节数；`totalAllocDeltaBytes` 是该会话期间 Go runtime
实际累计堆分配增量，`heapAllocBytes`、`numGC` 为进程运行时读数，不声称 stop 后
runtime 线程或全部内存立刻归零。队列拥塞丢弃允许 sequence 跳跃，但不允许倒序。

同一环境只保留最后一个会话；已停止的重复 stop 返回相同快照，进行中的重复 stop
报错，旧 ID 不得停止新会话。进程内使用单调 ID，多环境同时启动仍由 Go 单例拒绝。
环境退出的清理 hook 取消并 join 工作线程；TSFN context 由 finalize 释放。
系统强杀不等于协作式清理测试。实际构建/设备验收状态以任务证据为准。

可在宿主 Go 工具链执行 `go test -race ./...` 检查生产者序列、checksum、互斥启动、
取消和再次启动；这不替代 HarmonyOS 的 Node-API 或真机生命周期验证。

生产 goroutine 另通过 `PpGoSessionStartObserved` 接收的 C 函数地址，直接反向调用
Native 校验器；仅传 C++ context 地址与标量。C++ context 由会话共享所有权保活至
Go join；校验器不调用 Node-API，并可返回非零要求生产终止。`reverseCallbacks`、
`reverseErrors` 独立观察该链路。反向调用发生在 channel send 前，因此取消竞争时
reverseCallbacks 可比 produced 多 1；不得将两者强制相等。ArkTS 事件仍由独立
Native 消费线程经 TSFN 交付，不声称 Go 反向回调直接进入 ArkTS。

`observer_test.c.fixture` 是宿主 ABI 行为夹具，可用宿主 `c-shared` 库及生成头文件
编译执行，验证反向回调参数、失败终止、join 后静默及再次启动。它不编入目标库；
宿主结果不能替代 HarmonyOS 真机反向调用证据。
