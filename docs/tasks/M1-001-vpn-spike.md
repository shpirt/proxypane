# M1-001：HarmonyOS 7 / API 26 VPN 真机验证

- 状态：in_progress（已授权路径20次 VPN/TUN 启停、立即取消及页面清理通过；首次授权边界、出口保护与完整生命周期待验证）
- 负责人：平台验证负责人；评审：独立技术审查
- 依赖：官方 API 26 SDK/DevEco、可安装测试包的签名、HarmonyOS 7.0 / API 26 手机、测试网络/端点
- 关联：[架构](../architecture.md)、[平台研究](../research/platform-feasibility.md)、[路线图](../roadmap.md)

## 目标与范围

建立最小原生工程，仅含启动/停止入口、VpnExtensionAbility、VPN 配置和必要 Native fd 观察。验证公开 API 在目标手机上的权限、进程与资源语义，为后续 CoreAdapter 提供实测约定。

允许修改 `spikes/harmony-vpn/`、本任务、平台研究和脱敏设备证据。与 M1-002 共享字段/接口变更先由协调者确认；spike 不是正式 UI。非目标：完整订阅、节点页、代理协议实现、内核热切换、商店发布。

## 本轮实验

- 问题：已授权会话中的 TUN 能否由同进程 Native 受控读写并按所有权停止；一个 IPv4 TCP 请求能否在保护成功后到达预期出口、保护失败时不发送。
- 前置：已有签名装机和已授权启停证据；执行时固定源码/产物，具备可观察 TUN 流量及接收记录的受控 IPv4 TCP 端点。首次授权、拒绝和撤销的完整矩阵不作为这个已授权路径实验的前置。
- 最小实验：先验证观测链，记录原 fd、副本、读写线程和 VPN 会话的 owner；执行受控读写、停止及副本关闭，核对读写退出和系统资源。随后选一个候选保护入口，仅验证 Extension/Native 的一个 IPv4 TCP 请求及保护拒绝对照，不由 Promise 成功推断出口。
- 出口：交付固定产物上的读写/关闭顺序与该 TCP 出口证据，或明确 `FAIL` 的最小复现和受阻契约；未执行项写 `NOT RUN`。结果仅支持该实验条件，不能据此选定完整保护策略或将任务标记 `done`。
- 非目标：本轮不穷举首次授权/撤销、TCP 以外协议、IPv6、所有进程/网络切换和通知场景；它们仍属于下方完整矩阵与任务验收，不移到后续阶段。

## 全任务实验范围

以下覆盖完整平台验收，按所需证据推进；本轮先执行上面的受控数据路径实验，编号不构成所有实验之间的串行前置。

1. 运行 doctor，并读取 SDK 元数据，记录实际 API 26 SDK 完整版本并核对工程配置；先证明最小签名应用可在 API 26 手机上安装。
2. 使用官方 VPN Extension 模板/说明建立授权与生命周期，记录 manifest 的真实配置与所需权限，不套用 Android 名称。
3. 首次授权、拒绝、取消、重新授权、设置撤销分别观察系统状态；验证 createVpnObserver 的单一注册/取消、无弹窗再次启动不依赖回调；首次 Want 参数只携带非秘密引导信息。
4. 验证 create 返回 fd，在同一服务进程通过 Native 读写；验证 fd 所有权、dup、关闭和 destroy 的关系。
5. 优先比较 protectProcessNet 在 Extension/Native/UI 的作用范围、已有/新 socket、create前后、切网及重启后的有效期，覆盖TCP/UDP/DNS/IPv4/IPv6；另测逐socket protect。策略成功前不开网，失败/挂起/取消/晚返回不放行。只有外部出口观察符合要求才选择进程模式，不把Promise成功当网络证据，不虚构unprotect。
6. 实测 VPN 路由、DNS、IPv4/IPv6、竞争 VPN、切网和前后台/熄屏；记录各进程PID。分别测试页面退出、只杀VPN Extension、杀entry主进程、重新打开应用，观察其他进程与系统VPN/路由，不要求死进程回调或上报。连带终止的实际范围是必测项；订阅退订与仅IPC断开由 M1-004 承接，不作为本任务交付平台证据的前置。
7. 提交最小复现与 [设备证据](../templates/device-evidence.md)，更新平台研究和资源约定。

