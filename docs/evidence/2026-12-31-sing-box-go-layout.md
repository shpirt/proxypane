# sing-box 适配层的 Go 工程布局与缓存复用

关联 [M2-001](../tasks/M2-001-project-baseline.md)。2026-12-31，先在 `9eb317d` 的隔离副本上对照三种布局，再在同一基线的工作树中迁移源码、改造构建器并离线复验。登记产物未改动。

## 对象与方法

macOS 27.3.1 arm64，主机 Go 1.27.4，gopls 0.25.0，Native SDK 26.0.0.105。采用该提交的[内核清单](../../config/cores.json)和[构建器](../../native/cores/sing-box/build_box.py)固定的 sing-box 1.14.12、OHOS Go 1.26.7、两份补丁与四个构建标签。首次准备曾构建工具链并联网补齐模块，在内核编译前停止。续验复用本地缓存，设置 `GOPROXY=off`、`GOTOOLCHAIN=local`、`GOENV=off`、`GOVCS=*:off`，仅工作区方案启用 `GOWORK`。

1. 沿用构建器的固定源码导出和补丁步骤。基准为构建器生成的四个 Go 输入。候选目录分别放入相同字节的 `main.go`、`session_owner.go`、`network_monitor.go`、`harmony_tun.go` 以及后三者对应的测试。主文件来源为 `box_session.go.fixture`。依赖 Python 替身的日志测试单独保留，未混入包测试。
2. 对照三种包布局。工作区使用最小适配模块和打补丁的上游模块，`go.work` 同时包含二者。独立模块复制上游 `go.mod` 与 `go.sum`，用 `go mod edit` 改模块名、增加对固定版 sing-box 的依赖和指向补丁目录的本地 `replace`。第三种将适配目录作为补丁目录下的普通子包。主机以 `go list -mod=readonly -deps -test -tags="$TAGS" .` 检查测试包解析。
3. 另以补丁目录为工作目录、关闭工作区，按基准文件顺序直接传入独立模块的四个绝对文件名。所有入口使用 OHOS Go、`GOOS=openharmony`、`GOARCH=arm64`、`CGO_ENABLED=1` 和构建器的 CC 包装，执行 `go list -mod=readonly -deps -json -trimpath -buildmode=c-shared -tags="$TAGS"`。分别核对主包、依赖包路径及选入文件名，再将外部模块版本与上游 `go.sum` 的校验值同登记库 `go version -m` 记录逐项对照。
4. 对基准和直接传文件两种入口，在构建器的 `c-shared` 命令中加入 `-n`，固定同一输出路径，仅替换两份计划中各自的适配源码目录前缀再逐字节比较。未执行编译或链接内核的命令。

## 观察

| 检查 | 观察 | 结果 |
| --- | --- | --- |
| 缺缓存对照 | 以主机公共模块缓存、项目原 SBOM 缓存分别离线解析上游 `./route`，两者均报告缺少所需模块并停止，未回退联网 | PASS |
| 复用准备好的缓存 | 工具链按宿主平台和上游提交分目录存放。移出临时目录后，工具链版本、目标支持、模块校验和离线解析均符合预期 | PASS |
| 三种包布局 | 补齐缓存后均可解析主机测试包。首次使用工作区时，单靠上游模块缓存缺少额外的 `google.golang.org/genproto` 根模块，补齐后 `go.work.sum` 增加一条记录，该根模块未进入目标依赖 | PASS |
| 编辑器 | 独立模块中 `gopls check` 检查四个生产文件无诊断，`gopls definition` 可从 `box.New` 跳到本地补丁目录的 `box.go` | PASS |
| 会话测试 | 主机复用已有 `GOCACHE`，按相同标签执行两轮 `go test -x -count=1 -v session_owner.go session_owner_test.go`，每轮 8 项，均重新链接、执行测试，未调用 Go 编译器 | PASS |
| 目标依赖 | 三种包布局与直接传文件均与基准的 767 个依赖包及所选文件名一致。72 个外部模块的版本与校验值均匹配登记库 | PASS |
| 构建入口 | 按包加载会改变主包路径。直接传文件保留 `command-line-arguments`、文件顺序和归一化后的命令计划。`build.py --core sing-box --check-only` 确认现有输入仍匹配固定摘要 | PASS |

