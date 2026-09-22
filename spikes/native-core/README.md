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

产物为 `artifacts/libppgoprobe.so`、cgo 生成的同名 `.h` 和 SHA-256 摘要。链接参数显式设置 SONAME 为 `libppgoprobe.so`，供 Native 宿主按名称链接和打包。各阶段命令和原始输出留在工作目录 `logs/`，失败即停止并指出对应日志。原始日志可能含本机路径，不入库。检查实际 ELF64/AArch64/DYN、生成头文件 ABI、SONAME 与动态导出 `PpGoAdd`，并保存动态依赖和 Go build info；这些检查不执行目标库。

唯一业务导出是 `int64_t PpGoAdd(int32_t a, int32_t b)`，先扩展至 int64 再相加，覆盖全部 int32 输入。不传递指针、不分配跨 ABI 所有权，也不表示正式内核接口。Native 宿主调用时以生成头文件为准。库加载、线程/TLS/GC、回调、启停、签名、安装和真机行为仍须独立验证；本探针不集成 sing-box，也未比较 `c-archive` 的运行时行为。