完成签名安装及进程/沙箱观察后先向 M1-004 交付该部分证据；fd、保护与线程约定可供 M1-002 使用时单独交接。未完成的实验仍保留在本任务，不等待 IPC 实现才交付平台事实。另核验目标版本的系统 VPN 指示和必要通知行为，记录停止/撤销时的变化及平台限制，不预先承诺应用退出后的常驻通知。

## 实验准备与观察方法

工具入口、最小 Native C++ 工程配置及接口来源见[平台研究](../research/platform-feasibility.md)，构建与设备观察步骤见[探针说明](../../spikes/harmony-vpn/README.md)。先验证最小 ArkTS→Native 调用，再加入 Extension 和 VPN 操作。下列为完整平台实验矩阵，尚未全部通过；已经执行的子集及其限制见验证记录。

| 实验 | 操作与外部观察 | 判定重点 |
| --- | --- | --- |
| 授权时序 | 分别执行首次同意/拒绝/退出弹窗、已授权再启动、弹窗期间取消后迟到同意、快速连接/取消/连接；关联 callback、start Promise 与 onCreate 的实际顺序 | 不把布尔授权结果误归新操作；旧操作未收敛不启动下一次；取消后的迟到 Extension 不自动联网 |
| TUN 所有权 | 隔离测试原 fd、副本和 destroy 的顺序；比较 isBlocking 默认值与 true；记录每次 dup/close、实际读写退出及系统 VPN/路由状态 | 不凭同一个 fd 数字仍有效判断对象存活；避免复用后的重复 close；不假设跨线程 close 能唤醒 read |
| 保护范围 | 由 Extension 的合法 context 调用；分别比较 create 前后、已有/新 socket、ArkTS/Native socket，并观察 UI 测试请求 | TCP/UDP、DNS、IPv4/IPv6各自有出口证据；process模式不得未经验证改变 UI 下载出口 |
| 保护失败与晚完成 | 注入无效 fd、保护拒绝/挂起/超时、取消后晚成功、TSFN队列满/关闭和事件线程延迟 | TSFN入队不等于保护完成；失败路径无受测请求发出；正在保护的 fd 不提前复用；process晚成功副作用须另行收敛 |
| 停止与生命周期 | 正常停止、destroy失败、撤销授权、页面离开、entry死亡、Extension死亡、切网、服务重建分别执行；连续20次启停观察资源基线 | 原生线程、回调与 fd 释放有证据；无未确认清理却重新启动；强杀结果由外部观察，不要求最终回调 |
| 通知与恢复 | 分别观察系统 VPN 指示和应用通知；覆盖授权拒绝、渠道关闭、Extension发布/取消、冷/热启动点击、正常停止、设置撤销和进程死亡 | 检查残留与重开后的校正；取消通知不等于停止 VPN；不因点击或旧 Want 自动联网；不承诺不可划除 |

受控 TCP/UDP/DNS 端点为各实验分配无秘密的关联标识，结合服务端接收记录、TUN捕获计数和可用的测试网络观测判断出口。先验证观测工具能看到预期流量，再运行失败对照；仅有“服务端未收到”不足以证明未发包。失败路径的无发送结论限定于实际协议、观测点和测试时间窗。若尚无足够观测能力，该项保留 `NOT RUN` 或明确证据不足，不推断通过。

process保护还须在 Wi-Fi/蜂窝切换、destroy/recreate、Extension或entry重启后复测，不能复用旧 epoch 的成功记录。M1-002 的节点连接、DNS引导、探测及远程资源下载后续复用该矩阵；当前平台探针不冒充完整内核出站覆盖。仅IPC断连、鉴权和完整握手归 M1-004，最终再组合验证。

## 验收

- [x] 最低目标系统可安装并启动原生测试应用；SDK/API/OS build、签名类型可追溯。见[设备证据](../evidence/2026-09-22-native-probes.md)。
- [ ] 授权与撤销行为有证据，必需权限可用；测试包的可用性与公开分发资格分开记录。
- [ ] 获取并使用 TUN fd；保护后 socket 的请求到达预期外部端点，保护失败不发送。
- [ ] fd、网络监听、回调与系统 VPN 在停止/失败时释放；重复 20 次 spike 启停无残留。
- [ ] 后台/进程退出行为与 OS 约束明确；不保留与官方/真机相矛盾的常驻承诺。
- [ ] entry主进程死亡时其他Ability的实际终止范围、Extension单独死亡时UI的可用性均有外部观察；恢复设计与实测一致，不依赖强杀时onDestroy执行；系统资源释放有外部证据，重开应用不自动连接。
- [ ] 选定出口保护策略，作用域、失败、取消、网络变化、UI下载影响及重启失效语义有证据。
- [ ] M1-002 可以依据已验证的 fd/protect/线程接口对接；结论为通过、条件通过或不通过并说明。