## 正式入口复验

选用独立开发模块。正式构建在隔离的上游补丁目录中按文件列表读取同一批源码。编辑器导航与定向 Go 测试在源码迁移时执行。切换到用户缓存后，复验了开发模块生成、依赖解析、目标命令计划与许可清单。[构建说明](../../native/cores/sing-box/README.md)记录了开发模块生成、预演与缓存使用方法。

| 检查 | 观察 | 结果 |
| --- | --- | --- |
| 用户缓存 | 本机一次性复制已验证的 OHOS Go 工具链。将旧模块缓存的 `cache/download` 作为本地文件代理，按上游 `go.mod` 补齐用户缓存中缺少的 60 个模块。184 个直接或间接依赖均已就绪，离线 `go mod verify` 通过，固定模块文件未变。旧缓存保留，构建器不含迁移逻辑 | PASS |
| 迁移与编辑器 | 四个生产文件和三个测试文件与迁移前逐字节相同。`--prepare-dev --offline` 使用已有缓存生成开发模块。加载 `dev-env.sh` 后，`go list -deps -test .` 成功，`gopls check` 检查七个文件无诊断，`box.New` 定位到本地补丁源码 | PASS |
| 定向 Go 回归 | 在开发模块执行 8 个会话测试。另用 [主机入口](../../native/cores/sing-box/tests/run_tests.py)执行 `go vet`、会话与日志回调测试 | PASS |
| 目标预演 | `--plan` 复用已有 OHOS Go 和模块缓存，无下载或工具链引导。主包及 767 个依赖解析成功。与原始四文件副本对照，归一化目录后两份 `go build -n` 命令计划一致 | PASS |
| 固定输入与许可 | `apps/harmony/build.py --core sing-box --check-only` 检查现有库和头文件。用该库运行 `apps/harmony/sbom.py`，分别使用默认用户缓存和 `--module-cache` 指定的原项目缓存。固定 `SOURCE_DATE_EPOCH` 后两份 SPDX 文件逐字节相同，均识别 72 个 Go 模块的许可 | PASS |
| 离线源码导出 | 以纯本地 Git 仓库创建缺少文件对象的部分克隆。启用离线环境后，`git archive` 报告缺少对象并停止。允许本地文件协议后，Git 自动补齐对象，导出成功 | PASS |
| 开发环境隔离 | 显式指定主机 Go 根目录离线准备，在设置了 `GOPRIVATE=*`、`GONOPROXY=*` 和 `GOPROXY=direct` 的子 shell 加载生成的环境。核对离线变量及两个缓存路径，解析主机测试依赖并确认 `replace` 指向本次补丁目录 | PASS |
| 构建脚本 | `python3 -B -m unittest discover scripts/tests` 共 183 项。[构建器测试](../../scripts/tests/test_build_box.py)覆盖 macOS 和 Linux 路径选择、主机缓存复用、冷构建隔离、并发发布后复核、损坏拒绝、SDK 变化、预演、保留路径、离线变量、非普通文件和暂存写入失败。[应用构建测试](../../scripts/tests/test_build_app.py)核对默认缓存、显式路径优先及缺少 Go 时的处理。工具链引导与内核编译使用替身 | PASS |

## 限制

Linux 实机验证、完整适配包测试、真实冷构建、目标编译缓存命中率、新库和头文件的逐字节复现、应用构建及真机行为均为 `NOT RUN`。预演只验证输入与命令计划。下次实际重建内核时仍需核对产物摘要。
