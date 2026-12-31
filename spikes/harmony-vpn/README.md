# HarmonyOS Native / Go / VPN 探针

[M1-001](../../docs/tasks/M1-001-vpn-spike.md)、[M1-002](../../docs/tasks/M1-002-native-core-spike.md) 和 [M1-004](../../docs/tasks/M1-004-ipc-spike.md) 共用这个实验宿主。工程使用 HarmonyOS API 26 和 Stage 模型，包含一个 `entry` 模块，支持 `arm64-v8a` 手机和平板。构建时可选 `native-only`、`go` 或 `singbox` 模式，包内至多包含一个 Go 运行时库。实际模式由加载的 C++ 模块报告。设备覆盖范围按[验收与收尾](../../docs/workflow.md#验收与收尾)确定。

`com.example.proxypane.vpnspike` 是实验包名，不是正式应用标识。宿主提供三个独立实验页：

| 页面 | 组件与范围 |
| --- | --- |
| 标量 | C++ 正常/异常调用，以及 Go 模式的10项标量检查 |
| Go 会话 | `GoLifecyclePanel`，有界分配、GC、反向回调、跨线程交付与会话启停；需要 Go 模式 |
| VPN 会话 | `VpnProbePanel` 与 `ProbeVpnAbility`，授权、取消、受控 TUN 创建、本地 UDP 回送与清理观察；早期 native-only 和 go 模式均可用 |

以上为早期实验页。后续 singbox 模式接入受控 TUN 与保护路径，见 [direct 实验](../../docs/evidence/2026-09-29-singbox-direct.md)。正式应用构建见[根目录说明](../../README.md#从零源码构建)。

## 构建

需要 Python 3.9+、DevEco Studio 配套 API26 SDK 与 DevEco CLI。已核验环境版本见[平台研究](../../docs/research/platform-feasibility.md#开发工具与最小工程)。如 CLI 未自动发现安装位置，在执行环境中设置 `DEVECO_CLI_STUDIO_PATH`，指向 DevEco 的安装根或 `Contents` 目录；不要把本机路径写进工程配置。

从仓库根目录选择一种构建方式。Native-only 基准：

```sh
python3 spikes/harmony-vpn/build_probe.py --mode native-only
```

Go 模式先按 [Go 构建探针](../native-core/README.md) 生成固定来源的 `libppgoprobe.so` 和 `libppgoprobe.h`，再注入同一目录中的两个产物：

```sh
python3 spikes/harmony-vpn/build_probe.py --mode go --go-artifacts "<GO_BUILD_DIRECTORY>/artifacts"
```

`singbox` 模式使用[正式构建器](../../native/cores/sing-box/README.md#构建与校验)同一次构建生成的 `libppsingbox.so` 和 `libppsingbox.h`。[M1 配置校验探针](../sing-box/README.md)的同名库仅导出校验入口，缺少会话所需的 `PpBox*` 接口。

```sh
python3 spikes/harmony-vpn/build_probe.py --mode singbox --singbox-artifacts "<BOX_BUILD_DIRECTORY>/artifacts"
```

统一使用本目录脚本进行构建与模式切换。go 模式先检查输入文件、ELF64/AArch64/DYN、精确 SONAME `libppgoprobe.so`，以及生成头文件中的标量和完整会话 ABI：`PpGoAdd`、`PpGoSessionStart`、`PpGoSessionStartObserved`、`PpGoSessionNext`、`PpGoSessionCancel`、`PpGoSessionJoin`、`PpGoSessionRelease` 和 `PpGoSessionMetric`。旧标量阶段的库/头文件组合不满足会话 ABI，须重新构建，不能只补头文件。

输入检查后，将本探针输入复制到已忽略的 `.probe-inputs/`，记录摘要并选择模式；随后依次调用 `devecocli build clean` 与模块构建，检查最终 HAP 中的 Native 库清单。Native-only 会移除本探针先前的 Go 输入，最终包不得含 Go 库；Go 入口明确报未启用。未指定模式、缺少 Go 输入、SONAME 或头文件 ABI 不符都会失败，不能静默回退。头文件检查不替代实际链接、包检查或设备加载验证。

本探针的 [CMake](entry/src/main/cpp/CMakeLists.txt) 通过 `SHARED IMPORTED` 目标链接和打包所选库，禁用消费者构建 RPATH。`go` 模式要求 SONAME 为 `libppgoprobe.so`，`singbox` 模式要求 `libppsingbox.so`。最终仍需检查 ELF 的 `DT_NEEDED`、`RPATH/RUNPATH` 和 HAP。正式应用按[单核装载](../../docs/architecture.md#单核装载)在运行时加载内核。

仓库所附配置保留空的 `signingConfigs`，不引用签名配置。输出为 `entry/build/default/outputs/default/entry-default-unsigned.hap`；未签名产物不能作为装机成功的证据。构建脚本还从仓库复制 `modules/profile-store`。工程引用本地 Native 类型声明，`entry/oh-package-lock.json5` 固定该引用。SDK、CLI 缓存、生成头文件、库、日志和签名材料不入库。构建后可从 `spikes/harmony-vpn` 执行 `devecocli check lint`。

## 标量观察

取得适用调试签名并安装后，先确认 `probe-mode` 显示实际模块模式。模式 `go` 只代表编译时已启用 Go 路径，数值检查仍初始显示 `NOT RUN`。若动态加载失败，不能改用 C++ 计算结果冒充 Go。

Native-only 和 Go 模式均保留 C++ 基准：

1. 初始显示“尚未调用 Native”和调用次数 `0`。
2. 点击“调用 C++：20 + 22”，期望实际返回 `42`。
3. 点击“观察 NaN 拒绝”，期望 `add requires finite numbers` 异常；无关异常不算参数拒绝通过。
4. 点击“观察结果溢出拒绝”，期望 `Native sum is not finite` 异常。
5. 重复正常调用，确认仍返回 `42`。

Go 模式点击“运行 Go 标量检查（10 项）”。页面从实际调用或异常产生每行 `PASS/FAIL`，预期如下：

| 输入 | 预期 |
| --- | --- |
| `20, 22` | `42` |
| `2147483647, 2147483647` | `4294967294` |
| `-2147483648, -2147483648` | `-4294967296` |
| `0, 0` | `0` |
| `2147483647, -2147483648` | `-1` |
| `0.5, 1`；`2147483648, 0`；`-2147483649, 0`；`NaN, 0`；`Infinity, 0` | 精确参数异常 `goAdd requires finite int32 integers` |

所有合法结果都在 JavaScript 安全整数范围内。C++ 入口先验证参数数量、number 类型、有限值、整数及 int32 范围，再转换为 int32 调用 Go；Go 用 int64 求和。Native-only 的 `goAdd` 明确抛出未启用异常，界面不提供 Go 检查按钮。

通过 `tab-scalar`、`tab-go-session`、`tab-vpn-session` 切换实验页。标量页保留 `native-add`、`native-reject-nan`、`native-reject-overflow`、`native-attempts`、`native-result`，以及 `probe-mode`、`go-run-checks`、`go-runs`、`go-results`；Native-only 使用 `go-unavailable`。页面可滚动，重复检查可观察拒绝后是否仍能调用。标量阶段实测见[设备证据](../../docs/evidence/2026-09-22-native-probes.md)。

## Go 会话观察

在 Go 模式进入“Go 会话”，点击 `goLifecycleRun`，从 `goLifecycleResult` 读取实际观察。每组10轮：首轮立即取消，第2–9轮短时运行，第10轮故意让 ArkTS 回调抛出异常。每轮检查活动会话拒绝重复启动、旧 ID 停止请求被拒绝、停止完成后重复 stop 返回相同快照，以及80 ms内回调计数和快照不再改变。运行结果还应核对实际序列、独立 checksum、工作退出、队列释放及 `produced = delivered + dropped`，不能只读取完成轮数。

Go 生产者直接反向调用 C 函数指针，由 Native 校验参数；另一条链路经 Go channel → Native 消费线程 → TSFN 交付 ArkTS。两条链路的计数含义、所有权和停止条件见[会话边界](PROBE-CONTRACT.md#go-回调与停止)。内存/GC字段是有限实验的运行时观察，不代表全部内存释放或长期压力验收；会话停止不卸载 Go runtime。既有短会话结果见[异步会话证据](../../docs/evidence/2026-09-22-go-sessions.md)，完整运行时覆盖仍由 M1-002 承接。

## VPN 会话观察

以下步骤用于基础 UDP 回送实验。要测试 sing-box 的路由和出口保护，请参阅[探针会话约定](PROBE-CONTRACT.md#sing-box-会话singbox-模式)。

进入「VPN 会话」后，控制器注册授权观察器，页面显示实际授权、Extension 与 TUN 状态。实验地址为 `192.0.2.2/32`，路由为 `192.0.2.1/32`，`trustedApplications` 仅包含实验包名。TUN 采用非阻塞模式，MTU 1400，仅启用 IPv4，不设置默认路由或 DNS。点击本地回送按钮才会发送测试 UDP，实际路由和清理仍需外部观察。

| 控件 | 操作与需要观察的结果 |
| --- | --- |
| `vpn-start` | 请求授权并启动 Extension；分别记录授权结果、启动 Promise 与 TUN 创建，不将 Promise 成功显示为连接成功 |
| `tun-echo-send` | 当前 epoch 的新鲜快照确认 TUN reader 正在运行后，发送一次本地 UDP；等待真实回复或3秒截止，结果显示在 `vpn-status` |
| `vpn-stop` | 写入取消/停止意图；等待同一次启动的清理观察，再请求平台停止 Extension |
| `vpn-cancel-start` | 请求后立即取消；观察拒绝迟到启动或创建后进入清理，不允许取消被后续 start 覆盖 |
| `vpn-force-stop` | 显式请求平台停止；无法确认 fd 清理时保留 `UNKNOWN` 并阻止直接重启 |
| `vpn-status` | 读取同一次启动的快照、新鲜度和诊断；过期快照不当作实时存活证据 |

本地回送实验使用同模块 `filesDir` 下的命令、快照和 2 秒租约，文件中不传递 fd。Extension 保管 TUN 原 fd，仅在本进程借给 Native 回送入口或只读的 `inspectVpnFd` v2。后者的 7 个结果字段、关闭判据和身份连续性限制见[fd 观察约定](PROBE-CONTRACT.md#vpn-fd-观察)。`destroy()` 成功返回后仍需确认 fd 和系统接口已释放。

本地 UDP 回送的操作和观察顺序：

1. 请求创建 TUN，等待当前尝试的 `created` 快照和 `TUN` 诊断；授权或启动 Promise 成功本身不足以发送。Extension 调用 `tunEchoStart` 借出原 fd，Native 检查其已为非阻塞，以 `F_DUPFD_CLOEXEC` 持有副本，不修改原 fd 的文件状态标志。
2. 在 reader 的15秒期限内点击 `tun-echo-send`。UI 进程通过 Native 工作线程向 `192.0.2.1:39079` 发送本次 epoch marker；Extension 的 Native reader 只将符合固定 IPv4/UDP 格式、校验和与 marker 的报文写回 TUN，其它报文拒绝。回复必须来自同一地址/端口且 payload 完全相同；发送器在3秒内收口并关闭自有 socket，不访问外部 UDP 服务。
3. 对照 `sent/received/closed/error` 和 TUN 的 `readPackets/writePackets/rejectedPackets`。UI 的 `UDP exact reply PASS` 仅表示该次发送、精确回复和发送 socket 关闭；超时、非预期回复及错误保留 `FAIL`，初始状态为 `NOT RUN`。该结果不证明出口保护、TCP、sing-box 或完整资源清理。
4. 点击停止，观察 Native 先取消/唤醒、再在 async work 中 join 并关闭副本与唤醒 fd。Extension 确认 `activeWorkers=0`、`duplicateClosed=true`、`wakeClosed=true` 后才执行 platform destroy，并记录原 fd 的前后观察。15秒截止只终止读写，仍需此清理链；正常停止、租约过期和读写失败均进入清理。最后结合原 fd 的 `EBADF` 观察与系统接口/进程状态，未确认时保留 `UNKNOWN`。

上述为操作与判据，具体执行范围及结果见所属任务的设备证据。完整入口、快照校验、所有权和停止限制见[本地回送约定](PROBE-CONTRACT.md#受控-tun-本地-udp-回送)；主机替代资源测试不能替代商业 HarmonyOS TUN/`eventfd` 的设备验证。

切换实验页会销毁对应组件；当前组件离开时请求停止其 Go 或 VPN 实验会话，并停止续租/观察。这是探针的收尾行为，不是产品关于后台 VPN 的承诺，也不证明系统终止时执行了清理。具体构建与设备实验按[设备模板](../../docs/templates/device-evidence.md)记录在所属任务，未执行的场景保持 `NOT RUN`。