## 验证记录

2026-09-22 完成最小 Native 工程构建、签名装机、标量调用及通知接口研究。平台工具版本与官方来源见[平台研究](../research/platform-feasibility.md)。下表 Native-only 基准为 `3a230a2ccb703844490abcb8e96a9082ca00b308` 加 Go 接入前的探针改动；完整源码快照、签名产物及实际 UI 观察见[设备证据](../evidence/2026-09-22-native-probes.md)。VPN 与通知尚未实现。

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| `python3 scripts/doctor.py` | exit 0，构建/设备就绪 UNKNOWN | 只读工具盘点；IDE内工具另按研究记录核验 |
| 内置 Node/Hvigor/ohpm/CMake/clang/BiSheng/hdc 的版本命令，Hvigor help | exit 0 | 该项仅核验工具入口和版本；设备检查见下 |
| SDK声明、工程模板及官方资料核验 | 完成 | 已区分明确声明、工程候选方案和待实验语义 |
| 仓库根：`devecocli create --app-name ProxyPaneVpnSpike --project-path ./spikes/harmony-vpn --bundle-name com.example.proxypane.vpnspike --api-level 26` | `PASS`，exit 0 | 生成 Stage/phone/API26 单 entry 模板；包名仅供实验 |
| `spikes/harmony-vpn/`：`devecocli build --modules entry --build-mode debug` | 首次 `FAIL`，修正后 `PASS`，exit 0 | 移除探针额外的全局 `-Werror`，避免将 BiSheng 未使用 `--gcc-toolchain` 警告升级为错误；保留 `-Wall -Wextra` 及 SDK 默认检查。ArkTS、Native、HAP 打包完成，未签名 |
| HAP 内容、`llvm-readelf -h`、`llvm-nm -D` | `PASS` | 包含 `arm64-v8a/libnativeprobe.so` 及 `libc++_shared.so`；探针为 ELF64/AArch64/DYN，注册符号与 Node-API 引用存在；无 VPN Extension |
| `spikes/harmony-vpn/`：`devecocli check lint` | exit 0，未报告缺陷；覆盖范围未确认 | CLI 摘要 `Files checked: 0`，不据此宣称 ETS lint 已完整覆盖 |
| Native 源码与产物独立复核 | `PASS`，无阻断问题 | 独立技术审查核对参数/错误、导出/类型/工程配置与包内容；同步标量探针不持有 fd、线程或异步回调 |
| `devecocli device list/view --format json`，HDC 定向读取系统/API/ABI 参数 | `PASS`，1台实体 phone | 商业 HarmonyOS 7.0.0，完整版本 `7.0.0.107(SP8C00E105R3P3)`；API26 Release，包含 `arm64-v8a`。该项仅确认调试连接及元数据；安装运行见下 |
| 私有工程副本：`devecocli signature generate --product default`、构建、`devecocli run --skip-build --module entry` | `PASS`，均 exit 0 | 使用实际 debug profile 签名并装机启动；仓库 `signingConfigs` 仍为空，不含签名材料或私有路径 |
| `python3 scripts/check.py`、`git diff --check`、新增文本与入库内容复核 | `PASS`：23份Markdown、10份JSON、0错误；无空白或敏感内容问题 | 仅仓库文档、JSON、格式及协作信息必要性，不替代 ArkTS/Native 构建 |
| 真机正常/异常 Native 调用及拒绝后恢复 | `PASS` | 受控重启后依次观察未调用、42、NaN具体异常、溢出具体异常、再次42；详见设备证据 |
| VPN/通知、TUN/fd/出口保护与生命周期实验 | `NOT RUN` | 尚未实现这些探针，不能由标量调用推断平台行为 |

构建环境为 DevEco CLI 1.3.0-stable、DevEco 26.0.0.821、API26 SDK 26.0.0.105、Hvigor 6.26.4、BiSheng Mobile CPU STD 205.1.0.B061；实际解析版本与工程 `runtimeOS: HarmonyOS` 一致。构建前在执行环境指定 `DEVECO_CLI_STUDIO_PATH=<DevEcoContents>`；产物和本机日志均不入库。

