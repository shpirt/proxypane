# M1-002：Go 桥接与 sing-box 最小流量

- 状态：done（M1 范围按 [ADR 0006](../decisions/0006-baseline-and-m1-scope.md) 收口；移出与转交事项见[完成结论](#完成结论)）
- 负责人：内核验证负责人；评审：独立技术审查
- 依赖：官方 Native SDK、固定 Go 移植工具链与 sing-box 源码供编译实验；真机桥接使用已有签名宿主；VPN 数据路径集成另依赖 [M1-001](M1-001-vpn-spike.md) 的 fd/保护实测契约
- 关联：[内核研究](../research/core-feasibility.md)、[架构](../architecture.md)、[当前家族与配置决策](../decisions/0003-clash-family-compatibility.md)

## 目标与范围

证明固定版本 Go runtime 与 sing-box 可以在目标 HarmonyOS 手机上通过受控 ABI 运行，并接入系统 TUN 完成最小代理流量。研究与记录先于完整业务开发。

允许修改 `spikes/native-core/`、`spikes/sing-box/`、候选内核清单、本任务、内核研究与脱敏证据；M1-001 的工程改动由协调者集成。非目标：Clash 衍生实现的正式接入、完整配置转换、商用性能宣传、公开发布、下载未知预编译内核作为发布依赖。本任务聚焦 sing-box 的 Go 桥接；输出的公共 ABI 不得要求其他实现使用 Go，clash-rs 等另行验证其语言运行时。

## 本轮实验

上一轮桥接与编译实验已交付：[固定产物桥接回归](../evidence/2026-09-27-bridge-recovery.md)和 [sing-box 编译证据](../evidence/2026-09-27-singbox-compile.md)。短会话与真实队列满、默认功能集合编译/链接分别通过；编译不代表运行。

- 问题：固定 sing-box 共享库能否在目标设备加载，并完成一次真实 `libbox.CheckConfig` 调用及返回。
- 前置：固定候选、已编译共享库与生成头文件；使用独立最小 Native 宿主，先核对固定无凭据配置的构造/清理边界及入口 ABI，不把两个 Go runtime 库装入同一进程。
- 最小实验：同一签名产物只装一个 sing-box 库，核对包内容和依赖；执行一次固定配置检查，观察 Native 返回、进程存活与崩溃日志，不连接 VPN、不产生代理流量。
- 出口：交付加载及调用结论；首个可复现加载/运行失败记录为 `FAIL` 并保存最小复现，最小定位后同产物或明确修复产物重放一次即收口。未执行项为 `NOT RUN`，不算任务完成。
- 非目标：不扩展功能 tags、TUN/保护、真实代理流量或完整 runtime 压力矩阵；后续数据路径集成仍依赖 M1-001 的实测契约。

本轮已交付：[真机加载证据](../evidence/2026-09-27-singbox-load.md)。固定平板产物完成一次真实调用并返回0，Native 日志和同进程存活支持该结果；上游忽略关闭错误，不能据0判定资源清理成功。后续入口见文末，完整验收不变。

## 全任务实验范围

以下覆盖完整任务验收；编译、桥接和平台契约按各自依赖推进，不能把全部运行时实验串行为 sing-box 编译前置。

1. 按[内核研究](../research/core-feasibility.md#ohos-go-来源与版本约束)中的发布线与开发线比较候选，固定 Go 移植提交及 sing-box 研究版本，记录 revision、补丁、sysroot/clang/libc、目标 ABI、宿主签名依赖和维护状态。源码核验的目标名是 `openharmony/arm64`，须再以实际工具链确认；不得把 `GOOS=linux` 输出当作成功证据。显式使用固定移植工具链与 `GOTOOLCHAIN=local`，不通过降低模块版本声明绕过不兼容。
2. 先编译/加载最小 Go 库，比较可维护的 c-shared/c-archive 路径；可复用 M1-001 的最小 Native 宿主，不等待其全部 VPN 实验完成。通过 Node-API → C → Go 调用与反向回调，验证 musl/TLS 初始化、线程、GC、cgo pointer、内存分配/释放、会话 stop 后无回调与再次启动。释放会话资源不等于卸载 Go runtime，不预设 dlclose/重新加载安全；这些运行时结论按实际覆盖范围用于后续运行与集成，不阻塞仅编译实验。
3. 固定 sing-box 候选版本，列出 libbox 平台接口、TUN/网络相关系统调用与所有出站拨号入口。最小编译可与运行时验证并行；只实现已需要的能力，对不支持接口明确报错/声明能力。
4. 依据 M1-001 选定的出口保护策略桥接openTun/network：process模式先证明宿主/Native覆盖范围并等待成功；socket模式逐拨号保护且不阻塞事件线程。取消/超时/死亡/晚返回不能放行联网或导致fd复用竞争，不能继承旧服务epoch的保护结果。
5. 使用不含真实凭据的测试配置模板、本地注入测试凭据，完成 TCP、UDP、DNS 与所声明 IPv6 策略。用受控服务器/路由观察确认出口，测量启动、吞吐、RSS 和耗电基线。
6. 注入保护失败、TUN创建失败、内核启动失败、网络丢失、停止中回调；验证不会未保护发送、重复关闭或遗漏释放。完成100次启停和后台/切网测试；单独杀Extension与杀entry主进程分别核验数据路径终止、系统资源回收与重启不自动重放，不能依赖onDestroy。
7. 记录补丁集与复现构建命令，固定清单，提出正式 ABI/adapter 方案及 go/no-go。

## 验收

- [x] 可从记录的源码与工具链重复产生可装机 Native 产物，版本/校验和完整（限 macOS arm64 构建主机与 Native SDK 26.0.0.105）。见[可复现构建证据](../evidence/2026-10-08-repro-build.md)。
- [x] 真机 Go 调用、跨线程回调与生命周期通过，错误路径有清理证据（[异步会话](../evidence/2026-09-22-go-sessions.md)、[桥接回归](../evidence/2026-09-27-bridge-recovery.md)）。长期内存压力移入 M2-002。
- [x] 系统 VPN TUN 与实际 sing-box 串通，IPv4 TCP/UDP/DNS 出口可观察（[direct](../evidence/2026-09-29-singbox-direct.md)、[VLESS](../evidence/2026-09-29-singbox-proxy.md)、[DNS/UDP](../evidence/2026-09-30-dns-udp.md)）。IPv6 的拒绝或阻断属平台项，转交 M1-001。
- [x] 运行时出站经逐 socket 保护：IPv4 下内核拨号、UDP、UDP DNS 与 DoH 引导、rule-set 下载、urltest 探测已覆盖，`protectProcessNet` 已排除（[保护覆盖](../evidence/2026-10-08-protect-coverage.md)）。其余内核协议按 ADR 0005 第 3 项只记录范围；IPv6 与切网后保护转交 M1-001；服务 epoch 门禁在正式协调器实现（M2-002）。
- [x] 91 轮控制模式 sing-box 启停无残留（[重复启停](../evidence/2026-10-09-repeat-cycles.md)）；连续 100 次启停属[发布前真机矩阵](../testing.md#真机最低验收矩阵)。切网转交 M1-001；后台为已接受的平台缺陷（[后台](../evidence/2026-10-09-background.md)）。
- [x] 源码与补丁可从固定提交重建，维护成本与切换条件已明确（[可复现构建](../evidence/2026-10-08-repro-build.md)、[维护状态](../research/core-feasibility.md#维护状态核验2026-10-08)、ADR 0005 第 4 项）。依赖许可清单/SBOM 移入 M2-001。
- [x] M1 结论见[完成结论](#完成结论)，均以真机证据判定。性能基线移入 M2-001。

## 验证记录

2026-09-22 已核验 OHOS Go 的来源入口、固定源码版本、移植分支关系及关键运行时/签名补丁，并区分 sing-box 根模块最低版本与上游构建所选版本。具体提交、源码定位、来源核验限制与结论统一见 [内核研究](../research/core-feasibility.md#ohos-go-来源与版本约束)；这些研究对象尚未写入 `config/cores.json` 作为构建锁。

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 主机 `go version`、`go tool dist list` | 已执行，见内核研究 | 标准 Go 工具链盘点，不代表 OHOS 移植可用 |
| 两个研究仓库中的 `git status --short --branch`、`git log`，sing-box 的 `git describe --tags --always` | `PASS` | 确认受检源码身份；源码结论依据固定上游提交 |
| Go 仓库中的 `git for-each-ref`、`git show <commit>:VERSION`、`git show <commit>:<源码路径>` | `PASS` | 读取研究表所列提交、构建矩阵和补丁 |
| `git merge-base --is-ancestor <151提交> <16提交>` 及反向检查 | 两次 exit 1，符合互不包含的检查结果 | 不能按分支编号认定补丁继承关系；完整提交见内核研究 |
| sing-box 固定提交的 `go.mod`、构建及测试 workflow | `PASS` | 区分最低版本与构建配置；未验证实际 CI 结果或穷举所有构建标签/依赖组合 |
| 固定源码导出及 `src/make.bash` | `PASS`，exit 0 | 用宿主 Go 1.26.5 darwin/arm64 bootstrap，得到 Go 1.26.7；实际目标列表包含 `openharmony/arm64` |
| `GOOS=openharmony GOARCH=arm64 CGO_ENABLED=1` 的 `go build -p=4 -trimpath -buildmode=c-shared -ldflags=-extldflags=-Wl,-soname,libppgoprobe.so` | `PASS`，exit 0 | Native SDK 26.0.0.105、clang 15.0.4、`--target=aarch64-linux-ohos --sysroot=<NativeSDK>/sysroot -D__MUSL__`；最终 int64 ABI 和 SONAME 重新编译通过，复用已建工具链 |
| 生成头文件、`llvm-readelf -h/-d`、`llvm-nm -D --defined-only`、`go version -m` | `PASS` | ELF64/AArch64/DYN；导出 `int64_t PpGoAdd(int32_t, int32_t)`；SONAME 为 `libppgoprobe.so`，`DT_NEEDED` 仅 `libc.so`，`FLAGS_1` 含 `NOW NODELETE`，不能由此推导卸载/重载安全 |
| 构建脚本目录保护负例 | `PASS` | 已存在目录被拒且哨兵不变；源 clone 内工作目录被拒且未创建 |
| Python 语法、`gofmt -d`、新增文件空白检查 | `PASS` | 仅源文件检查，不执行目标库 |
| 宿主 `build_probe.py --mode go --go-artifacts <GO_BUILD_DIRECTORY>/artifacts` | 首次 `FAIL`，修正后 `PASS` | 初次链接成功但 HAP 缺 Go 库；为 Go 库增加 SONAME 后以普通 CMake IMPORTED 目标打包，HAP 清单检查通过。处理依据见[打包边界](../research/core-feasibility.md#最小库与打包边界) |
| 宿主 Go → Native-only → Go 模式切换 | `PASS` | 每次显式选模式、clean 后构建。Native-only 包无 Go 库、消费者无 `PpGoAdd`/Go依赖；Go包恢复唯一目标库、未定义调用符号与按库名的依赖；两种模式均无 RPATH/RUNPATH |
| 宿主输入及模式负例 | `PASS` | 未指定模式、Go缺参数/文件、错误头文件ABI、无效ELF、旧无SONAME库及直接CMake缺模式均被拒绝；无效CLI输入未写入工程状态 |
| ELF 字符串表边界修正 | 修正前负例暴露缺陷，修正后 `PASS` | 独立审查发现 `DT_STRSZ=0` 仍通过；修正表长度/映射/终止符及关键标签唯一性。有效库通过、13项畸形输入和独立追加3项重复标签负例均被拒绝；只改校验helper，不影响既有有效产物 |
| 构建脚本及最终 ABI/ELF 独立审查 | `PASS`，无阻断问题 | 独立技术审查核对固定源码、离线环境、目录隔离、ABI 与产物哈希；另执行5个路径拒绝用例，均 exit 2 且未启动构建 |
| `python3 scripts/check.py`、`git diff --check`、入库内容复核 | `PASS`：23份Markdown、10份JSON、0错误；无空白或敏感内容问题 | 排除 `.cxx`、`.probe-inputs` 生成目录；临时夹具验证生成目录坏JSON被跳过、源码坏JSON仍被拒绝，不代表运行时验收 |
| Go 宿主签名安装、加载、标量与边界调用 | `PASS` | 同一 API26 真机两轮10项实际结果均符合预期；签名HAP、源码快照、具体值及清理见[设备证据](../evidence/2026-09-22-native-probes.md) |
| 宿主会话 race 测试与 C ABI 反向回调夹具 | `PASS` | 序列/checksum、互斥/再次启动、立即与背压取消、回调失败终止和 join 后静默；执行命令及边界见[异步会话证据](../evidence/2026-09-22-go-sessions.md) |
| 真机 Go 异步短会话 | `PASS` | 2026-09-22 执行两组各10轮，实际 Go → C 反向调用与独立 TSFN 交付；序列/checksum及停止后回调错误均为0，预期异常后可清理。2026-09-26复核的源码/库摘要和证据留存限制见异步会话证据 |
| 最终组合宿主回归 | `PASS` | 2026-09-26 在另一系统构建版本上补跑10轮 Go 短会话及原有标量检查；同一产物承载独立 VPN 实验，但未将 TUN 交给 Go，详见[组合设备证据](../evidence/2026-09-26-session-probes.md) |
| 该历史产物的完整线程/TLS兼容、长期GC/内存压力、多环境/环境退出、真机TSFN拥塞与启动失败、sing-box 流量及 c-archive 比较 | `NOT RUN` | 短会话和宿主夹具不能替代这些运行时及网络实验 |

构建固定 `151@957d11845bd3facef7ac2a1334bf77c40745ca4a`，未添加 runtime 补丁；原 clone 只读，导出、缓存与产物隔离。完整复现命令、环境参数及日志位置规则见[构建探针说明](../../spikes/native-core/README.md)。`GOTOOLCHAIN=local`、`GOENV=off`、`GOWORK=off`，不下载模块或修改全局 Go 配置。

以下标量阶段受检探针为 `3a230a2ccb703844490abcb8e96a9082ca00b308` 基线加当时未提交改动，build info 的 `vcs.modified=true` 与此一致。`main.go` SHA-256 为 `661aa2bce0dc6cd4ead1405c1845a6379df3b4e02f779e17c75c53520ea234d1`；标量输入先扩展至 int64 相加，覆盖全部 int32 范围，不跨 ABI 传递指针或资源所有权。该入口不是正式内核接口。后续异步会话另有源码与产物，见[异步会话证据](../evidence/2026-09-22-go-sessions.md#源码与构建)，不复用下列摘要代表新版本。

| 产物（相对构建工作目录） | SHA-256 |
| --- | --- |
| `artifacts/libppgoprobe.so` | `81e0f616f46b1f32a8b41ea6ce09977c2fe722af431f6873d8144354b465425b` |
| `artifacts/libppgoprobe.h` | `3d773b101d8b6942d36c139d0a01c4e0e3701a99f506fd8e7145fc27faf701d4` |

标量阶段宿主为显式 Go 模式；构建入口见[宿主说明](../../spikes/harmony-vpn/README.md)，以下为该阶段签名前产物，签名装机另按[设备证据](../evidence/2026-09-22-native-probes.md)记录：

| 产物（相对 `spikes/harmony-vpn/` 或包内） | SHA-256 |
| --- | --- |
| `entry/build/default/outputs/default/entry-default-unsigned.hap` | `18596e2750268154c84e579890e1805aae0eb342ddef5fa41b77e391c6de1557` |
| 包内 `libs/arm64-v8a/libnativeprobe.so` | `fbea8ef0170ab62e8baa7bd681281b102ee764b4d017f3148242ac935a709aad` |
| 包内 `libs/arm64-v8a/libppgoprobe.so`（SDK strip 后） | `b4e34a35bf9527e1b8767186a497dc06a579d8bc570578ea59c3db002d98f182` |

标量设备实验已按[设备证据](../evidence/2026-09-22-native-probes.md)记录。独立技术审查确认首次打包漏库和 ELF 输入边界问题均完成修正及对应复核；未发现该标量探针范围内的剩余阻断项。后续[异步会话证据](../evidence/2026-09-22-go-sessions.md)支持短时跨线程回调、GC与会话停止结论，未覆盖全部运行时失败路径；完整任务验收仍需剩余运行时、sing-box 与 VPN 证据。

## 本轮增量验证

2026-09-27 固定修复后的源码与签名包，在 API26 商业 HarmonyOS 平板完成普通和拥塞各10轮。实际触发 `napi_queue_full`，停止后工作线程归零、TSFN finalize 完成；序列错误、校验和错误、停止后回调、清理错误与非预期错误的计数均为0。宿主 race、C ABI 与12项 Native 故障用例通过；故意重用 deferred 的负对照被拒绝。精确环境、摘要、观察和限制统一见[桥接回归证据](../evidence/2026-09-27-bridge-recovery.md)。该结论不推广至多环境或环境退出。

同日固定 sing-box 候选完成 `experimental/libbox` 包编译与保留真实 `CheckConfig` 调用的 c-shared 链接，无源码补丁，模块锁文件未变。完整参数、功能集合、产物与复现见[编译证据](../evidence/2026-09-27-singbox-compile.md)；该编译实验未执行目标代码；同日后续独立加载结果见下。候选仍不是正式内核构建锁。

同日新增独立最小宿主，复用固定库/头且包内只有一个 Go runtime；实际 Native 工作线程调用 `CheckConfig` 并返回0，UI 展示同一结果，调用前后进程一致，崩溃报告相对安装前基线无新增。准备脚本的无效输入拒绝、Native 三项宿主失败注入与对应负对照通过。源码/包摘要、上游关闭错误边界、独立审查及未执行项见[加载证据](../evidence/2026-09-27-singbox-load.md)。

## 受控 direct 数据路径

2026-09-29 在平板完成一次受控 `Start → TCP → Close`，见 [direct 数据路径证据](../evidence/2026-09-29-singbox-direct.md)。包装 [`box_session.go.fixture`](https://github.com/shpirt/proxypane/blob/7fa8d803bc0559adf829dd26068e000043639617/spikes/sing-box/box_session.go.fixture) 直接实现内部 `adapter.PlatformInterface`：平台保管原 TUN fd、sing-tun 持有 `F_DUPFD_CLOEXEC` 副本；出站拨号的 `Control` 钩子在 connect 前经 Native 线程安全函数由 Extension 调用 `protect(fd)`，最多等待5秒且只有 resolve 放行。结果：UI 的 TCP 经 system 栈与 direct 出站到达公网端点并精确回显，保护请求1次且 resolve；45 秒后 `Close` 成功，原 fd 在 destroy 后为 `EBADF`。

实测接入条件：`PlatformLogWriter` 使固定上游强制创建 Clash API 服务，需 `with_clash_api`（未配置 `external_controller` 时不监听）；system 栈需要 VPN 路由覆盖 TUN 子网（`172.19.0.0/30`），否则回注握手不完成；gVisor 的 `fdbased` 端点因平台拒绝对 TUN fd 的 `fstat` 而启动失败；`TUNGETIFF` 未返回 `vpn-tun`，接口名改用平台固定值。以上只覆盖 IPv4 TCP direct，不含真实代理、UDP/DNS、失败注入或性能。

同日以产品负责人提供的 VLESS REALITY/Vision 节点完成代理出站，见 [代理数据路径证据](../evidence/2026-09-29-singbox-proxy.md)：应用 HTTP 请求经 TUN、system 栈与 `vless` 出站往返，到节点的拨号经平台保护放行，同一会话 direct 出站亦正常；该出站另需 `with_utls`。节点经 `aa start` 以 base64 本地注入并在入口校验，不入库、不记录内容。

2026-09-30 在手机上注入保护失败，见 [保护失败注入证据](../evidence/2026-09-30-protect-fault.md)：保护被拒绝、5 秒超时或晚到成功时，direct 拨号均在 connect 前失败，公网端点抓包无任何 SYN，sing-box 未出现自身 socket 回流入站，晚到的成功回执被计为迟到并丢弃；同机对照模式的受保护拨号可被抓包观察到。

同日由 Native 控制通道驱动的 sing-box 代理会话完成[组合验证](../evidence/2026-09-30-combined.md)：前台与后台返回后的代理/直连请求均成功，经控制通道停止时 sing-box `Close` 返回成功且保护请求全部 resolve，随后 VPN 与 fd 释放；持有 Go runtime 的 Extension 被 SIGKILL 后系统及时停止 VPN。

同日验证 DNS 引导与 UDP，见 [DNS/UDP 证据](../evidence/2026-09-30-dns-udp.md)：域名 Shadowsocks 节点的 UDP DNS 引导查询在发出前经平台保护；应用 UDP 经 TUN 直连与经 VLESS 代理均往返成功；UDP 经 Shadowsocks+obfs 节点无响应，归因于节点/插件不中继 UDP。

2026-10-08 在平板验证内核自身出站的保护覆盖，见 [保护覆盖证据](../evidence/2026-10-08-protect-coverage.md)：远程 rule-set 下载、urltest 探测（direct 与经代理）及 DoH 引导均在 connect 前经逐 socket 保护并实际到达公网端点；注入保护拒绝时 rule-set 下载失败使 sing-box 启动失败，端点无请求。对照 `protectProcessNet`（`create` 前或后调用）均 resolve，但同进程 Go socket 仍回流进入 TUN，不能作为出口保护；出口保护选定逐 socket 模式。另发现 libbox 在 `filesDir` 写入 `cache.db` 并跨会话复用 rule-set。

同日以 `spikes/sing-box/build_box.py` 验证可复现构建，见[可复现构建证据](../evidence/2026-10-08-repro-build.md)：以不同 bootstrap 版本重建的 OHOS Go 工具链逐字节相同；既有产物 `57ad86dd…` 除两个构建标识节外逐字节重现；加入 `-buildid=` 的新定版 `d128cca5…` 在两个工作目录逐字节一致，并在平板完成代理/直连的 HTTP 与 UDP DNS 冒烟。

## 数据路径接入准备（2026-09-27 调研，已部分实施）

2026-09-27 只读核对本地固定 `c82b9b8dc92e1495968a1e0835644e4ad6fc303b` 导出及其锁定依赖。以下是下一实验的候选接入条件，`Start`、平台适配和流量均为 `NOT RUN`；不冻结公共 ABI，也不改变当前 M1-001 本地回送实验或总验收。

- **真实启动入口：** 最小候选是注册 `include` 的各类 registry、将真实 `adapter.PlatformInterface` 放入 context，再调用 `box.New → Start → Close`，保留启动/关闭错误。libbox 的 wrapper 在 `NewCommandServer` 中注册；直接使用其命令服务器还会引入 Unix/TCP listener 和配置快照路径，须另行收敛。`CheckConfig` 不调用 `Start`，使用保护恒成功、TUN 不可打开的 stub，并忽略 `Close` 错误，不能把现有入口改名后当作运行适配。[Box context/生命周期](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/box.go#L73)、[libbox 命令入口](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/experimental/libbox/command_server.go#L52)、[检查 stub](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/experimental/libbox/config.go#L50)。
- **TUN fd 与关闭：** 上游 libbox `OpenInterface` 调用平台 `OpenTun` 后，先查询接口名，再 `dup`，把副本交给 `tun.New`；原 fd 不由该 wrapper 关闭。TUN inbound 的 `Close` 关闭栈及 TUN，锁定 sing-tun 的 Linux 实现最终关闭持有的副本。固定 OHOS Go 会选择 Linux 源文件，其中查名使用 `ioctl(TUNGETIFF)`；商业 HarmonyOS TUN 是否支持这一调用仍待验证。平台保管原 fd、Go 持有副本的候选方案须与 M1-001 的停止/销毁实测对齐，覆盖查名/复制/启动失败及停止并发，不能重复关闭已复用的 fd。[OpenTun/dup](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/experimental/libbox/service.go#L56)、[接口名查询](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/experimental/libbox/tun_name_linux.go#L13)、[锁定 sing-tun 的 fd 接管与关闭](https://github.com/SagerNet/sing-tun/blob/d67734281390215b3374cb26809b7fff5b5886cb/tun_linux.go#L53)。
- **最小配置候选：** 一个 IPv4 `tun` inbound，显式 `stack: system`、`dns_mode: disabled`、`auto_route: false`、`auto_redirect: false`，一个 `direct` outbound；路由仅放行受控 IPv4 地址/端口的 TCP，其余拒绝，不配置 DNS 劫持、远程规则、探测或缓存服务。地址/MTU 与系统 VPN 配置一致，应用白名单及目的路由继续由平台限定。默认 tags 的 system stack 要求首个前缀包含接口地址的下一地址，现有 `192.0.2.2/32` 不能直接沿用；例如 `192.0.2.1/30` 仅是待核对候选。该栈会在 TUN 地址创建 TCP listener，不能将 `Start` 当作无 I/O 的配置检查，也不能把 `dns_mode: disabled` 理解为全局禁用 DNS。[TUN 字段](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/option/tun.go#L15)、[system 地址要求与监听](https://github.com/SagerNet/sing-tun/blob/d67734281390215b3374cb26809b7fff5b5886cb/stack_system.go#L68)。
- **保护接入条件：** 常规拨号的 `Control → NetworkManager.ProtectFunc → libbox.AutoDetectInterfaceControl(fd)` 可接逐 socket 保护，但需 `route.auto_detect_interface: true`，并避免 `route.default_interface` 及出站显式接口/本地地址绑定绕开该分支；还需真实接口列表、默认接口监视器及其关闭回调。API26 的 `protect(fd)` 返回 Promise，必须在所属 ArkTS 线程调用，并在 Go 工作线程等待明确结果后才放行拨号；TSFN 入队成功不是保护成功。socket fd 在回调期间为借用，不能转移关闭权或在异步保护未结束时允许复用。取消、超时、晚返回和旧 epoch 仍按[平台契约研究](../research/platform-feasibility.md#tun保护与-native-桥接边界)验证；`protectProcessNet` 能否替代逐 socket 模式仍取决于实测覆盖。[dialer 门槛](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/common/dialer/default.go#L86)、[平台回调](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/experimental/libbox/platform.go#L5)。
- **不能声称所有出站已覆盖：** 常见默认 tags 协议、显式 TCP/UDP DNS、规则下载及 URLTest 可追到统一 dialer/所选 outbound，但这不是逐协议运行证明。mDNS 自建 socket 仅绑定接口；独立 libbox STUN、网络质量及 HTTP 辅助入口使用系统网络，不能自动继承上述 hook 结论。首轮只启用受控 IPv4 TCP，不调用这些辅助入口；后续扩展须重新列出全部网络发起者，以实际出口和保护失败无外发验证覆盖，不能以绑定接口替代 protect 证据。[mDNS socket](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/dns/transport/mdns/mdns.go#L242)、[独立 STUN](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/experimental/libbox/stun.go#L19)、[独立 HTTP](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/experimental/libbox/http.go#L78)。

先取得 M1-001 的 TUN 读写退出及保护完成契约，再做一次受控 `Start → TCP → Close`；首个可复现接口名、地址、保护或启动阻断只作最小定位与一次重放后收口。该实验即使通过，也仅建立 direct 数据路径基线，不能替代真实代理、UDP/DNS、手机、长期与失败矩阵验收。

## 风险、阻塞与下一步

已确认的限制：研究中的 OHOS Go 1.24.5 快照不满足当前 sing-box 候选的根模块版本要求；1.26 移植候选已支持上述最小库和编译实验。不同候选包含不同运行时和签名补丁，维护主体、发布状态及未修复问题清单仍待核验。长期内存压力、目标启动失败、多环境与环境退出仍未验证，单次配置检查成功不代表实例 Start、真实平台回调、资源关闭或代理数据路径可用。

受控 direct 与 VLESS 代理数据路径已在平板通过。保护拒绝/超时/晚到已验证不外发，DNS 引导与 UDP 已验证。rule-set 下载、urltest 与 DoH 的逐 socket 保护覆盖已验证，`protectProcessNet` 已排除。剩余事项按 ADR 0006 移出或转交，见下文完成结论。

## 完成结论

2026-10-11 按 [ADR 0006](../decisions/0006-baseline-and-m1-scope.md) 收口。固定 sing-box 候选经 OHOS Go 1.26 移植可复现构建，在 API 26 真机的 VPN Extension 内承载 direct、VLESS、Shadowsocks 的 IPv4 TCP、UDP 与 DNS 引导；内核自身出站经逐 socket 保护，保护失败不外发限 IPv4 TCP 类拨号（UDP 与 UDP DNS 的失败路径未执行，见 [M1 Go 复核](../reviews/2026-10-11-m1-go-review.md#进入-m2-的条件) C4）。结论汇总见[内核事实索引](../research/core-feasibility.md#已证实事实索引m1)。审查：执行者自查，结论限于各证据的观察范围；M1 Go 复核时独立复核。

| 事项 | 去向 |
| --- | --- |
| 拨号进行中停止内核；`cache.db` 位置与清理归属；Go runtime 长期内存压力；服务 epoch 保护门禁 | M2-002 会话协调器与平台契约 |
| 性能基线（启动、吞吐、RSS、耗电）；依赖许可清单/SBOM | M2-001 正式工程与编译隔离 |
| IPv6 拒绝或阻断；切网后保护 | M1-001 |
| 连续 100 次启停 | 发布前真机矩阵 |
