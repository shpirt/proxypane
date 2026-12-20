# M4-001 双内核实验探针

## A · 双内核装载

只用于签名实验包。沿用 [API 26 探针](../harmony-vpn/README.md)的包名和工程模板，替换 UI、Extension 和 Native 入口。没有创建 TUN、接收外部配置或启动代理的入口。实验结论见[设备记录](../../docs/evidence/2026-12-17-dual-core-load.md)。

### 复现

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

## B · 旧进程退出

沿用上方隔离工程、签名和两份固定库。构建前执行 `python3 -B spikes/dual-core/exit/overlay.py`，再按 A 的命令构建与校验。仅在探针无活动实例时覆盖安装。先完成授权，双击 Run B，观察 `PPExit` 和 `PPDual`。首个按钮自动重建界面组件，第二个按钮改为结束 UIAbility，需在 detach 后 15 秒内重新打开。界面重建后的 PASS 仅表示附着与后续切换完成，整轮还需核对[实验记录](../../docs/evidence/2026-12-17-dual-core-exit.md)中的顺序和负对照。

UI 和 Extension 分别写私有命令与回复文件，按启动令牌匹配。每个 Extension 只允许一次装载尝试，锁文件在试验期间不得删除或替换。正常路径由系统在进程退出时回收锁描述符。故障项会提前关闭锁描述符或让探针 Extension 自身以 73 退出。无有效停止指令时最多等待 15 秒后请求自停。遇到异常先检查探针进程与首个失败事件，不把延时、空进程列表或单独的锁释放当作放行条件。

## C · 离线校验子进程

从 A 的干净隔离工程和固定库开始。不要在执行过 C 的目录直接构建 A 或 B，C 会移除临时工程里的权限和 Extension 声明。

```sh
set -eu
python3 -B spikes/dual-core/offline/overlay.py
(cd build/tmp/m4a/host && devecocli build --modules entry --build-mode debug)
python3 -B spikes/dual-core/offline/check_hap.py
```

只安装到独立探针包。冷启动 EntryAbility，读取本轮 UI PID 的 `PPDual` 和 `PPOffline`。界面显示 started 只说明取得 PID。成功路径还须按此 PID 核对校验返回值、映射和子进程退出，详见[实验记录](../../docs/evidence/2026-12-17-dual-core-offline.md)。为复现设备限制，即使能力查询为 false 也会尝试一次启动。无日志时不能判断能力，冷启动复核。每次复测前停止探针，结束后回收临时工程。

## C · 同包两个 VPN Extension

准备与 A 相同的干净隔离工程和签名。运行 `python3 -B spikes/dual-core/two-vpn/overlay.py`，按 A 的方式构建并校验。解包检查 module.json 中两个 vpn 组件均为私有。仅在已授权探针且无活动 VPN 的测试机运行，不使用应用日常包。

冷启动后每轮只点一次。solo 单独启动第二组件。idle 先启动第一组件，确认就绪后再请求第二组件。tun 由第一组件建立仅限探针应用、仅路由测试地址 192.0.2.1/32 的 TUN 后再请求第二组件。第二组件从不创建连接。第一组件持有连接并调用 destroy 释放，两个组件分别请求自停。

