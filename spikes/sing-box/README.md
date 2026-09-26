# sing-box 最小编译探针

属于 [M1-002](../../docs/tasks/M1-002-native-core-spike.md)。本探针固定 sing-box `v1.14.0-beta.17` / `c82b9b8dc92e1495968a1e0835644e4ad6fc303b`，复用 [Native 探针](../native-core/README.md)从 OHOS Go `957d11845bd3facef7ac2a1334bf77c40745ca4a` 构建的 Go 1.26.7 工具链。实际结果与摘要见[编译证据](../../docs/evidence/2026-09-27-singbox-compile.md)。

[夹具](check_config.go.fixture)保留 `libbox.CheckConfig` 的实际调用，导出 `int32_t PpSingBoxCheckFixture(void)`。固定输入仅含空入站和 direct 出站；这是编译探针，尚未执行该函数，不是正式 CoreAdapter 或 VPN 数据路径。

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
