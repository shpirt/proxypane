# sing-box 内核构建与历史探针

正式应用按[源码构建步骤](../../README.md#从零源码构建)准备输入和打包。

## 会话包装（受控数据路径）

[`box_session.go.fixture`](box_session.go.fixture) 导出 `PpBoxSetCallbacks`、`PpBoxStart`、`PpBoxClose`、`PpBoxMetric`、`PpBoxListGroups`、`PpBoxSelectNode`、`PpBoxProbe`、`PpBoxConnections` 等符号，直接以 `box.New → Start → Close` 运行并实现内部 `adapter.PlatformInterface`（TUN 副本、connect 前的平台保护回调、平台日志回调，正式应用写入[内存环](../../docs/logging.md#诊断包)）。它是实验与内核适配包装，当前正式激活的 ABI、构建标签与固定产物 SHA-256 以 [config/cores.json](../../config/cores.json) 为单一事实来源。其资源归属逻辑由 `native/cores/sing-box/session_owner.go.fixture` 提供；具体限制和证据见 [M2-002](../../docs/tasks/M2-002-session-coordinator.md)。当前产物由 [`build_box.py`](build_box.py) 从固定提交重建 OHOS Go 工具链并构建（`with_clash_api` 为 `PlatformLogWriter` 所必需；`with_utls` 为 REALITY/uTLS 出站所必需；`with_quic` 纳入 Hysteria/Hysteria2、TUIC、QUIC/HTTP3 DNS 与 QUIC 传输；`with_gvisor` 当前仅保留作对照，gVisor 默认端点在平台 TUN 上不可用）。依赖由 `go.sum` 与公共校验库校验。ldflags 含 `-buildid=`，使产物不随工作目录变化。

```sh
python3 spikes/sing-box/build_box.py \
  --go-source <OHOS_GO_CLONE> --box-source <SING_BOX_CLONE> \
  --native-sdk <NATIVE_SDK_ROOT> --bootstrap-root <HOST_GO_GOROOT> \
  --work-dir <NEW_BUILD_DIRECTORY> \
  --expect-sha256 <PINNED_ARTIFACT_SHA256>
```

工作目录须为不存在的新目录且不在输入树内。脚本只读取两个 clone 的固定 Git 对象，需联网下载 `go.sum` 锁定的模块。早期工具链对照见[可复现构建证据](../../docs/evidence/2026-10-08-repro-build.md)，带补丁的库与头文件复编结果见[统一快照验证](../../docs/evidence/2026-12-26-default-interface.md#统一快照与重置顺序)。

构建器只在导出的源码副本应用[默认网络补丁](../../native/cores/sing-box/default-network.patch)。生成共享库前，`monitor-test` 在主机上用这份源码运行[网络监视器回归](../../native/cores/sing-box/tests/network_monitor_test.go.fixture)，覆盖快照校验、启动、断网、恢复和重置互斥。升级上游时按[物理网络快照与重置](../../docs/architecture.md#物理网络快照与重置)核对接口类型和重置顺序，重新判断是否仍需补丁。

同一副本还应用[进程查询补丁](../../native/cores/sing-box/process-lookup.patch)。`process-sources` 使用目标工具链和正式构建标签执行 `go list`，要求 `common/process` 选择上游 `searcher_stub.go` 并排除 Linux 查询器与 socket 诊断实现。升级时复核上游对 `os.ErrInvalid` 的处理和[平台归属能力](../../docs/research/harmony-process-lookup.md)。此限制只针对进程查询。

内核工作目录的 `manifest.json` 用 `patches`、`network_monitor` 和 `artifacts` 分别记录补丁、监视器和产物摘要。[应用构建清单](../../docs/architecture.md#编译选择与版本)另用 `librarySha256` 标识实际打包的输入库。

## M1 历史探针

属于 [M1-002](../../docs/tasks/M1-002-native-core-spike.md)。本探针固定 sing-box `v1.14.0-beta.17` / `c82b9b8dc92e1495968a1e0835644e4ad6fc303b`，复用 [Native 探针](../native-core/README.md)从 OHOS Go `957d11845bd3facef7ac2a1334bf77c40745ca4a` 构建的 Go 1.26.7 工具链。实际结果与摘要见[编译证据](../../docs/evidence/2026-09-27-singbox-compile.md)。

[夹具](check_config.go.fixture)保留 `libbox.CheckConfig` 的实际调用，导出 `int32_t PpSingBoxCheckFixture(void)`。固定输入仅含空入站和 direct 出站；固定编译探针之外另提供单次加载宿主，结果见[加载证据](../../docs/evidence/2026-09-27-singbox-load.md)；它不是正式 CoreAdapter 或 VPN 数据路径。

## 复现

从仓库根开始，在没有其他 `GO*`、`CGO_*`、`CC/CXX`、`CFLAGS/CXXFLAGS/LDFLAGS`、`SDKROOT` 环境覆盖的 shell 中执行。替换下列绝对路径占位值；工作目录必须不存在且位于源码 clone、SDK 和工具链之外。本轮 SDK 为 Native 26.0.0.105 / API26、clang 15.0.4。`PP_TOOLCHAIN` 指已有构建目录，包含 `go/bin/go` 和 `ohos-clang`；后者须使用所选 SDK 的 `--target=aarch64-linux-ohos --sysroot=… -D__MUSL__`，不重新 bootstrap。

```sh
set -eu
PP_REPO='<REPOSITORY_ROOT>'
PP_SOURCE='<READ_ONLY_SING_BOX_CLONE>'
PP_WORK='<NEW_IGNORED_BUILD_DIRECTORY>'
PP_TOOLCHAIN='<EXISTING_OHOS_GO_BUILD_DIRECTORY>'
PP_NATIVE_SDK='<NATIVE_SDK_ROOT>'
PP_COMMIT='c82b9b8dc92e1495968a1e0835644e4ad6fc303b'
test "$(git -C "$PP_SOURCE" rev-parse 'v1.14.0-beta.17^{commit}')" = "$PP_COMMIT"
test ! -e "$PP_WORK"
mkdir -p "$(dirname "$PP_WORK")"
mkdir -m 700 "$PP_WORK"
mkdir -m 700 "$PP_WORK/source" "$PP_WORK/wrapper" "$PP_WORK/artifacts" \
  "$PP_WORK/logs" "$PP_WORK/cache" "$PP_WORK/gopath" "$PP_WORK/tmp"
git -C "$PP_SOURCE" archive --format=tar --output="$PP_WORK/source.tar" "$PP_COMMIT"
tar -xf "$PP_WORK/source.tar" -C "$PP_WORK/source"
cp "$PP_REPO/spikes/sing-box/check_config.go.fixture" "$PP_WORK/wrapper/main.go"

export GOROOT="$PP_TOOLCHAIN/go" GOTOOLCHAIN=local GOENV=off GOWORK=off
export GOOS=openharmony GOARCH=arm64 CGO_ENABLED=1 GOMAXPROCS=4
export CC="$PP_TOOLCHAIN/ohos-clang"
export GOCACHE="$PP_WORK/cache" GOPATH="$PP_WORK/gopath"
export GOTMPDIR="$PP_WORK/tmp" TMPDIR="$PP_WORK/tmp"
export GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org
cd "$PP_WORK/source"
"$GOROOT/bin/go" version > "$PP_WORK/logs/go-version.txt"
"$PP_NATIVE_SDK/llvm/bin/clang" --version > "$PP_WORK/logs/clang-version.txt"
"$GOROOT/bin/go" build -p=4 -trimpath -mod=readonly ./experimental/libbox \
  > "$PP_WORK/logs/libbox-default-build.txt" 2>&1
"$GOROOT/bin/go" build -p=4 -trimpath -mod=readonly -buildmode=c-shared \
  '-ldflags=-checklinkname=0 -X github.com/sagernet/sing-box/constant.Version=1.14.0-beta.17 -extldflags=-Wl,-soname,libppsingbox.so' \
  -o "$PP_WORK/artifacts/libppsingbox.so" "$PP_WORK/wrapper/main.go" \
  > "$PP_WORK/logs/libbox-c-shared.txt" 2>&1

"$PP_NATIVE_SDK/llvm/bin/llvm-readelf" -h "$PP_WORK/artifacts/libppsingbox.so" > "$PP_WORK/logs/elf-header.txt"
"$PP_NATIVE_SDK/llvm/bin/llvm-readelf" -d "$PP_WORK/artifacts/libppsingbox.so" > "$PP_WORK/logs/dynamic.txt"
"$PP_NATIVE_SDK/llvm/bin/llvm-nm" -D --defined-only "$PP_WORK/artifacts/libppsingbox.so" > "$PP_WORK/logs/exports.txt"
"$GOROOT/bin/go" version -m "$PP_WORK/artifacts/libppsingbox.so" > "$PP_WORK/logs/build-info.txt"
"$GOROOT/bin/go" tool nm "$PP_WORK/artifacts/libppsingbox.so" > "$PP_WORK/logs/retained-symbols.txt"
shasum -a 256 "$PP_WORK/source.tar" go.mod go.sum "$PP_WORK/wrapper/main.go" "$PP_WORK/artifacts/"*
```

核对头文件 ABI、ELF64/AArch64/DYN、唯一 SONAME `libppsingbox.so`、动态导出 `PpSingBoxCheckFixture`、保留符号 `github.com/sagernet/sing-box/experimental/libbox.CheckConfig`，以及 build info 的 `GOOS=openharmony` / `GOARCH=arm64`。本轮动态依赖仅 `libc.so`；这不证明目标系统加载或运行可行。

## 范围与停止条件

两次构建均不传 `-tags`；这与上游移动发行构建的功能集合不同。[固定上游 build_libbox](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/cmd/internal/build_libbox/main.go#L66)另启用 gVisor、QUIC、WireGuard、uTLS 等标签，本轮不据此声明这些功能可用。`-checklinkname=0` 来源于同一版本的 [build_shared/flags.go](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/cmd/internal/build_shared/flags.go#L9)。

仅下载锁文件确定的公开依赖，保持 `go.mod/go.sum` 不变；不补平台依赖、不切版本、不附加 `linux` 标签。遇到编译或链接失败时保存首个明确错误，最小定位后同命令重放一次即结束；网络失败单独记为环境阻断。构建通过后只检查产物，不加载目标库。`CheckConfig` 会构造并关闭配置对象，不能概括为任意输入下无副作用；加载、执行、平台回调、TUN、保护和真实流量需后续独立实验。

## 独立加载宿主

`prepare_host.py` 复用 `harmony-vpn` 的 SDK 配置、资源与 EntryAbility，并使用 [host](host/) 下的四个覆盖文件生成独立工程。它不改动原探针工程，不复制原 Go/VPN 实现；生成 manifest 无 VPN Extension 或网络权限，CMake 只链接 `libppsingbox.so`。仍沿用实验包名 `com.example.proxypane.vpnspike`，安装会替换该包的其它探针构建，不能同时用它运行原 VPN/Go 会话实验。

本轮只接受编译证据中已固定的库和头文件 SHA-256。`EXPECTED` 不表示任意重建产物均逐字相同；若使用新构建，应作为新实验核验 ABI/ELF、来源与摘要，再显式更新该清单。输出必须是仓库已忽略的 `build/` 下尚不存在的目录；所有输入先校验，再创建目录，不接受已有工程或默默切换内核。

从仓库根执行，替换占位值：

```sh
PP_LOAD_WORK='<REPOSITORY_ROOT>/build/<NEW_PRIVATE_LOAD_DIRECTORY>/app'
python3 spikes/sing-box/prepare_host.py \
  --artifacts '<FIXED_SING_BOX_ARTIFACTS>' --work-dir "$PP_LOAD_WORK"
cd "$PP_LOAD_WORK"
# 先在此私有副本配置适用的调试签名；已有签名可复用，无需重复申请。
# 如尚无签名，执行 devecocli signature generate --product default。
devecocli build --modules entry --build-mode debug
devecocli run --device '<TEST_DEVICE>' --skip-build --module entry
```

装机前检查签名 HAP：唯一 Go 库为 `libppsingbox.so`，其余仅宿主 `libnativeprobe.so` 与 `libc++_shared.so`；消费者 `DT_NEEDED` 按库名引用 sing-box，无 `RPATH/RUNPATH`，manifest 不含 VPN Extension 或网络权限。`probe-inputs.json` 固定模板、覆盖源与库/头摘要；签名前保存可恢复输入和源码，签名秘密不入库。

页面初始为 `NOT RUN`。点击 `singbox-check` 后，一次 `napi_async_work` 调用真实导出，`singbox-result` 只显示 `RETURNED: <实际值>` 或错误。进程内只允许请求一次，不提供取消/卸载接口；外部观察截止时间为20秒，遇异常或无返回时保存结果后停止本轮，不以终止进程冒充正常清理。Native 的 `SingBoxProbe` 日志提供初始化、进入和返回观察，结合调用前后进程和崩溃记录；必要时使用设备日志缓冲区，不能把 CLI 空输出当作没有事件。

固定上游 `experimental/libbox/config.go` 的 `CheckConfig` 自建 context 和平台 stub，不需 `Setup`，没有启动实例。其 `instance.Close()` 错误被忽略，stub 的网络监视器关闭还会返回 `os.ErrInvalid`；因此 `0` 仅支持解析/构造成功、关闭调用已返回，不能支持关闭成功或无资源残留。加载会执行 Go/package 初始化，不能称为完全无副作用；结论不扩展到任意输入、正式配置入口或代理流量。
