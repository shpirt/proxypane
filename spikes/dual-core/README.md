# M4-001 A · 双内核装载探针

只用于签名实验包。沿用 [API 26 探针](../harmony-vpn/README.md)的包名和工程模板，替换 UI、Extension 和 Native 入口。没有创建 TUN、接收外部配置或启动代理的入口。实验结论见[设备记录](../../docs/evidence/2026-12-17-dual-core-load.md)。

## 复现

从仓库根开始，准备已暂存的固定 sing-box、Native SDK 和独立空工作目录。使用已核验的上游源码，工具链仓库与 mihomo 仓库分别为 [OHOS Go](https://gitcode.com/openharmony-sig/ohos_golang_go) 和 [mihomo](https://github.com/MetaCubeX/mihomo)。具体提交由脚本检查。以下使用已有本机 Go 作为 bootstrap。

```sh
set -eu
export NATIVE_SDK='<Native SDK 根目录>'
python3 -B apps/harmony/build.py --core sing-box --check-only
w="$PWD/build/tmp/m4a"
mkdir -p "$w/host"
git archive e1d5c01:spikes/harmony-vpn | tar -xf - -C "$w/host"
git clone --no-checkout --filter=blob:none https://gitcode.com/openharmony-sig/ohos_golang_go.git "$w/go-src"
git -C "$w/go-src" checkout --detach d7907da022af654c5ddc24b49ecf639ed79b44a1
git clone --depth=1 --branch v1.19.35 https://github.com/MetaCubeX/mihomo.git "$w/mihomo"
(cd "$w/go-src/src" && GOROOT_BOOTSTRAP="$(go env GOROOT)" GOENV=off GOFLAGS=-p=4 GOMAXPROCS=4 GOCACHE="$w/cache" GOTOOLCHAIN=local bash make.bash)
(cd "$w/mihomo" && GOWORK=off GOMODCACHE="$w/mod" GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org go mod download)
sh spikes/dual-core/build_mihomo.sh
python3 -B spikes/dual-core/stage.py
```

若已有本轮校验过的实验库，可跳过两个 clone、bootstrap、依赖下载和内核编译。stage.py 在临时目录缺少库时读取 build/cache/m4-001/libppmihomo.so，校验实验专用摘要。源码或工具链变化后先重新复核摘要，不能用此库作为正式内核。

仅在隔离工程内配置匹配的开发调试签名。检查签名设备范围和包名，避免覆盖用户应用。勿把签名材料纳入源码。

```sh
(cd build/tmp/m4a/host && devecocli build --modules entry --build-mode debug)
python3 -B spikes/dual-core/verify.py
```

核对本次构建退出码、签名包摘要以及每个 ELF 的依赖。安装到专用设备，首次运行由操作者确认 VPN 授权。已有连接可能被中断。界面显示 Requested 只表示发起请求。

依次点 sing-box、mihomo、sing-box、Missing symbol、Wrong ABI、Concurrent、Check UI。每步从 hilog 标签 `PPDual` 读取新结果，检查上次 Extension 进程退出再进行下一步。每个新实例的初始映射掩码应为零。位 1 表示 sing-box，位 2 表示 mihomo。校验 `before/a/b/bound/after` 与[记录](../../docs/evidence/2026-12-17-dual-core-load.md)一致，并核实 UI PID 保持不变、每次 Extension 是新进程。无结果、进程崩溃或没有清理均不能算通过。并发项任一实现均可获胜，另一请求必须为 -2。

复现链接负对照时，只在临时副本中把 executor.ParseWithBytes 改回 config.Parse 并替换对应 import，保留链接器的 `-z defs`，应在链接时拒绝未解析引用。实验结束按[工作流](../../docs/workflow.md#验收记录与临时文件)回收临时工程。
