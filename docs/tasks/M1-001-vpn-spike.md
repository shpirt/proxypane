# M1-001：HarmonyOS 7 / API 26 VPN 真机验证

- 状态：done（M1 范围按 [ADR 0006](../decisions/0006-baseline-and-m1-scope.md) 收口；IPv6 须以 `fe80::` 为路由网关由 VPN 接管（[ADR 0008](../decisions/0008-ipv6-bypass.md)）；移出事项见[完成结论](#完成结论)）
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

### 受控读写与 IPv4 TCP 的实验设计

2026-09-27 使用 DevEco CLI `1.3.0-stable` 读取官方本地[VPN 指南](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/net-vpnextension)和[API 参考](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-net-vpnextension)，并核对 API26 / SDK `26.0.0.105` 的 `ets/api/@ohos.net.vpnExtension.d.ts`：`create` 返回 TUN fd，`protect` 异步保护 socket，列有无效 fd 错误 `2203004`，`isBlocking` 默认 false；指南示例先保护隧道 socket，再创建 VPN。在线动态正文未完整取得，本地正文未标更新日期；以下为待验证方案，声明不证明 Native socket 可用或具体关闭语义。

1. **固定输入与观测。** 保留当前单会话、应用白名单、非阻塞 TUN 与显式窄路由；不加默认路由或 DNS。用独立实验配置选择“本地回送”或“受保护 TCP”，仅接受本地注入的 IPv4 字面量、合法端口和短关联标识，不读订阅。开发主机具备 Python 和 `tcpdump`，可准备绑定指定测试网卡、单连接、限长并有截止时间的 TCP 回送端点；目标设备必须能经物理网络到达该地址，不能使用设备的 loopback。端点/抓包权限、同网连通及防火墙尚为 `NOT RUN`；先在 VPN 未启动时用无秘密标识校准接收与抓包，保存实际网卡/过滤条件于私有证据。缺少校准不得把“未收到”判为未发送。
2. **TUN 读写。** 继续使用现有保留测试地址的 `/32` 路由；UI 发一个固定 IPv4 UDP 本地测试包，Native 唯一读线程从 TUN 副本读取，校验版本、长度、无分片、目标、端口与标识后交换地址/端口、重算校验和并写回，UI 核对实际收到相同标识。只处理该有限夹具，其余包计数后丢弃，不转发到外网；这只证明 TUN 双向交付，不验收 UDP 出口。先保存一个收发成功样本，再在无包等待中停止，观察取消唤醒和线程退出。写返回长度不足、解析不符或超时均不得记成功。
3. **fd 与停止顺序。** `ProbeVpnAbility` 仍保管 `create` 的原 fd，仅通过平台 `destroy` 结束它；Native 在返回实验句柄前以 `fcntl(F_DUPFD_CLOEXEC)` 取得一个自有副本，并创建唤醒 fd，任一步失败只回收已取得资源。核对 `F_GETFL` 非阻塞状态，不改借入 fd 的状态标志。一个 Native worker 使用 `poll(TUN, wake)` 加单调时钟截止时间处理 `EINTR/EAGAIN`，不靠另一线程 close 唤醒；停止先拒绝新工作并置取消、唤醒，再异步 join，由唯一所有者关闭副本/唤醒 fd，最后才 `destroy` 并沿用现有原 fd/外部 TUN 观察。副本关闭后原 fd 仍有效、destroy 后原 fd 查询及 TUN 消失分别记录，不以数字相同推断身份。SDK `native/sysroot/usr/include/{unistd.h,poll.h,fcntl.h,sys/eventfd.h}` 有对应入口；实际组合仍待验证。超时或关闭不确定保留失败状态，不能复用句柄或再启动。
4. **一个 TCP 成功对照。** 本轮先选逐 socket `protect`，以便隔离每次连接并构造明确拒绝；不据此否定或选定最终 process 策略。Native 在 Extension 进程只创建未 connect/send 的非阻塞 IPv4 TCP socket，Extension 事件线程等待 `connection.protect(fd)` 成功，再创建带测试端点 `/32` 的 VPN 并放行同一 socket 的有界 connect/send/receive。正式判定前，由 UI 的独立受控 TCP 业务探针确认同一端点的 SYN 确实进入 TUN 并被丢弃、未到达物理端点；这是有意被 VPN 捕获的测试输入，不是内核出站。若局域网策略绕过该路由，端点不能区分保护效果，本轮应报告观测不足。成功必须同时有实际保护结果、端点回显/物理网卡记录及该 Native socket 在 TUN 的零捕获；以各自源端口、时间窗和应用标识关联，不能仅看 Promise。
5. **拒绝与取消。** 在独立尝试中保留新建但未联网的有效 socket，故意向同一 `protect` 调用传无效 fd，记录实际同步异常或拒绝及错误码；即使意外 resolve 也不得放行真实 socket。正常拒绝进入共用失败清理，要求实际 connect/send 调用计数为零，并与已校准端点和网卡窗口对照；这仅验证无效参数拒绝，不冒充有效 fd 被服务拒绝。有效 fd 的保护正在进行时，取消只撤销放行资格，保留 fd 至平台 Promise 终结，再按操作 ID/epoch 消费迟到结果并关闭；超时且平台未结束时不得提前关闭后复用 fd，也不得宣布清理成功。等待、I/O 和整轮执行均设外部截止时间，遇保护挂起或首个可复现失败即保留证据并收口。

供同一 Extension 内 ArkTS/Native 使用的最小接口草案如下；只修改探针接口，不提前冻结正式 `CoreAdapter`，fd 不进入 UI 文件通道或 IPC：

| 草案 | 所有权与可观察结果 |
| --- | --- |
| `tunProbeStart(originalFd, epoch, fixture) → id`；`tunProbeSnapshot(id)`；`tunProbeStop(id) → Promise<snapshot>` | Native 拥有副本、唤醒 fd、worker；快照含读写包/字节、校验错误、worker/副本状态；stop 只有 join 和自有 fd 释放后成功，支持重复读取终态 |
| `tcpProbePrepare(epoch, endpoint, marker) → { id, socketFd }` | Native 拥有未连接 socket；`socketFd` 只临时借给同进程平台保护，操作使用不可复用 ID |
| `tcpProbeProtectionSettled(id, outcome)`；`tcpProbeRun(id) → Promise<result>`；`tcpProbeCancel(id)` | ArkTS 必须在实际 protect 终结后回执；run 另须当前 epoch、保护成功且未取消，才允许 worker 联网；取消不等于保护已结束。结果记录阶段/原错误、实际 connect/send 次数、回显及释放状态；未确认释放不提供成功终态 |

I/O 留在 Native，完成通知使用所属环境的异步工作，不在 ArkTS 事件线程 join 或跨线程访问 ArkTS 对象；Promise 结算沿用已验证的一次性 deferred 约定。以上为设计基线；本地回送现已按[设备证据](../evidence/2026-09-27-tun-echo.md)完成实现、构建与一次平板实验，实际入口为 `tunEchoStart/Snapshot/Stop/Send`，约定见[探针接口](../../spikes/harmony-vpn/PROBE-CONTRACT.md#受控-tun-本地-udp-回送)。TCP 接口、端点校准及保护对照仍为 `NOT RUN`；完整验收项不因单个子实验通过而勾选。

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
- [x] 授权与撤销行为有证据，必需权限可用；测试包的可用性与公开分发资格分开记录。拒绝与允许见[授权证据](../evidence/2026-10-09-authorization.md)；取消、返回键、放弃后迟到同意与首次允许后的套接字启动见[手机平台证据](../evidence/2026-10-11-phone-platform.md)；未找到系统内撤销入口，卸载清除授权；分发资格由 [M1-003](M1-003-distribution-feasibility.md) 单独记录。
- [x] 获取并使用 TUN fd；保护后 socket 的请求到达预期外部端点，保护失败不发送（限 IPv4 TCP；失败为注入，平台自身返回错误未覆盖）。见 [TUN 回送](../evidence/2026-09-27-tun-echo.md)、[TCP 保护](../evidence/2026-09-29-tcp-protect.md)、[保护失败](../evidence/2026-09-30-protect-fault.md)。
- [x] fd、网络监听、回调与系统 VPN 在停止/失败时释放；重复 20 次 spike 启停无残留（91 轮控制模式 sing-box 会话，平板 Wi-Fi，轮次间隔约 18 秒）。见[重复启停证据](../evidence/2026-10-09-repeat-cycles.md)、[保护失败](../evidence/2026-09-30-protect-fault.md)、[组合](../evidence/2026-09-30-combined.md)。
- [x] 后台/进程退出行为与 OS 约束明确；不保留与官方/真机相矛盾的常驻承诺。进程退出与 IPC 断开已明确（[控制 IPC](../evidence/2026-09-30-control-ipc.md)，[章程](../project-charter.md) 约束 6）；长时间后台中系统可单独终止 Extension，已作为平台缺陷接受、不做保活（[后台](../evidence/2026-10-09-background.md)）；熄屏 125 秒会话不受影响（限充电，[手机平台证据](../evidence/2026-10-11-phone-platform.md)）；系统回收的触发条件未知，随平台缺陷一并在系统更新后复测。
- [x] entry主进程死亡时其他Ability的实际终止范围、Extension单独死亡时UI的可用性均有外部观察；恢复设计与实测一致，不依赖强杀时onDestroy执行；系统资源释放有外部证据，重开应用不自动连接。见 [控制 IPC](../evidence/2026-09-30-control-ipc.md)、[Native 服务端](../evidence/2026-09-30-native-control.md)。
- [x] 选定出口保护策略，作用域、失败、取消、网络变化、UI下载影响及重启失效语义有证据。逐 socket 保护（[ADR 0005](../decisions/0005-egress-protection-and-core-toolchain.md)）只作用于交给它的 socket，不影响 UI 下载，也没有跨会话或重启后需要失效的状态；失败与取消见[保护失败](../evidence/2026-09-30-protect-fault.md)与[控制通道 v2 证据](../evidence/2026-10-11-control-v2.md)；Wi-Fi 与蜂窝互切后新建的受保护连接经当前网络外发（[手机平台证据](../evidence/2026-10-11-phone-platform.md)）。应用订阅下载的出口策略由 M3-001 按测试策略验证。
- [x] M1-002 可以依据已验证的 fd/protect/线程接口对接；结论为通过，见 [M1-002](M1-002-native-core-spike.md#完成结论)。
- [x] IPv6 的实际行为有证据：IPv6 路由以 `fe80::` 为网关时，路由进 VPN 的 IPv6 流量进入 TUN，保护对 IPv6 socket 生效，`::/0` 可阻断；以 `::` 为网关的路由被操作系统内核拒绝而平台不报告；未声明 IPv6 时 IPv6 绕过 VPN。见[手机平台证据](../evidence/2026-10-11-phone-platform.md)、[ADR 0008](../decisions/0008-ipv6-bypass.md)。
- [x] 平台 `protect` 作用于桥接以 `F_DUPFD_CLOEXEC` 复制的副本时覆盖原 socket（负对照：不保护的直连拨号回流 TUN）；ArkTS 线程阻塞、迟到回执与拨号已放弃的路径中，平台调用只落在桥接持有的副本上。见[控制通道 v2 证据](../evidence/2026-10-11-control-v2.md)。
- [x] Extension 可不创建 VPN 而只开放控制端点，存活至空闲上限（已测 120 秒，UI 前台）后自行调用 `stopVpnExtensionAbility` 结束；Want 不带参数的启动经控制通道完成会话启动（应用已授权）。见[控制通道 v2 证据](../evidence/2026-10-11-control-v2.md)。

审查：独立技术审查（未参与实现）于 2026-09-30 依据所链证据复核上述两项勾选及一项撤回，范围限勾选文字与所链证据，见 [M1 阶段结论](../reviews/2026-09-30-m1-stage-review.md#独立复核)。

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

2026-09-22 首次授权尝试曾观察到允许回调及 start resolve、却没有有效 Extension 快照；2026-10-09 已定位：首次允许后系统重建 Want 启动 Extension，顶层不含调用方参数（[授权证据](../evidence/2026-10-09-authorization.md)）。后续已授权启停通过不能覆盖该问题。首次拒绝、弹窗取消/迟到同意、设置撤销、失败注入、TUN 读写、保护策略、通知、切网及非对称进程终止仍为 `NOT RUN`；完整验收项保持未勾选。

2026-09-27 的固定组合产物在 API26 平板验证：缺少有效 Want 启动标识时，从已校验私有命令中仅关联“未创建”的停止回执，不借此创建 TUN；当前尝试收敛后，显式再次请求才创建 TUN。随后正常停止的两项 fd 查询均为 `EBADF`，外部 `vpn-tun` 消失。见[桥接与 VPN 补充证据](../evidence/2026-09-27-bridge-recovery.md)。此回执修复避免缺快照使尝试无法收敛；首次授权弹窗的完整时序及未收到有效 Want 启动标识的原因仍未证实。

2026-09-27 后续独立 sing-box 加载实验在安装前查询到旧探针进程的 `SIGSEGV` 报告，栈含系统 `VpnObserver`；具体产物归属、触发时序与根因未确定。记录已私有留存，详见[加载证据](../evidence/2026-09-27-singbox-load.md)，不归因于本轮 sing-box 调用。后续 VPN 固定产物实验须同时观察这一历史问题是否重现，不以此前短会话通过推定其已解决。

2026-09-27 新固定 Native-only 产物完成一次真实本地 UDP 经 TUN 回送及空闲读等待中的主动停止：发送端精确接收；读7/写1/拒绝6；线程归零、副本与唤醒 fd 关闭，原 fd 在 destroy 前仍开放、之后两项查询均 EBADF，外部 TUN 消失。额外拒绝报文来源未核实，首次脚本的“仅一个包”假设失败已保留；按实际契约独立复核通过。Native/Go 两种模式构建通过，精确摘要及宿主边界见[本地回送证据](../evidence/2026-09-27-tun-echo.md)。该结果不替代完整 fd/保护验收。

2026-09-29 在同一平板实施受控 IPv4 TCP 对照（Native 探针 `tcpProbe*` 与按端口的 TUN 观察，见[探针约定](../../spikes/harmony-vpn/PROBE-CONTRACT.md#受控-ipv4-tcp-保护对照)）。局域网端点的两轮因内网路由优先于 VPN `/32` 路由而观测不足；改用公网测试服务器后，Extension 与 UI 进程的4项未保护对照全部进入 TUN、未到达服务器，Extension 内 Native socket 经 `protect` resolve 后连接则到达公网端点并精确回显、TUN 零捕获。`protect` 对无效描述符返回 `2203004`，拒绝路径 connect 计数为0。本实验在 VPN 创建后保护新 socket，与上文草案的创建前顺序不同；结论只覆盖 Wi-Fi、IPv4 TCP 与该时序；平板结果按[设备类型规则](../workflow.md#记录格式)无需在手机重复。详见 [TCP 保护证据](../evidence/2026-09-29-tcp-protect.md)。

2026-10-09 在平板完成 91 轮控制模式启停（另加修复后 16 轮），无 VPN、TUN 或 Extension 残留；发现并修复控制客户端未关闭 `LocalSocket` 实例的描述符遗留。平台 `protect` 仅对无效描述符号返回 `2203004`，对非 socket 描述符与已销毁的 connection 仍 resolve。见[重复启停证据](../evidence/2026-10-09-repeat-cycles.md)。

同日验证 VPN DNS，见 [VPN DNS 证据](../evidence/2026-10-09-vpn-dns.md)：未设置 `dnsAddresses` 时应用系统解析不经隧道；设置后 VPN DNS 的肯定答复被采用，但 NXDOMAIN、SERVFAIL、REFUSED 或无应答时系统解析器改用 VPN 之外的 DNS（ArkTS 与 Native 一致）。

同日完成首次授权的拒绝与允许，见[授权证据](../evidence/2026-10-09-authorization.md)：拒绝时无 Extension、无 TUN，启动 Promise 拒绝且无错误码，再次启动会重新弹窗；首次允许后系统自行启动 Extension，但 Want 顶层不含调用方参数（与 API 参考不一致或嵌套于 `myParams`），已授权后的启动正常携带参数。未找到撤销入口，卸载会清除授权。

## 风险、阻塞与下一步

风险仍包括首次授权启动时序、取消后的迟到资源、出口保护范围、fd 复用及进程连带终止。逐 socket 保护的 IPv4 TCP 成功/无效参数对照已在平板取得有限证据（端点须为非局域网地址）；2026-10-08 对照显示 `protectProcessNet` 在 `create` 前后调用均 resolve，但不保护同进程 Native socket（[保护覆盖证据](../evidence/2026-10-08-protect-coverage.md)），出口保护选定逐 socket 模式；切网后语义已于 2026-10-11 验证。本地 UDP 回送与停止已取得有限证据。首次授权缺快照、拒绝/撤销等保留为完整矩阵的待验证项，不阻塞这个已授权路径实验。通知方案边界见[平台研究](../research/platform-feasibility.md#通知与返回前台)。现有 Want、同 HAP 私有通道与进程观察可以支持 M1-004 开始实际 IPC 实验。可向 M1-002 交付的有限契约：Extension 进程内 Native 新建 TCP socket，在 VPN 运行中经同进程 `protect` resolve 后再连接即可绕过 VPN；取消、失败与其它协议尚未验证，不能作为完整保护契约。

## 完成结论

2026-10-11 按 [ADR 0006](../decisions/0006-baseline-and-m1-scope.md) 收口。API 26 真机上已证实：授权的拒绝、允许、取消与迟到同意；TUN 读写与释放；逐 socket 保护及其失败、迟到与副本语义；进程死亡语义；VPN DNS 回退；切网与短时熄屏；长时间后台中 Extension 被单独终止（接受的平台缺陷）。IPv6 以 `fe80::` 为路由网关时可由 VPN 接管（单个 `/128` 经保护直连、`::/0` 拒绝，限蜂窝与 VPN 应用自身流量），以 `::` 为网关的路由被操作系统内核拒绝而平台不报告。结论汇总见[平台事实索引](../research/platform-feasibility.md#已证实事实索引m1)。审查：执行者自查，结论限于各证据的观察范围；M1 Go 复核时独立复核。

| 事项 | 去向 |
| --- | --- |
| IPv6 平台项：保护失败路径、声明 IPv6 时的切网、Wi-Fi IPv6、其它应用与其它系统构建上的复测 | [ADR 0008](../decisions/0008-ipv6-bypass.md)，M2-002 |
| 经代理节点承载 IPv6、`::/0` 与承载并存、AAAA | ADR 0008，M3-003 |
| 切网时既有连接的行为与恢复、多次往返切换、飞行模式与无网恢复 | M2-002 会话协调器与平台契约 |
| 通知与系统 VPN 指示 | M3-002 |
| 未充电或更长时间的熄屏、系统回收触发条件 | 随后台平台缺陷在每次系统更新后复测 |
