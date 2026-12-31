# sing-box 内核构建与适配

从仓库根目录按[源码构建步骤](../../../BUILD.md#从零源码构建)执行 [build_box.py](build_box.py)。[内核清单](../../../config/cores.json)固定构建入口、上游提交、工具链、补丁、构建标签、ABI 和共享库 SHA-256。

## 开发 Go 适配层

[adapter/](adapter/) 存放正式 Go 代码和包内测试。将 `SING_BOX_CLONE` 设为包含固定提交的 sing-box 仓库路径。使用满足该提交 `go.mod` 要求的主机 Go，开启 cgo，无需 OHOS Go 或 Native SDK。将 `EDITOR_WORK` 设为尚不存在且可以保留的目录，例如 `build/dev/sing-box-1`。

```sh
python3 native/cores/sing-box/build_box.py --prepare-dev \
  --box-source "${SING_BOX_CLONE:?}" --work-dir "${EDITOR_WORK:?}"
```

已经备齐依赖时追加 `--offline`。可用 `--bootstrap-root` 指定本次准备所用的主机 Go 根目录。脚本导出并修补固定源码，以其 `go.mod` 和 `go.sum` 生成本机开发模块，通过 `replace` 指向工作目录的 `box/`。生成的两个文件由 Git 忽略。保留该目录，切换上游版本、补丁或仓库路径后换一个新目录重新准备。无需自行维护依赖版本或执行 `go mod tidy`。

在编辑器中打开 `adapter/`，为 Go 工具设置生成的 `dev-env.sh` 中列出的变量。脚本复用主机 Go 的模块缓存与编译缓存，禁用模块下载、远程校验库和直接从版本库拉取依赖。建议在子 shell 中执行，避免影响其他工程。

```sh
(
  . "${EDITOR_WORK:?}/dev-env.sh" || exit 1
  cd native/cores/sing-box/adapter || exit 1
  go list -deps -test . >/dev/null && go test -count=1 session_owner.go session_owner_test.go
)
```

会话测试只依赖标准库。主机 CI 另用 [离线测试入口](tests/run_tests.py) 检查日志过滤与回调，日志测试中的替身仅用于主机测试。要运行适配包全部测试，在同一环境改用 `go test -count=1 -ldflags=-checklinkname=0 .`，首次会编译完整的主机依赖图。

## 构建与校验

正式构建始终在新的工作目录导出上游固定提交并打补丁，禁用外部 Go 工作区。以导出的上游模块为当前目录，按构建器 `FILES` 中的顺序直接读取生产文件，保持原有 cgo 主包和头文件入口。新增或移除生产文件须同步更新 `FILES`。开发模块不参与此过程。

| 模式 | 行为 |
| --- | --- |
| 默认 | 首次按[源码构建步骤](../../../BUILD.md#从零源码构建)提供 OHOS Go 源码和主机 Go 根目录。缓存命中且主机 Go 在 `PATH` 中时可省略 `--go-source`、`--bootstrap-root`。缺少的模块从 Go 官方代理获取。 |
| `--offline` | 禁止下载和工具链引导，缺少必要输入即停止。部分克隆需预先备齐固定提交的 Git 对象。可与 `--prepare-dev` 组合。单独使用仍会编译内核。 |
| `--plan` | 只用现有缓存，校验工具链、模块、进程查询实现及目标依赖，运行 `go build -n` 输出命令到 `logs/plan.txt`。不运行测试、不生成库，省略 `--expect-sha256`。 |
| `--cold` | 显式从零构建，工具链、依赖和编译缓存均在本轮工作目录。后续打包传入 `--module-cache <工作目录>/gopath/pkg/mod`。 |

### 缓存与工作目录

默认只复用本机可信的用户缓存。多个检出目录可自然共享缓存，各自保留开发模块、源码导出和构建产物。要复用另一份已编译的库和头文件，在当前检出目录[登记固定内核](../../../BUILD.md#登记与检查内核)。

| 内容 | 位置与校验 |
| --- | --- |
| Go 模块和主机编译结果 | 在隔离构建环境之前读取主机 `go env GOMODCACHE GOCACHE`，保留用户自定义路径。下载时使用上游校验值和公共校验库，离线和在线均运行 `go mod verify`。 |
| OHOS Go 工具链 | 专用缓存的 `toolchains/` 下按主机系统、架构和固定提交区分。成功构建后才发布，复用前核对身份记录、Go 可执行文件摘要、版本和 OHOS 目标。 |
| OHOS 交叉编译结果 | 专用缓存的 `build/` 下按工具链、SDK 路径与元数据、clang 版本和文件摘要区分，包含 CC 包装脚本。手工修改 SDK 头文件后可用 `--cold` 复核。 |

专用缓存默认位于 macOS 的 `~/Library/Caches/ProxyPane` 或 Linux 的 `${XDG_CACHE_HOME:-~/.cache}/proxypane`。可用绝对路径 `PROXYPANE_CACHE_DIR` 覆盖，仅影响 OHOS 工具链和交叉编译结果。将 `--work-dir` 放在缓存和源码目录以外。预演时把 `PLAN_WORK` 设为新的工作目录。

```sh
python3 native/cores/sing-box/build_box.py --plan \
  --box-source "${SING_BOX_CLONE:?}" --native-sdk "${NATIVE_SDK_ROOT:?}" \
  --work-dir "${PLAN_WORK:?}"
```

实际编译使用 `-trimpath` 和空的 `-buildid=`。传入 `--expect-sha256` 核对固定摘要，复编时同时比较 `artifacts/libppsingbox.so` 和 `artifacts/libppsingbox.h`。内核工作目录的 `manifest.json` 记录源码归档、会话包装、补丁和产物摘要。[应用构建清单](../../../docs/architecture.md#编译选择与版本)另用 `librarySha256` 标识实际打包的输入库。

## 会话包装（受控数据路径）

运行与离线校验共用平台方法集。上游新增的 `UnderAppStore()` 在 HarmonyOS 返回 `false`。当前上游只在 TUN 含 `loopback_address` 时查询该标记，[平台派生](../../../apps/harmony/vpn/singbox/InboundDerivation.ts)会报告并移除该字段。升级时须同时核对两条路径及上游对路由、DNS 和拒绝动作未知字段的严格校验。

[Go 会话包装](adapter/main.go)实现 `adapter.PlatformInterface`，通过 `box.New → Start → Close` 管理实例，并导出离线校验和运行控制接口。[会话所有者](adapter/session_owner.go)管理资源归属。TUN 副本、出站连接前保护回调的边界见 [M2-002](../../../docs/tasks/M2-002-session-coordinator.md)，平台日志回调写入[内存环](../../../docs/logging.md#诊断包)。

`with_clash_api` 提供 `PlatformLogWriter`，`with_utls` 支持 REALITY/uTLS 出站，`with_quic` 支持 Hysteria/Hysteria2、TUIC、QUIC/HTTP3 DNS 与 QUIC 传输。保留 `with_gvisor` 供对照，gVisor 默认端点在平台 TUN 上不可用。

升级上游时核对以下各项。完整源码构建运行全部检查，预演只检查其中的进程查询源码选择。

- [启动路由](adapter/routing.go)从 `pp-box-9` 起要求传入[配置和本次策略](../../../docs/architecture.md#路由与物理网络)，旧版原始配置不能直接传给该接口。`routing-test` 复用缓存目录，验证[上游恢复选择、模式和规则匹配](adapter/routing_test.go)，并检查策略失败时不会获取隧道。

- [鸿蒙 TUN 适配](adapter/harmony_tun.go)实现上游 `tun.Tun`。平台负责建隧道和路由，system 栈读写原始 IP 包。新版 sing-tun 的 Linux 构造器对外部 fd 强制执行 `TUNGETIFF`，实机返回权限错误。适配层使用非阻塞 fd 副本，交由入站的关闭流程释放，原 fd 仍由系统 VPN 管理。`tun-test` 用[数据报套接字](adapter/harmony_tun_test.go)验证无 Linux TUN ioctl 时的双向读写、关闭中断阻塞读，以及用原 fd 再次打开后的双向收发。离线配置校验不会打开隧道，升级后还须真机验证连接、收发、停止与重连。
- [默认网络补丁](default-network.patch)配合[网络监视器](adapter/network_monitor.go)。上游在 `Initialize` 保存初始接口，在 `PostStart` 根据当前网络暂停或唤醒，在 `Started` 启用异步更新。补丁保留物理网络类型，让运行中失网也经过上游的取消与串行重置流程。`monitor-test` 按上游完整启动顺序运行[回归测试](adapter/network_monitor_test.go)，区分初始无网与运行中断网，并验证网络恢复、仅更新 DNS 或计费标记时保留连接、同接口切网与重置互斥。预期行为见[物理网络快照与重置](../../../docs/architecture.md#物理网络快照与重置)。
- [进程查询补丁](process-lookup.patch)限制 OHOS 目标的源码选择。`process-sources` 用目标工具链和正式构建标签执行 `go list`，要求 `common/process` 选择 `searcher_stub.go` 并排除 Linux 查询器和 socket 诊断实现。复核上游对 `os.ErrInvalid` 的处理和[平台归属能力](../../../docs/research/harmony-process-lookup.md)。

## 历史验证范围

[1.14.13 补丁与构建复验](../../../docs/evidence/2026-12-31-sing-box-1-14-13.md)使用 `pp-box-8`。该记录中的库摘要、打包和覆盖安装结果不能证明 `pp-box-9` 已通过验收。复核时按[内核清单](../../../config/cores.json)核对受检 ABI 与库摘要。

[Go 工程布局与缓存复验](../../../docs/evidence/2026-12-31-sing-box-go-layout.md) · [构建入口迁移复验](../../../docs/evidence/2026-12-26-sing-box-builder.md) · [早期工具链复编](../../../docs/evidence/2026-10-08-repro-build.md) · [统一快照验证](../../../docs/evidence/2026-12-26-default-interface.md#统一快照与重置顺序) · [M1 历史探针](../../../spikes/sing-box/README.md)
