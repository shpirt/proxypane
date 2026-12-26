# HarmonyOS 平台可行性

## 当前依据

- 支持范围和分发入口见[安装说明](../../README.md#安装与首次连接)。启动授权、进程锁和服务退出以[控制连接与退出](../architecture.md#控制连接与退出)及 [M4-007](../tasks/M4-007-core-runtime.md) 为准。
- 系统日志与应用诊断的边界见[日志指南](../logging.md)。网络和生命周期的实测范围见[设备回归](../evidence/2026-11-26-m2-device-regression.md)。
- 下方 M1 表中“内核无需监视或重新绑定接口”的适用范围仅限[手机切网后新建的受保护连接](../evidence/2026-10-11-phone-platform.md)。内核仍需接收[默认接口变化](../architecture.md#物理网络快照与重置)。[平板 Wi-Fi 对照](../evidence/2026-12-26-default-interface.md)显示，即使连接可用，缺少默认接口仍会影响周期测速。
- 分应用名单在平板 `WEB-W00`（HarmonyOS `7.0.0.111` API 26）上的自身包名要求（2026-12-25～2026-12-26 核验）：保持 `stack: "system"` 不变时，`VpnConfig.trustedApplications`（`only`）不包含应用自身包名会复现 DNS UDP 进 VPN 而 TCP 未进 VPN（单进程应用 `com.example.proxypane.lanclient` 与华为浏览器均如此），`blockedApplications`（`except`）包含自身时，未被排除的测试应用 `lanclient` 无法完成 TCP 转发。已改由应用侧按运行时 `selfBundle` 在 `only` 自动包含自身（上限 `255` 个其他应用）、在 `except` 显式拒绝自身（上限 `256`）。`2026-12-25` 原 `T3` 用例因 `bypass` 为空已补充勘误（见[平板综合验收勘误](../evidence/2026-12-25-tablet-acceptance.md#勘误2026-12-26)），完整复测见[分应用自身包名修正与真机复测](../evidence/2026-12-26-app-proxy-self-bundle.md)。
- 调试证书签名 Release 包的跨版本差异（2026-12-25 核验）：`app.debug: false` + 调试证书组合在手机 `SGT-AL00`（`7.0.0.130`）上连接正常（见[手机 Release 启动准入](../evidence/2026-12-25-release-vpn-admission.md)），但在平板 `WEB-W00`（`7.0.0.111`）上无论覆盖安装或卸载重装均在 `:vpn` 稳定报 `bind/listen control socket errno=13`，同源 Debug 包正常（见[平板综合验收](../evidence/2026-12-25-tablet-acceptance.md#2-release-与-debug-控制套接字建立对照)）。
- [0.1.7 分发包实测](../evidence/2026-12-25-v017-distribution.md)记录了同一平板上两种 GitHub 构建使用调试签名后的 VPN 启动结果，以及 AppTest 版的表现。

## 立项与 M1 调查

初查日期为 2026-09-22。下文的待验证项和平台观察按各节所列设备、系统构建与核验日期解读。

## 已证实事实索引（M1）

商业 HarmonyOS 7.0 / API 26 真机、IPv4 上的实测事实；条件与限制见各证据。后续变化见[当前依据](#当前依据)。

| 事实 | 设计影响 | 证据 |
| --- | --- | --- |
| 授权后 VPN 可创建/停止，同进程 Native 可读写并释放 TUN | — | [TUN 回送](../evidence/2026-09-27-tun-echo.md) |
| 逐 socket `protect` 使 Native socket 绕过 VPN；注入的拒绝、超时、晚到均不外发 | 保护未确认不放行 | [TCP 保护](../evidence/2026-09-29-tcp-protect.md)、[保护失败](../evidence/2026-09-30-protect-fault.md) |
| 未经 `protect` 的 Native socket 按接口绑定（`SO_BINDTODEVICE`/`SO_BINDTOIFINDEX`）到 `wlan0` 后，TCP、UDP 单播与组播都经物理网络外发、不进入 TUN；只绑定源地址仍进入 TUN；绑定不存在的接口返回 `ENODEV`；应用无需特权 | 内核按接口绑定的路径（`bind_interface`、`local` DNS 的 mDNS）不回环；绑定地址选项会回流，须拒绝；IPv6、蜂窝待验证（M2-002） | [接口绑定](../evidence/2026-10-13-bind-escape.md) |
| `protectProcessNet` 返回成功但不保护同进程 Native socket | 不使用（[ADR 0005](../decisions/0005-egress-protection-and-core-toolchain.md)） | [保护覆盖](../evidence/2026-10-08-protect-coverage.md) |
| `protect` 对非 socket 描述符与已销毁的 connection 仍 resolve | 停止开始后由会话门禁拒绝保护请求 | [重复启停](../evidence/2026-10-09-repeat-cycles.md) |
| 91 轮启停无 VPN、TUN 或 Extension 残留 | — | [重复启停](../evidence/2026-10-09-repeat-cycles.md) |
| 拒绝授权安全，再次启动重新弹窗，拒绝原因只能从授权回调得知；首次允许后系统重建的 Want 不含调用方参数；未找到撤销入口，卸载清除授权 | 当时采用私有存储交付，后改为[控制通道](../decisions/0007-control-channel-v2.md) | [授权](../evidence/2026-10-09-authorization.md) |
| 须设置 `dnsAddresses` 应用解析才经隧道；VPN DNS 否定、错误或无应答时系统改用 VPN 之外的 DNS | 拦截须用肯定答复；查询名可能泄漏 | [VPN DNS](../evidence/2026-10-09-vpn-dns.md) |
| entry 死亡时系统停止 VPN 并结束 Extension；Extension 单独死亡时 VPN 停止、UI 存活；重开不自动连接 | [章程](../project-charter.md)约束 6 | [控制 IPC](../evidence/2026-09-30-control-ipc.md)、[Native 服务端](../evidence/2026-09-30-native-control.md) |
| UI 短时后台（20 秒）与 IPC 断开时 VPN 持续 | — | [控制 IPC](../evidence/2026-09-30-control-ipc.md) |
| UI 在后台时系统可单独终止 Extension，VPN 断开且无回调 | 已接受的平台缺陷，UI 如实显示，系统更新后复测 | [后台](../evidence/2026-10-09-background.md) |
| ArkTS `LocalSocketServer` 结束已接受连接后系统线程忙循环 | 服务端用 Native `AF_UNIX` | [控制 IPC](../evidence/2026-09-30-control-ipc.md) |
| Native `AF_UNIX` 服务端 + `LocalSocket` 客户端：`SO_PEERCRED` 身份、握手、快照+事件、慢消费者隔离 | 首个控制传输 | [Native 服务端](../evidence/2026-09-30-native-control.md)、[事件](../evidence/2026-09-30-control-events.md) |
| 去重窗口、3 秒截止、迟到回复不作为结果；ArkTS `LocalSocket` 关闭后占用线程至 GC | 客户端复用连接，重连间隔约 500 ms 并退避 | [控制命令语义](../evidence/2026-10-09-control-semantics.md) |
| 已有其他 VPN 时 `create` 被拒（`vpn exist already`） | UI 提示先断开其他 VPN | [组合](../evidence/2026-09-30-combined.md) |
| 局域网目的不受 VPN `/32` 路由约束 | 保护验证使用公网端点 | [TCP 保护](../evidence/2026-09-29-tcp-protect.md) |
| 平台拒绝对 TUN fd 的 `fstat` | gVisor 端点不可用，用 system 栈 | [direct](../evidence/2026-09-29-singbox-direct.md) |
| `protect` 作用于 `F_DUPFD_CLOEXEC` 副本时覆盖原 socket | 保护桥接只交出副本，迟到的保护不触及复用的描述符号（[ADR 0007](../decisions/0007-control-channel-v2.md)） | [控制通道 v2](../evidence/2026-10-11-control-v2.md) |
| Extension 不创建 VPN 时可存活（已测 120 秒，UI 前台），并能自行调用 `stopVpnExtensionAbility` 结束 | 启动经控制通道完成，空闲上限后自停（ADR 0007） | [控制通道 v2](../evidence/2026-10-11-control-v2.md) |
| ArkTS `LocalSocket` 客户端实例在约百次重连后可能失去接收（间隔 500 ms 亦然），新实例立即可用 | 请求超时后以新实例重连；M2-002 评估 Native 客户端 | [控制通道 v2](../evidence/2026-10-11-control-v2.md) |
| Wi-Fi 与蜂窝互切时 VPN 会话保留，切网后新建的受保护连接经当前网络外发 | 内核无需监视或重新绑定接口 | [手机平台](../evidence/2026-10-11-phone-platform.md) |
| 熄屏 125 秒（充电中）会话、Extension 与 UI 进程保留 | — | [手机平台](../evidence/2026-10-11-phone-platform.md) |
| VPN 可接管 IPv6：IPv6 路由以 `fe80::` 为网关时流量进入 TUN，保护对 IPv6 socket 生效，`::/0` 可阻断；以 `::` 为网关的路由被操作系统内核拒绝（`EINVAL`），而 `create` 成功、连接属性仍列出该路由；未声明 IPv6 时 IPv6 绕过 VPN | 始终声明 IPv6，启动后核对路由生效（[ADR 0008](../decisions/0008-ipv6-bypass.md)） | [手机平台](../evidence/2026-10-11-phone-platform.md) |
| 授权弹窗不能用返回键关闭；取消时 Promise 无错误值地被拒绝且不启动 Extension；放弃后的迟到同意只启动空闲 Extension | UI 自行提供放弃路径，放弃后不发送 `start` | [手机平台](../evidence/2026-10-11-phone-platform.md) |

尚未验证：切网时既有连接的行为、飞行模式与无网恢复（M2-002）；经代理节点承载 IPv6、Wi-Fi 下的 IPv6 与其它系统构建上的 IPv6（M3-003）；未充电或更长时间的熄屏与系统回收触发条件。

## 立项判断

**具备开展原生 VPN 客户端 POC 的官方 API 基础；各内核原生移植、后台持续运行和公众发行资格仍需分别取得证据。** 推荐以 ArkTS/ArkUI、Stage 模型和 VpnExtensionAbility 承载应用及 VPN 生命周期，使用 Node-API/C ABI 对接内核。此技术组合是项目方案，不是华为对 sing-box、mihomo 或 clash-rs 的兼容认证。下文 Go 调查针对首个 sing-box 实现，不能替代其他语言实现的运行验证。

HarmonyOS、OpenHarmony 和 Android 分别核验。OpenHarmony 示例可以帮助理解接口，不能证明相同二进制、系统调用、签名或商店规则适用于商业 HarmonyOS。不得把 `GOOS=android` 或 `GOOS=linux` 直接写成已经验证的 HarmonyOS 构建命令。

## 已核实事实

| 项目 | 官方证据与适用边界 | 对本项目的影响 |
| --- | --- | --- |
| 版本基线 | 华为2026年8月月刊明确 HarmonyOS 7 对应 API26，配套26.0.0 Release；核验的ETS SDK为API26、26.0.0.105 Release。[H9]、[L1] | 当前选择API26开发基线；最小构建结果见 M1-001，真机兼容性独立验证。 |
| 原生 VPN | 平台提供虚拟网卡及路由配置，隧道协议由应用实现。[H3] | 平台层管理 VPN，内核处理代理协议与数据。 |
| 授权与界面 | 指南要求 INTERNET 权限；首次连接有系统信任弹窗，并要求应用提供启停控件及连接通知。[H3] | 授权、拒绝、通知及回到应用均纳入首版流程。 |
| TUN 与 socket | `create(config)` 返回虚拟网卡 fd；异步 `protect(socketFd)` 使指定 socket 通过物理网络收发。[H4] | 桥接层必须区分 TUN fd 与出站 socket fd，验证保护完成后才发包。 |
| 生命周期 | 指南说明调用启动接口的应用进程退出、或VPN服务进程销毁时，系统会停止VPN。[H3] | 分别验证启动方退出与VPN服务销毁后的停止行为；其他Ability是否连带终止须另取真机证据，不承诺退出后保活。 |
| 模型及设备 | VPN API使用Stage模型；手机create/protect标记为12+；模块还有引用限制。[H4] | API26覆盖声明起始版本，设备syscap/签名/实际行为仍须验证。 |
| 启动/授权/保护 | 首次Want.parameters与protectProcessNet自API22；createVpnObserver及授权回调自26.0.0。[L3] | 可用于新基线；回调只在用户操作弹窗时通知，进程保护范围与有效期待实测。 |
| VPN IPC入口 | API26 SDK的VpnExtensionAbility只有context/onCreate/onDestroy，NetworkKit重导出同一类型；startVpnExtensionAbility返回Promise<void>。[L2]、[L3] | 未发现onConnect/onDisconnect或返回RemoteObject的VPN专用连接入口，不能据普通服务API承诺直连RPC。 |
| 其他服务连接 | API26 UIAbilityContext的connectServiceExtensionAbility面向ServiceExtensionAbility；connectAppServiceExtensionAbility限PC/2-in-1。[L4] | 后者不适合作为手机VPN的IPC替代；前者未证实可连接VPN类型。 |
| 本地socket | API26 SDK公开LocalSocket客户端/服务端构造，起始版本API11。[L5] | 可作为首个IPC POC；Extension可用性、私有路径/鉴权与清理尚未验证。 |
| IPv6 | `isIPv6Accepted` 默认为 false；启用时还须配置 IPv6 地址。[H4] | 默认值不等于已验证防泄漏策略；双栈需单独验收。 |
| ArkTS 与 Native | 华为 Node-API 官方机制支持 ArkTS/JS 与 C/C++ 交互及 Native 模块加载。[H5] | C/C++ 桥接有官方基础；跨线程回调和资源释放仍需实现验证。 |
| Go 目标 | Go 官方目标系统列表没有 HarmonyOS/ohos。[G1] | Go 内核需要明确移植工具链、补丁与维护责任；普通交叉编译成功不足以证明运行兼容。 |

`VpnExtensionAbility` 的模块限制包括联系人、位置、音频、相机及若干电话模块；不应把整个 UI 依赖树直接导入扩展。[H4]

设计采用不对称失败模型：覆盖entry主进程死亡导致其他Ability连带终止，以及VPN Extension独立终止的场景；具体终止范围、原因及回收结果由API26真机验证，尚不能据上述指南断言所有Ability均被终止。页面销毁、进入后台、IPC退订不与进程被杀等同；不能要求强杀时onDestroy/finally一定执行。

API26接口结论依据该版本官方SDK的ETS/JS声明、NetworkKit导出和UIAbilityContext；HarmonyOS7与API26对应关系依据官方月刊。VPN指南及API参考正文已核验；SDK声明和网页说明均不能替代应用编译或设备实验。

华为指南仍描述单个 VPN 服务；API 20 的 `generateVpnId` 又提供多 VPN 能力，且注明仅支持 IPv4。[H3]、[H4] 两处措辞不能直接合并为“所有应用可并行建立任意 VPN”。本项目仅创建一个会话，遇已有 VPN 时给出明确结果；跨应用冲突由真机验证。

## 开发工具与最小工程

核验日期：2026-09-22。以下版本是当前可复查的开发环境观察，不是发布构建锁。`<DevEcoContents>` 表示 DevEco 安装包的 Contents 目录；`<NativeSDK>` 表示其 `sdk/default/openharmony/native`。实际安装根由执行环境定位，不提交个人路径。

| 项目 | 结果 | 只读核验入口 |
| --- | --- | --- |
| DevEco | 26.0.0.821，aarch64；元数据核验 | `<DevEcoContents>/Resources/product-info.json` |
| DevEco CLI | 1.3.0-stable | `devecocli --version` |
| SDK | API26 / 平台26.0.0 / 包26.0.0.105 Release；ETS、Native、toolchains 元数据一致 | `sdk/default/sdk-pkg.json`；OpenHarmony组件的 `oh-uni-package.json` 与HMS组件的 `uni-package.json` |
| 内置 Node | v24.14.1；exit 0 | `<DevEcoContents>/tools/node/bin/node --version` |
| Hvigor | 6.26.4；version/help 均 exit 0 | 内置 Node 执行 `<DevEcoContents>/tools/hvigor/bin/hvigorw.js --version` / `--help` |
| Hvigor OHOS插件 | 6.26.4；仅包元数据核验 | `<DevEcoContents>/tools/hvigor/hvigor-ohos-plugin/package.json` |
| ohpm | 26.0.0.630；exit 0 | 内置 Node 执行 `<DevEcoContents>/tools/ohpm/bin/pm-cli.js --version` |
| CMake / clang | 3.28.2 / 15.0.4；各自 exit 0 | `<NativeSDK>/build-tools/cmake/bin/cmake --version`；`<NativeSDK>/llvm/bin/clang --version` |
| BiSheng | Mobile CPU STD 205.1.0.B061 / clang15.0.4；exit 0 | `<DevEcoContents>/sdk/default/hms/native/BiSheng/bin/aarch64-unknown-linux-ohos-clang --version` |
| hdc | 3.2.0f；exit 0，未连接设备 | `<DevEcoContents>/sdk/default/openharmony/toolchains/hdc -v` |

`python3 scripts/doctor.py` 退出0，但只作发现盘点：hdc/hvigorw 未在其查找范围发现，SDK环境变量未设置，构建/设备就绪仍为 UNKNOWN。上表已确认 IDE 内工具存在，不能把 PATH 缺项误记为未安装，也不能由版本命令成功推导编译成功。

**最小工程配置与依据：** 实际工程见 [Native 探针](../../spikes/harmony-vpn/README.md)，构建与产物结论由 [M1-001](../tasks/M1-001-vpn-spike.md) 维护。

1. 在 `spikes/harmony-vpn/` 使用 CLI 生成 Native C++ / Stage / phone 单 entry 实验工程。IDE模板位于 `<DevEcoContents>/plugins/openharmony/lib/templates/ability/Native C++/`，提供 UIAbility 与 Node-API 示例；核验的模板目录中未发现 VPN Extension 模板。当前探针已按官方 VPN 指南配置 `extensionAbilities` 的 `name/srcEntry/type: "vpn"` 及 INTERNET 权限；仅使用受控测试路由，运行结论见 M1-001。[H3]
2. 探针的 `runtimeOS` 使用 `HarmonyOS`，`compatibleSdkVersion`、`targetSdkVersion` 为 `"26.0.0"`。API26改用语义化版本，官方工程示例已使用该 compatible 字段。[H10]、[H11] `26.0.0.105` 是SDK包修订号；不以包修订号或 `7.0.0(26)` 填工程API字段。发行最低版本仍由实际能力决定。
3. 保留当前模板的 BiSheng Native 编译器选择；`compileSdkVersion` 可按模板省略并使用配套SDK，实际构建时固定并记录解析后的版本。[H12] 模板依据为 `plugins/openharmony/lib/templates/project/New Project/code template/build-profile.json5.ftl`；其中 Native C++ / Stage 分支选择 `nativeCompiler: "BiSheng"`。
4. Native模块模板的 `module-build-profile.json5.ftl` 指向 `./src/main/cpp/CMakeLists.txt`；CMake模板生成共享库并链接 `libace_napi.z.so`。先验证最小 ArkTS→Node-API 调用，再增加 VPN fd 观察；手机真机首先验证 arm64-v8a。
5. 当前工具链 `<DevEcoContents>/sdk/default/openharmony/toolchains/modulecheck/module.json:2086` 已包含 `extensionAbilities.type` 的 `vpn` 枚举，无需采用旧指南中手改 SDK schema 的步骤。生成的 `hvigor-config.json5` 与 `oh-package.json5` 使用 `modelVersion: "26.0.0"`，不能拿 Hvigor 包版本代填；探针只依赖本地 Native 类型声明。

工程字段还可查 `<DevEcoContents>/tools/hvigor/hvigor-ohos-plugin/res/schemas/ohos-project-build-profile-schema.json:1193` 的 compile/compatible/target 定义及第1360行的 HarmonyOS 字符串约束。声明与模板仅说明配置依据；实际构建不能替代签名安装或运行时验证。

## 授权与停止的实现边界

以下依据 2026-09-22 核验的 API26 SDK 和官方 VPN 指南。SDK 位置相对于 ETS 根目录；默认文件为 `api/@ohos.net.vpnExtension.d.ts`。

| 已确认声明 | 实现时必须保留的边界 | 定位 |
| --- | --- | --- |
| start/stop 都返回 `Promise<void>`，仅支持 Stage 模型 | 无取消句柄；返回成功不能替代实际连接或资源释放观察 | 第75、95行 |
| 授权观察器只返回布尔值，仅最后注册的回调有效 | 不含请求ID，不能仅靠换一个回调闭包将迟到授权结果归给新操作 | 第127、146行 |
| 注销时传最后注册的同一个 callback，或不传参数注销全部 | 单一所有者保存回调身份；注销监听不等于取消平台启动 | 第164行 |
| 创建连接对象需要真实 `VpnExtensionContext`，且先启动 Extension | 不将 UI context 强制转换为 VPN context；比较 UI 出口时由 Extension 调用保护，UI 仅产生受控请求 | 第112行；`api/application/VpnExtensionContext.d.ts:29` |
| `onCreate(want)`、`onDestroy()` 返回 `void` | 未声明平台会等待异步清理；正常停止与进程强杀分别验收 | `api/@ohos.app.ability.VpnExtensionAbility.d.ts:53`、第61行 |

start/stop 的声明错误包括参数、Ability不存在/类型不符、跨用户、context失效、内部错误和调用方已释放；start 另列众测过期。未列专门的“用户拒绝”错误码，不把任意启动失败映射为拒绝授权。接口调用需要同时处理同步异常和 Promise rejection，诊断保留阶段与原错误码，展示时再映射。

官方指南要求停止调用方已获得 VPN 信任，且只能停止本应用启动的 Extension。[H3] 因此，授权弹窗未结束时能否用 stop 关闭弹窗或撤销挂起启动，仍须实验；不能预填“取消成功”。指南还要求应用提供连接通知和返回前台入口，通知声明与实施边界如下。

**待验证的控制时序：** 单一所有者先登记启动操作与授权监听，再调用 start；旧操作未收敛前不发新启动。授权回调只更新授权结果，已授权无弹窗时通过实际服务状态推进。取消先使启动意图失效，继续观察已发出的平台调用；迟到的 Extension 不自动创建 TUN 或联网，确认其属于本应用后收敛停止。正常停止优先完成协作式清理，`onDestroy` 作为幂等补偿入口；只有结果和资源状态可确认时才显示断开并注销监听。完整握手由 M1-004 验证，M1-001 先取得平台时序事实。

### 官方示例与 FAQ 对照（2026-10-09 核验）

来源：OpenHarmony 文档[连接VPN](https://gitcode.com/openharmony/docs/blob/master/zh-cn/application-dev/network/net-vpnExtension.md)、示例 [VPNControl_Case](https://gitcode.com/openharmony/applications_app_samples/tree/master/code/DocsSample/NetWork_Kit/NetWorkKit_NetManager/VPNControl_Case)（`applications_app_samples` 提交 `775e7f22`）、DevEco CLI 本地文档 FAQ `faqs-network-134`（后台保活）与 `faqs-network-126`（VPN DNS）。OpenHarmony 文档与示例不等于商业 HarmonyOS 结论，下列已标注是否有本项目实测。

- **首次授权后的启动：** 指南写明用户授权后“系统将自动调用并启动”Extension 的 `onCreate`。实测该次 `onCreate` 收到的是系统重建的 Want（含 `myParams` 等键），调用方 `parameters` 不在顶层，尽管 API 参考称 API 22 起首次启动可传 `parameters`（[授权证据](../evidence/2026-10-09-authorization.md)）。
- **示例的配置来源：** 官方示例不经 Want 传任何参数，隧道服务器地址与 VPN 配置写在 Extension 内部，`onCreate` 中依次建立隧道、`protect`、`create`。示例以单一硬编码配置回避了参数传递，没有 IPC、取消、超时或失败清理，只能作为接口调用顺序参考，不作为健壮性依据。
- **后台保活：** FAQ 称应用退到后台后 Extension 进程仍可能被冻结或终止，方案为申请 `ohos.permission.KEEP_BACKGROUND_RUNNING`、声明 `backgroundModes: ["dataTransfer"]`，并在 `onBackground` 中以 `DATA_TRANSFER` 启动长时任务（通知栏显示，用户删除通知即停止长时任务）。尚无本项目实测；后台验证须包含有无长时任务的对照。
- **VPN DNS：** FAQ 称 VPN 期间请求默认使用 VPN DNS，并建议以改写 A 记录（肯定答复）实现封禁；华为浏览器经自有 HTTPDNS（`httpdns-browser.platform.dbankcloud.cn`、`gpa-proxy-drcn.platform.dbankcloud.cn`）绕过，需拦截这两个域名。FAQ 未提及否定或失败答复后的回退，该行为仅有本项目实测（[VPN DNS 证据](../evidence/2026-10-09-vpn-dns.md)）。

## 通知与返回前台

2026-09-22 核验官方通知授权、WantAgent 指南及 API26 / ETS 26.0.0.105 声明。[H13]、[H14] 以下是接口事实及候选实现，尚未接入探针或在设备执行；普通应用通知与系统 VPN 指示分别观察。

| 声明与定位（相对 ETS SDK） | 本项目实现边界 |
| --- | --- |
| `api/@ohos.notificationManager.d.ts:776–799`：UI 加载后使用 `requestEnableNotification(UIAbilityContext)`；拒绝后改用设置入口；`:930–940` 提供 API26 `openNotificationSettingsWithResult` | UI 先查 `isNotificationEnabled()`；保留拒绝和失败状态，返回设置后重查。VPN 信任与通知授权分开管理，不在 Extension 中强转 UI context |
| 同文件 `:127–152` 的 `publish` 和 `:210–234` 的 `cancel(id, label)` 无 Context 参数，普通本应用通知未声明额外 manifest 权限 | 不添加系统级 `NOTIFICATION_CONTROLLER` 或 Android 权限。VPN 模块禁用列表未列 NotificationKit，但这不足以证明 Extension 内发布/取消可用，仍需编译和设备验证 |
| `api/wantAgent/wantAgentInfo.d.ts:63,75–92` 使用 `actionType`、`actionFlags`；`api/@ohos.app.ability.wantAgent.d.ts:207–225,369–375` 定义本应用 Ability 与 `START_ABILITY` | 候选为 WantAgent 打开本应用 EntryAbility 状态页，使用 `CONSTANT_FLAG`；不采用已废弃 `wantAgentFlags`，点击不自动连接，分别验证冷/热启动 |
| `api/notification/notificationRequest.d.ts:132–145` 的 `isOngoing`、`isUnremovable` 标为当前不支持；`:168–199` 声明 `tapDismissed` 和 `wantAgent` | `tapDismissed: false` 仅控制点击后保留，不代表用户不可划除或进程死亡后常驻 |

候选实现使用固定通知 ID/label 更新和取消本应用的连接通知。正常停止主动 `cancel(id, label)`；取消通知不等于停止 VPN，`destroy/stop` 也未证明自动清除应用通知。撤销授权、进程死亡时不依赖 `onDestroy` 异步清理，须分别观察系统指示与应用通知残留，并验证重开后的状态校正。通知拒绝、渠道关闭、Extension 发布/取消、冷/热点击、停止/撤销/死亡清理均归 M1-001 真机矩阵，当前为 `NOT RUN`。

## TUN、保护与 Native 桥接边界

同一 ETS 声明文件给出了以下边界，尚无对应真机结果：

| 接口 | 已确认声明 | 未确认事项 |
| --- | --- | --- |
| `create(config)`，第189行 | 返回虚拟网卡 fd；不再使用时建议 destroy 清理 | 原 fd 与副本的最终关闭者、destroy 是否隐式关闭、读写如何退出 |
| `protect(socketFd)`，第228行 | 指定 socket 经物理网络而非 VPN；返回 Promise；无效 fd 错误为2203004 | Native socket 的实际适用性、保护时机及重复调用行为 |
| `destroy()`，第245行 | 销毁 VPN，返回 Promise | 不能据此认定全部 Native 线程、fd 副本和回调已经释放 |
| `protectProcessNet()`，第267行 | 无参数，描述为保护应用进程；返回 Promise | 无精确 PID/UID 范围、有效期、撤销或专属错误码声明；未列错误不代表不会失败 |
| `isBlocking`，第357行 | 默认 false | TUN 的等待、取消及跨线程 close 唤醒行为 |

2026-09-29 补充（DevEco CLI 1.3.0 本地官方文档）：API 参考只说明 `protect` 使该 socket 经物理网络收发、`protectProcessNet` 使调用进程如此，未说明已有/已连接 socket 或有效期；FAQ `faqs-network-135` 指出内网路由优先级默认高于 VPN 路由。OpenHarmony `communication_netmanager_ext`（`0f8c2ef`）与 `communication_netmanager_base`（`36f0b06`）源码中，`protect` 先在客户端拒绝 `fd<=0`（2203004），经 VPN 服务校验调用方后，由 fwmark 服务对该 socket 设置 `SO_MARK` 的 `protectedFromVpn` 位；设置失败也映射为2203004。这只是开源实现的**假设**，据此推断的“须在 connect/首次发送前保护、标记随 socket 而非进程”仍需商业 HarmonyOS 实测。平板上已验证的有限结果见 [TCP 保护证据](../evidence/2026-09-29-tcp-protect.md)。

2026-09-30 平板实测（[控制 IPC 证据](../evidence/2026-09-30-control-ipc.md)）：UI 后台 20 秒不影响已创建的 VPN；UI（entry）进程被 SIGKILL 后约 50 ms 系统断开 VPN，随后 Extension 以正常退出结束，与官方指南“调用 startVpnExtensionAbility 的应用进程退出时停止 VPN”一致；Extension 被 SIGKILL 时系统约 200 ms 内断开 VPN，UI 进程存活。`LocalSocketConnection.getSocketFd()`（API 23+）与 `SO_PEERCRED` 可在 Extension 内取得对端 pid/uid。

`create` 的2203001表示用户类型导致创建被拒，2203002表示已有VPN，均不能替代授权回调或授权被拒的判断。遇已有VPN不自动销毁不属于本应用的服务。完整 `VpnConnection` 声明没有 `unprotect`，这组接口也未明确声明可以在任意 Native 线程调用。

Native SDK 的 `sysroot/usr/include/napi/native_api.h` 提供两项明确约束：

- 第838–928行的线程安全函数（TSFN）用于线程间调度；其中 blocking 只等待队列出现空位，不等待 ArkTS 回调或 `protect()` Promise 完成。适配层仍需独立的操作完成回执，队列满或关闭时不能放行拨号。
- 第2784–2852行的 async work 将 execute 放在线程池、complete 放在事件线程。`napi_cancel_async_work` 不能取消已经开始的工作；即使取消成功，也须等 complete 才能 delete。

官方线程说明要求 Native 子线程通过合适的转接机制访问所属 ArkTS 环境，不能跨线程直接复用主线程的 `napi_env`、`napi_value` 或 `napi_ref`。[N1]、[N2] 将 VPN API 调用集中在所属 Ability 的 ArkTS 事件线程、用独立工作线程做阻塞 I/O 是待验证方案，不能同步阻塞该事件线程等待依赖其执行的保护回调。

fd 所有权继续采用[架构草案](../architecture.md)中的平台保管原 fd、读写者持有明确副本的方案；它不是 SDK 已证明的关闭契约。实验须分别确认关闭副本、destroy 和原 fd 状态，避免对已复用的 fd 数字重复 close。Native 头文件中有 `dup/read/write/close/poll/eventfd` 声明，只能证明可查到入口，不能证明实际 TUN 可按这些组合停止读写。保护期间取消也不能只丢弃晚回调：socket fd 的有效期和进程保护晚成功的副作用都须跟踪到可确认的终态。

## 公众发行证据边界

华为公开流程要求开发者账号实名认证，通过 AGC 提交软件包并接受审核；正式发布前还需测试、应用基本信息、隐私声明及适用资质。官方提交页提及备案或软件著作权等资质示例，并链接具体审核要求。[H6]、[H7]

尚未取得“面向公众的通用 sing-box/Clash 家族代理客户端”在目标地区、主体类型及商业模式下获准上架的具体官方结论。**VPN API 对三方开放不等于该产品已经满足发行资格。** 未发现须为普通 `vpnExtension` 流程额外申请 MANAGE_VPN 的依据，不应先行加入系统级权限。

发行前需要保留以下可审查结果：

- 明确发布主体、目标地区、应用分类、服务边界及所需资质，依据当期 AGC 规则核验；不预先推断具体许可必需或必然豁免。
- 核对最终安装包每项权限与开放能力；若实际使用 ACL 受限权限，单独获得对应审批证据。
- 核验公开发行签名、隐私材料、内核许可证和源码履约方案；平台研究不替代内核许可分析。
- 使用最终版本开展发行验证，不能用开发机安装成功或调试签名作为上架证据。华为自动签名文档明确区分调试与上架时的受限权限审核。[H8]

## 必须由 POC 取得的证据

以下为本项目拟定的验收条件，不是官方能力承诺。构建、设备结果与未运行项由所属任务维护；详细执行任务由路线图管理。

| POC | 最小可观察结果 | 失败时的决策 |
| --- | --- | --- |
| 工程与签名 | 固定DevEco/API26 SDK/ABI；构建HAP并安装到HarmonyOS7手机；记录产物摘要和系统完整版本。 | 修正工具链或收窄支持矩阵，不生成虚假“可运行”骨架。 |
| 授权与 VPN | 首次同意、拒绝、取消及再次连接；系统 VPN 状态与应用状态一致；建立后读取到受控测试流量，停止后路由恢复。 | 查明签名、权限、设备或接口限制。 |
| Native fd 桥接 | 验证 TUN fd 在实际进程中的归属、读写、阻塞模式和关闭责任；验证 Native/Go 创建的 TCP、UDP socket 可被保护且无循环转发。 | 调整桥接/进程方案；不能只传一个 fd 数值假定跨进程有效。 |
| Go 运行时 | 锁定移植工具链与补丁；加载最小 Go 库；验证线程、回调、定时器、DNS、TCP/UDP、取消及关闭；随后加载 sing-box 跑通受控代理。 | 将不兼容项列为内核适配工作；不得用 C++ 示例成功代替 Go 成功。 |
| 网络正确性 | IPv4/IPv6、DNS、代理服务器域名引导解析、直连规则和已有 VPN 冲突有外部抓包/服务端观测；无法支持的路径明确报错。 | 阻止静默绕过；确定首版的 IPv6 支持或限制策略。 |
| 生命周期 | 前后台/锁屏/切网、用户停止、仅IPC中断、Extension单独死亡、entry主进程连带终止分别测试；入口死亡后的资源由外部观察。 | 重开只恢复配置，不自动重放启动；不承诺进程分离带来保活。 |
| 资源释放 | 连续启停与失败注入后检查 fd、线程、回调和 VPN 会话；迟到回调不得把已停止会话显示为连接成功。 | 明确各层所有权并修复；进入稳定性测试前清除泄漏。 |

出口保护经实测采用逐 socket `protect`：`protectProcessNet` 返回成功但不保护同进程 Native socket（[保护覆盖证据](../evidence/2026-10-08-protect-coverage.md)、[ADR 0005](../decisions/0005-egress-protection-and-core-toolchain.md)）。逐 socket 模式不能阻塞 ArkTS 主线程等待同线程 Promise。

控制通道的请求/事件/快照、epoch和失败恢复在立项时确定，LocalSocket及bootstrap实际行为由 [M1-004](../tasks/M1-004-ipc-spike.md) 固定。首次授权后系统以重建的 Want 启动 Extension，不含调用方参数（[授权证据](../evidence/2026-10-09-authorization.md)），引导信息改由应用私有存储交付；系统重建Extension时不能自动消费旧连接意图。

## 原始来源

下列均为官方 primary sources。华为 VPN 指南与 API 页面通过浏览器读取实际正文；搜索接口对这些动态页面有空正文/超时，未以第三方镜像替代最终事实来源。页面展示覆盖多个 API 版本，必须按接口起始版本阅读。

- [H1：华为 2025 年 6 月开发者月刊，API 20 对应关系](https://developer.huawei.com/consumer/cn/monthly/202506)
- [H2：华为 2025 年 9 月开发者月刊，6.0.0(20) Release](https://developer.huawei.com/consumer/cn/monthly/202509)
- [H3：连接 VPN，正文更新时间 2026-09-09](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/net-vpnextension)
- [H4：@ohos.net.vpnExtension，正文更新时间 2026-09-09](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-net-vpnextension)
- [H5：Node-API 跨语言调用，正文更新时间 2026-08-18](https://developer.huawei.com/consumer/cn/doc/doccenter-games/games-universal-using-napi-interaction-0000002411166425)
- [H6：提交 HarmonyOS 应用](https://developer.huawei.com/consumer/cn/app/submit)
- [H7：在应用市场分发](https://developer.huawei.com/consumer/cn/appgallery/devstart/)
- [H8：自动签名，正文更新时间 2026-08-29](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-signing-auto)
- [G1：Go 官方目标系统与架构列表](https://go.dev/doc/install/source#environment)
- [H9：HarmonyOS 7 / API26对应及正式发布](https://developer.huawei.com/consumer/cn/monthly/202608)
- [H10：API26版本号格式调整，页面更新时间2026-08-29](https://developer.huawei.com/consumer/cn/doc/doccenter-release-notes/version-number-26)
- [H11：工程配置实践，页面更新时间2026-07-28](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-hvigor-compilation-options-customizing-sample)
- [H12：向26.0.0升级，页面更新时间2026-09-04](https://developer.huawei.com/consumer/en/doc/harmonyos-releases/upgrade-adaptation)
- [H13：通知授权，正文更新时间2026-09-09](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/notification-enable)
- [H14：为通知添加行为意图，正文更新时间2026-09-09](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/notification-with-wantagent)
- [26.0.0 Release入口](https://developer.huawei.com/consumer/cn/doc/harmonyos-releases/overview-2600)
- [N1：Native 子线程与 UI 主线程通信，页面更新时间2026-09-09](https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/native_subthread-to-uimain)
- [N2：NDK线程环境使用问题，页面更新时间2026-08-27](https://developer.huawei.com/consumer/cn/doc/doccenter-dev-faq/faqs-ndk-development-22)

## 本地 SDK 声明

L1–L5 来自 2026-09-22 读取的官方 API 26 / ETS 26.0.0.105 Release SDK。以下位置相对于该版本的 ETS SDK 根目录（包含 `oh-uni-package.json` 与 `api/`），从 DevEco 的 SDK 管理位置定位，不要求固定安装路径。行号仅定位该版本声明，不是后续版本承诺。

| 来源 | 声明 | ETS SDK 内相对位置 |
| --- | --- | --- |
| L1 | ETS SDK 元数据 | `oh-uni-package.json` |
| L2 | VpnExtensionAbility | `api/@ohos.app.ability.VpnExtensionAbility.d.ts:31` |
| L3 | VPN 管理、观察器与保护接口 | `api/@ohos.net.vpnExtension.d.ts:76` |
| L4 | UIAbilityContext 服务连接 | `api/application/UIAbilityContext.d.ts:685` |
| L5 | LocalSocket 构造声明 | `api/@ohos.net.socket.d.ts:125` |

SDK 路径随安装位置和版本变化；上述记录固定的是核验时的版本，不是可复现构建锁。旧 HarmonyOS 6 / API 20 对应关系仍可查 H1/H2，但不再作为本项目最低版本。

[H1]: https://developer.huawei.com/consumer/cn/monthly/202506
[H2]: https://developer.huawei.com/consumer/cn/monthly/202509
[H3]: https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/net-vpnextension
[H4]: https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-net-vpnextension
[H5]: https://developer.huawei.com/consumer/cn/doc/doccenter-games/games-universal-using-napi-interaction-0000002411166425
[H6]: https://developer.huawei.com/consumer/cn/app/submit
[H7]: https://developer.huawei.com/consumer/cn/appgallery/devstart/
[H8]: https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-signing-auto
[G1]: https://go.dev/doc/install/source#environment
[H9]: https://developer.huawei.com/consumer/cn/monthly/202608
[H10]: https://developer.huawei.com/consumer/cn/doc/doccenter-release-notes/version-number-26
[H11]: https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/ide-hvigor-compilation-options-customizing-sample
[H12]: https://developer.huawei.com/consumer/en/doc/harmonyos-releases/upgrade-adaptation
[H13]: https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/notification-enable
[H14]: https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/notification-with-wantagent
[N1]: https://developer.huawei.com/consumer/cn/doc/doccenter-capabilities/native_subthread-to-uimain
[N2]: https://developer.huawei.com/consumer/cn/doc/doccenter-dev-faq/faqs-ndk-development-22
[L1]: #本地-sdk-声明
[L2]: #本地-sdk-声明
[L3]: #本地-sdk-声明
[L4]: #本地-sdk-声明
[L5]: #本地-sdk-声明

## 受控 VPN 探针的实测边界

2026-09-26 已在商业 HarmonyOS 7.0.0 / API26 取得已授权 TUN 创建与停止、立即取消、页面清理及同 HAP 私有文件通信证据，详见 [M1-001](../tasks/M1-001-vpn-spike.md#vpn-与会话增量验证)。有效 TUN fd 的 `fstat` 权限拒绝与号码是否开放是不同观察；最终探针分别检查 `F_GETFD` 和 `fstat`，不因权限错误宣称资源已关闭。实际系统版本、SDK声明位置、查询结果和限制统一记录在[设备证据](../evidence/2026-09-26-session-probes.md)。首次授权的一次缺快照问题尚未定位；现有通过范围不含真实流量、完整保护策略、通知、正式 IPC 或公开分发。

## M2 环境退出与在途保护的契约缺口

2026-10-11 核验商业 HarmonyOS 7/API 26 本地官方文档与 Native SDK 声明，结果为 `PASS`（文档核验）；环境销毁中的平台行为为 `NOT RUN`。没有找到 `VpnConnection.protect(fd)` 在 ArkTS 环境销毁时必然完成、Promise 续体必然调度，或可以取消/排空并确认停止使用 fd 的保证。不能因此推断它一定会取消或一定会继续。

依据（可用 `devecocli docs read` 按完整目录定位；以下末级 ID 唯一标识文档）：

| 官方文档/声明 | 已说明 | 未说明 |
| --- | --- | --- |
| Node-API 使用指导 `use-napi-about-cleanuphook` | 环境退出执行同步/异步清理钩子；异步示例通过 libuv 回调关闭句柄后移除 hook | ArkTS Promise 或平台 protect 的退出排空保证 |
| Network Kit `js-apis-net-vpnextension` | protect 返回 Promise；destroy 销毁 VPN 网络 | protect 的取消、销毁中完成保证或 fd 使用终止通知 |
| `js-apis-vpnextensionability` | `onDestroy(): void` 用于清理 | 等待返回 Promise 或全部在途保护的契约 |
| Native SDK `napi/native_api.h` 清理钩子声明 | 注册环境退出清理函数 | 平台异步操作的 fd 生命周期边界 |

因此，在 JS 已接收副本并开始平台保护后，环境退出 hook 本身不是安全 close 的依据；仅超时也不是。正式 Native 会话桥接的环境退出接入暂被此证据缺口阻断。解除条件是取得平台完成/取消的可用契约，或建立并验证以进程终止为边界、不会在同一存活进程误复用资源的恢复方案。

已有[控制通道 v2 实验](../evidence/2026-10-11-control-v2.md)记录了未回执副本随 Extension 进程退出回收；这不证明单个 ArkTS 环境退出等同于进程退出，也不证明退出 hook 能排空平台调用。新的保护队列只覆盖进程存活、平台调用最终回执的协作清理；实施与测试范围见 [M2-002](../tasks/M2-002-session-coordinator.md)。

2026-10-11 [进程边界实验](../evidence/2026-10-11-process-boundary.md)在手机上观察到 UI 发起停止的路径：`onDestroy` 返回后约 20 ms Extension 进程以退出码 0 结束，3–4 秒内再启动得到新进程与新环境，未见环境清理钩子运行，未结算副本随进程回收（4/4，`PASS`）。因此该路径满足“以进程终止为边界”的解除条件，前提是正式实现：每个 Extension 进程最多承载一次会话；环境退出路径不关闭已交出的副本，并标记进程不可再启动会话。2026-10-12 [结束途径实验](../evidence/2026-10-12-stop-paths.md)补充：Extension 自停后约 0.1 s 进程同样结束（3/3）；本构建的系统设置不提供关闭第三方 VPN 的入口，另一 VPN 也无法在一个 VPN 运行时接管（产品负责人在手机上确认）；低内存回收与崩溃本身即进程终止。因此本构建上的全部已知途径都以进程终止为边界，缺口解除；新系统构建若新增途径（设置关闭、接管）须重新验证，任何途径若出现进程存活而环境退出，仍按本节缺口处理。正式实现及其主机验证见 [M2-002 Native 会话所有者切片](../tasks/M2-002-session-coordinator.md#native-会话所有者切片)。
