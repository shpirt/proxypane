#!/bin/sh
# From the repo root with A's pinned source checkouts and Go toolchain under build/tmp/m4e.
set -eu
root=$PWD
cd build/tmp/m4e
test "$(git -C mihomo rev-parse HEAD)" = af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0
test -z "$(git -C mihomo status --porcelain)"
test "$(git -C go-src rev-parse HEAD)" = d7907da022af654c5ddc24b49ecf639ed79b44a1
export GOMAXPROCS=4 GOWORK=off GOENV=off GOTOOLCHAIN=local GOPROXY=off
export GOMODCACHE="$root/build/cache/go-mod" GOROOT="$PWD/go-src" GOCACHE="$PWD/cache"
for f in probe host device; do cp "$root/spikes/dual-core/validation/$f.go.fixture" "$f.go"; done
if [ "${2:-}" = geo ]; then
  src="$root/spikes/dual-core/validation"
  mkdir -p geo
  cp "$root/build/cache/m4e-geo/"geoip.dat "$root/build/cache/m4e-geo/"geoip.metadb "$root/build/cache/m4e-geo/"geosite.dat geo/
  (cd geo && shasum -a 256 -c "$src/geo.sha256")
  cp "$src/geo.go.fixture" probe.go
elif [ "${2:-}" = control ]; then
  cp "$root/spikes/dual-core/validation/control.go.fixture" probe.go
elif [ -n "${2:-}" ]; then
  echo "unknown fixture" >&2
  exit 1
fi
cd mihomo
"$GOROOT/bin/go" mod verify
if [ "${1:-}" = host ]; then
  exec "$GOROOT/bin/go" run -mod=readonly ../probe.go ../host.go
fi
: "${NATIVE_SDK:?Set NATIVE_SDK}"
cat > ../ohos-clang <<'CC'
#!/bin/sh
exec "$NATIVE_SDK/llvm/bin/clang" --target=aarch64-linux-ohos --sysroot="$NATIVE_SDK/sysroot" -D__MUSL__ "$@"
CC
chmod 700 ../ohos-clang
export GOOS=openharmony GOARCH=arm64 CGO_ENABLED=1 CC="$PWD/../ohos-clang"
"$GOROOT/bin/go" build -mod=readonly -trimpath -buildmode=c-shared \
  -ldflags="-buildid= -X github.com/metacubex/mihomo/constant.Version=v1.19.35 -extldflags=-Wl,-z,defs,-soname,libppvalidate.so" \
  -o ../libppvalidate.so ../probe.go ../device.go