对照 `PPPair` 中两个 onCreate 的 PID、启动结果和销毁顺序，同时采样 vpn-tun。等待本轮清理结束并核实无残留进程和隧道，再重新冷启动下一轮。若出现授权提示或未清理，停止实验并记录，不能把启动请求返回成功计为进程隔离成功。见[实测](../../docs/evidence/2026-12-17-dual-core-offline.md#补测二--同包两个-vpn-extension)。

## D · 应用重启换核

沿用 A 的干净模板、固定库、隔离签名和包检查。只需执行 `python3 -B spikes/dual-core/restart/overlay.py`（内部调用 B 的 overlay），再按 A 构建和验证。使用独立探针包，手动断开已有 VPN，保持解锁并允许探针 VPN 授权。该实验会改变系统 VPN 状态。不要将此入口移入发布包。

首次启动默认 sing-box，后续按探针私有文件选择。每次启动在 PPExit 日志查 D ui，确认旧 UI PID 已不存在且独占锁可获取。PPDual 的 case=1、2 分别调用 sing-box 指标和 mihomo 固定 YAML 解析。检查 before=0、after=case、b=-2、ok=1。界面重建或旧 PID 复用造成的阻断不算通过。分别验证：

- Switch UI 只更新私有选择并调用 ApplicationContext.restartApp。核对新 PID、目标库和进程锁。旧 UI 不依赖 onDestroy 清理。
- Rapid retry 在下一次启动后约 700 ms 再请求反向重启一次。记录结果，若系统拒绝，检查 retained 与实际装载一致。计时从系统首次重启成功算起，慢启动时可能已超出三秒，须核对时间和实际返回码。
- Switch with TUN 在当前内核下显式启动 VPN Extension，以相同选择运行 A 的内核入口。隧道只对本探针和文档保留地址设置路由，不转发。收到 ready 后发停止命令，等 destroy 完成、旧 PID 消失且锁可获取，再切换 UI。新 UI 不自动启动 VPN。间隔至少三秒再次点击验证反向切换，并再启动一次验证返回的内核。结束后核对探针 VPN 进程与隧道消失。

该实验仅覆盖主动操作的正常进程链与限频。探针的选择文件在同步异常时恢复，不能处理写完后进程意外死亡等崩溃窗口。记录的 PID 只用于同一次系统启动内的短期观察。测试前后不要复用仍有活动实例的探针工程。

## E · mihomo 离线解析

只运行[固定样例](validation/probe.go.fixture)。主机通过回环 HTTP 服务记录请求路径并返回空 404。设备使用回环地址的端口 0，无网络权限，无 VPN Extension。复用独立探针包名，覆盖前须确认该探针没有活动 VPN。

按 A 准备 Native SDK、同版本的两个源码检出及 bootstrap，工作目录换成全新的 `w="$PWD/build/tmp/m4e"`，模板目录换成 `"$w/app"`，下载 Go 依赖时使用 `GOMODCACHE="$PWD/build/cache/go-mod"`（从仓库根取绝对路径，再进入 mihomo）。跳过 sing-box 和 A 的 overlay。在模板上配置本地调试签名。从仓库根执行：

```sh
set -eu
p=spikes/dual-core/validation
sh "$p/build.sh" host
sh "$p/build.sh"
python3 -B "$p/package.py" stage
(cd "$w/app" && devecocli build --modules entry --build-mode debug)
python3 -B "$p/package.py" verify
hdc -t "$target" shell aa force-stop com.example.proxypane.vpnspike
hdc -t "$target" install -r "$w/app/entry/build/default/outputs/default/entry-default-signed.hap"
hdc -t "$target" shell aa start -a EntryAbility -b com.example.proxypane.vpnspike
hdc -t "$target" shell hilog -x -T PPValidate
```

为每台设备设置 target。只读本次启动时间与 PID 对应的新记录。每个进程只运行一轮，动态库随进程退出释放。冒号表示原始解码是否成功，等号表示完整解析结果。其后依次为临时目录条目数、GeoSite 文件、GeoSite 开关、运行模式是否与本次解析前一致、运行时 mixed-port。对照[观察表](../../docs/evidence/2026-12-18-mihomo-offline.md)判读，打包检查只验产物。

### E 补测 · 固定地理数据库

沿用 E 工程。优先按[实验 E 记录的三个资产 ID](../../docs/evidence/2026-12-18-mihomo-offline.md#补测固定地理数据库)定位原始输入。若原始资产不可获取，另建样本并记录新摘要，重新执行验收。也可将 [meta-rules-dat 发布资产](https://github.com/MetaCubeX/meta-rules-dat/releases/tag/latest) 的 geoip.dat、geoip.metadb、geosite.dat 放入仓库根下的 build/cache/m4e-geo。latest 会滚动更新，须匹配 [geo.sha256](validation/geo.sha256)，不匹配时不得沿用本轮结果。将 E 构建命令中的两次 build.sh 替换为以下命令，其余打包、验证及安装步骤不变。

```sh
sh "$p/build.sh" host geo
sh "$p/build.sh" device geo
```

探针将三份资源嵌入实验库，只对新建目录的私有副本执行替换与删除。读取本次 PID 的 geo2 行。每项按顺序记录解析结果、毫秒、Go 累计分配增量 MiB、解析结束时 Go 堆 MiB、目录仅含三份原始内容与否。changed 表示损坏样本被改写或读取不到。末尾为 GeoSite、GeoIP 启用标志及 geodata-mode。主机回环路径首段标识用例。参见[实测记录](../../docs/evidence/2026-12-18-mihomo-offline.md#补测固定地理数据库)。

## F · mihomo 最小控制能力

沿用 E 的工具链和隔离工程，无需地理数据库。用以下命令替换 E 的两次 build.sh 调用，再执行相同的 stage、构建、verify、安装和启动步骤。

```sh
sh "$p/build.sh" host control
sh "$p/build.sh" device control
```

核对主机输出与本次启动 PID 的 PPValidate 日志。仅完整的 `control PASS` 行表示所有断言通过，不能仅看退出码或包检查。强停探针后再启动，确认 PID 已变化并独立核对第二轮。详见[控制实验记录](../../docs/evidence/2026-12-20-mihomo-control.md)。
