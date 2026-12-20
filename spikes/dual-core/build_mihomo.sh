#!/bin/sh
# From the repository root, against the isolated source and module cache.
set -eu
: "${NATIVE_SDK:?Set NATIVE_SDK to the HarmonyOS native SDK root}"
root=$PWD
cd build/tmp/m4a
test "$(git -C mihomo rev-parse HEAD)" = af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0
test -z "$(git -C mihomo status --porcelain)"
test "$(git -C go-src rev-parse HEAD)" = d7907da022af654c5ddc24b49ecf639ed79b44a1
test -x "$NATIVE_SDK/llvm/bin/clang"
export NATIVE_SDK
cat > ohos-clang <<'CC'
#!/bin/sh
exec "$NATIVE_SDK/llvm/bin/clang" --target=aarch64-linux-ohos --sysroot="$NATIVE_SDK/sysroot" -D__MUSL__ "$@"
CC
chmod 700 ohos-clang
cp "$root/spikes/dual-core/main.go.fixture" main.go
export GOENV=off GOTOOLCHAIN=local GOWORK=off GOROOT="$PWD/go-src" GOCACHE="$PWD/cache" GOMODCACHE="$PWD/mod" GOPROXY=off GOMAXPROCS=4
export GOOS=openharmony GOARCH=arm64 CGO_ENABLED=1 CC="$PWD/ohos-clang"
cd mihomo
"$GOROOT/bin/go" mod verify
"$GOROOT/bin/go" build -p=4 -mod=readonly -trimpath -buildmode=c-shared \
  -ldflags="-buildid= -X github.com/metacubex/mihomo/constant.Version=v1.19.35 -extldflags=-Wl,-z,defs,-soname,libppmihomo.so" \
  -o ../libppmihomo.so ../main.go