| 产物（相对 `spikes/harmony-vpn/`） | 字节数 | SHA-256 |
| --- | --- | --- |
| `entry/build/default/outputs/default/entry-default-unsigned.hap` | 1400315 | `1ad7a7ca3edb2c5b92226af1c3e96e34ebce4049f0bfefb04531236454041ad9` |
| HAP 内 `libs/arm64-v8a/libnativeprobe.so` | 7536 | `35a2549cfe767c80eb45392482cc5e9074c853ce25e888ace0df4256bb725f11` |

集成复核确认上述基准包内 `.so` 与对应 `entry/build/default/intermediates/stripped_native_libs/default/arm64-v8a/libnativeprobe.so` 一致。异常观察页面只展示实际消息，不自动判定预期异常通过；平台验证负责人已在设备序列中核对具体异常和拒绝后的正常返回，未将任意异常视为参数拒绝成功。独立审查覆盖源码、配置与产物，完整 VPN 真机验收仍未通过。

## VPN 与会话增量验证

2026-09-26 使用含 Go 会话和 VPN Extension 的同一调试签名产物，完成已授权路径20次正常 TUN 创建/停止、2次立即取消，以及离开实验页面后清理并返回不自动重连。每次正常启动有同进程 `F_GETFD` 有效结果和外部 TUN 存在证据；停止后两项 Native fd 查询均为 `EBADF`，外部 TUN 消失。UI 与 Extension 的进程不同，实验私有文件通道可交付命令和快照。环境、源码/包摘要、独立审查及实际输出见[组合设备证据](../evidence/2026-09-26-session-probes.md)。

`FileIO.statSync` 和 Native `fstat` 对有效 TUN fd 的权限拒绝不能作为关闭判据；探针新增只读 `F_GETFD` 与独立元数据观察，未手动 close 或 dup 原 fd。正常停止只支持受检版本和配置的结论，不能推导 fd 复制、阻塞读唤醒或完整失败路径。`/proc/net/route` 未展示策略路由，尚无真实流量出口证据。

2026-09-22 首次授权尝试曾观察到允许回调及 start resolve、却没有有效 Extension 快照，原因尚未定位。后续已授权启停通过不能覆盖该问题。首次拒绝、弹窗取消/迟到同意、设置撤销、失败注入、TUN 读写、保护策略、通知、切网及非对称进程终止仍为 `NOT RUN`；完整验收项保持未勾选。

2026-09-27 的固定组合产物在 API26 平板补充验证：缺少有效 Want 启动标识时，从已校验私有命令中仅关联“未创建”的停止回执，不借此创建 TUN；当前尝试收敛后，显式再次请求才创建 TUN。随后正常停止的两项 fd 查询均为 `EBADF`，外部 `vpn-tun` 消失。见[桥接与 VPN 补充证据](../evidence/2026-09-27-bridge-recovery.md)。此回执修复避免缺快照使尝试无法收敛；首次授权弹窗的完整时序及未收到有效 Want 启动标识的原因仍未证实，平板结果也不替代手机验收。

2026-09-27 后续独立 sing-box 加载实验在安装前查询到旧探针进程的 `SIGSEGV` 报告，栈含系统 `VpnObserver`；具体产物归属、触发时序与根因未确定。记录已私有留存，详见[加载证据](../evidence/2026-09-27-singbox-load.md)，不归因于本轮 sing-box 调用。后续 VPN 固定产物实验须同时观察这一历史问题是否重现，不以此前短会话通过推定其已解决。

## 风险、阻塞与下一步

风险仍包括首次授权启动时序、取消后的迟到资源、出口保护范围、fd 复用及进程连带终止。下一步先固定受控 TUN 读写实验的产物与所有权记录，验证停止/关闭，再完成一个 IPv4 TCP 保护成功与拒绝对照。首次授权缺快照、拒绝/撤销等保留为完整矩阵的待验证项，不阻塞这个已授权路径实验。通知方案边界见[平台研究](../research/platform-feasibility.md#通知与返回前台)。现有 Want、同 HAP 私有通道与进程观察可以支持 M1-004 开始实际 IPC 实验，但尚不能向 M1-002 交付已验证的 fd/protect 数据路径契约。
