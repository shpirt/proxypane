# sing-box 最小 OHOS 编译证据

证据 ID：`2026-09-27-singbox-compile`；关联 [M1-002](../tasks/M1-002-native-core-spike.md)。2026-09-27 在宿主完成一次默认功能集合的包编译、c-shared 链接及产物检查。结论为 **编译与链接 PASS，目标运行 NOT RUN**；未操作设备、签名或验证代理数据路径。

## 固定输入与复现

| 项目 | 本轮输入 |
| --- | --- |
| sing-box | `v1.14.0-beta.17` / `c82b9b8dc92e1495968a1e0835644e4ad6fc303b`，tag 与 commit 解析一致 |
| 源码隔离 | 只读 clone 的固定 Git 对象经 `git archive` 导出；不读取其未跟踪配置或修改 clone |
| Go | OHOS 移植 `957d11845bd3facef7ac2a1334bf77c40745ca4a`；已有 `go1.26.7 darwin/arm64` 编译器，本实验不重新 bootstrap |
| Native SDK | API26 / Native 26.0.0.105，clang 15.0.4；`aarch64-linux-ohos`、SDK sysroot、`-D__MUSL__` |
| 编译目标 | `GOOS=openharmony GOARCH=arm64 CGO_ENABLED=1`；默认 tags，不额外启用 `with_*` 或手动添加 `linux` |
| 环境与依赖 | `GOTOOLCHAIN=local GOENV=off GOWORK=off`，独立 `GOCACHE/GOPATH/GOTMPDIR`，`GOMAXPROCS=4`；`-mod=readonly`，公开依赖使用 `proxy.golang.org` / `sum.golang.org`，锁文件前后不变 |
| 入口 | 先构建 `./experimental/libbox`；再以私有 main wrapper 导出 `PpSingBoxCheckFixture`，调用实际 `libbox.CheckConfig` |
| 链接 | `c-shared`，SONAME `libppsingbox.so`，版本值 `1.14.0-beta.17`；`-checklinkname=0` 沿用固定上游 [build_shared/flags.go:9](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/cmd/internal/build_shared/flags.go#L9) |

完整可复现命令和环境占位符见[构建入口](../../spikes/sing-box/README.md)。[入库夹具](../../spikes/sing-box/check_config.go.fixture)与本轮已编译的 `wrapper/main.go` 逐字核对一致，未因文档沉淀重新构建。固定输入仅含空入站与 direct 出站；本轮未调用导出函数。

## 实际检查

| 检查 | 结果 | 观察与边界 |
| --- | --- | --- |
| 默认 tags 的 `experimental/libbox` 包编译 | `PASS`，exit 0 | 固定公开依赖下载成功；无源码移植或版本修改 |
| wrapper 的 `c-shared` 编译与链接 | `PASS`，exit 0 | 生成 `.so` 和 cgo `.h`；未以版本查询替代配置检查链接闭包 |
| 头文件、ELF 与导出 | `PASS` | `int32_t PpSingBoxCheckFixture(void)`；ELF64/AArch64/DYN；唯一 SONAME `libppsingbox.so`；动态导出存在 |
| 动态依赖与标志 | `PASS` | `DT_NEEDED` 仅 `libc.so`；`FLAGS` 为 `SYMBOLIC BIND_NOW`，`FLAGS_1` 为 `NOW NODELETE`；不据此推断卸载或重载安全 |
| Go build info / 保留符号 | `PASS` | `go1.26.7`、`GOOS=openharmony`、`GOARCH=arm64`；`libbox.CheckConfig` 符号保留 |
| 模块文件与夹具完整性 | `PASS` | `go.mod/go.sum` 构建前后摘要相同；入库夹具与已编译输入逐字一致 |
| 目标库加载、配置检查调用、平台回调、TUN、出口保护、真实代理流量 | `NOT RUN` | 本轮只编译和检查文件，未执行目标代码 |
| 上游移动发行功能标签、其它架构、完整内核生命周期 | `NOT RUN` | 未扩展本轮矩阵 |

## 留存对象与摘要

下列对象以证据 ID 留存于已忽略且权限为 `0700` 的 `build/local-evidence/2026-09-27-singbox-compile/`。该目录保留源码 tar、导出源码、wrapper、实际构建输入与环境清单、工具版本、原始输出、锁文件完整性记录、生成头文件及库；摘要不能替代原对象。

| 对象（相对证据目录） | SHA-256 |
| --- | --- |
| `source.tar` | `9fb36920086e4222e3662cffbf0406aab4330918afd34c74a482690352fe5d8d` |
| `source/go.mod` | `088aa5b34097aed2a2d2bbde00ef3660028ce528cd1d3ecfe26e32af9af17fb0` |
| `source/go.sum` | `742818e051b46b0f696c376d269859c3492768bb618d24193e332cac6b799573` |
| `wrapper/main.go`（与入库夹具一致） | `f177522e44f33fce10fb31f32917233383e9f42e5c5c5a57ee59f8803accf0f1` |
| `artifacts/libppsingbox.so`，50,513,032 bytes | `85bbd41421a77b52b99dcd448c2eced65679d796f237497dec3ed88ba019555a` |
| `artifacts/libppsingbox.h`，2,018 bytes | `a1754705cf1bcc4509ad5a398c52b82efafe995279b8179cdaaf561d9db2cf3e` |

复用的 Go 编译器 SHA-256 为 `2809f839603b9e2f95d0427016b9228f89db9946c8ff9a3f2b687eda8ccdb8d9`。完整工具链来源、导出与 bootstrap 方法见 [Native 探针](../../spikes/native-core/README.md)。本轮 `.so` 是未剥离的编译实验产物，其大小不代表正式包体预算；不承诺换环境重建得到逐字相同文件。

独立只读复核为 `PASS`：复现命令与实际输入一致，以上6项对象的摘要、产物大小及夹具内容均与留存对象相符，产物检查支持本轮编译结论；未重新构建或执行目标代码。

## 结论、限制与下一步

固定候选在本轮工具链和默认功能集合下，可以生成保留 libbox 配置检查入口的 OHOS shared library。这支持继续目标加载实验，不能使 M1-002 或 M1 整体通过。默认功能集合及其与上游移动发行 tags 的差异由[构建入口](../../spikes/sing-box/README.md#范围与停止条件)维护。

下一最小动作是单独固定该库与 Native 宿主，验证加载及一次配置检查调用；实际调用前核对配置构造与清理边界。TUN、保护回调和真实流量继续依赖所需平台契约与桥接证据，本轮编译成功不解除这些条件。
