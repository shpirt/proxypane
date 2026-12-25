# M2-002：会话协调器与平台契约

> 本任务中的日志脱敏与诊断复制记录对应当时版本。当前内核日志与导出行为见 [M3-008](M3-008-log-improvements.md)。

- 状态：in_progress（平板首次授权已修复，持续新拨号并发下的真机断开与资源回收待验证）
- 负责人：会话与平台集成负责人
- 依赖：M1-001/002/004 的技术结论；M2-001 正式工程基线与签名装机证据
- 关联：[架构](../architecture.md#会话与事件)、[控制通道 v2](../decisions/0007-control-channel-v2.md)、[M1 Go 条件](../reviews/2026-10-11-m1-go-review.md#进入-m2-的条件)、[路线图完整范围](../roadmap.md#首批任务)

## 目标与范围

在正式工程落实 Extension 会话协调、平台 VPN 与内核适配、控制协议 v2，验证生命周期、保护与故障清理。完整移入项及真机范围以路线图与 M1 Go 条件 C1–C4、C10 为准，不在此复制矩阵。

首个切片位于 `modules/contract/Session.ts` 与 `apps/harmony/vpn/SessionCoordinator.ts`：单个协调器独占一个 SessionDriver；驱动拥有包括启动中间态在内的所有资源，协调器只拥有操作身份、取消标记和异步工作的顺序。重复操作合并，活动会话拒绝其他操作；停止先同步发布取消，再等待启动结算与释放；清理失败保持 Failed 并阻止启动，仅允许再次停止以重试清理。最近操作的终态保留到下一操作，防止同一操作的迟到重试重新连接。

非目标：本切片不接入 UI、VPN Extension、真实内核启动或控制传输；不冻结完整 CoreAdapter。启动截止时间默认 10 秒，可在构造时显式指定正整数毫秒；这是协调器保护上限，不是启动性能预算，也不同于 Extension 空闲自停。停止同步置取消标记并结算 `whenCancelled` 通知，以唤醒驱动的可取消等待。状态事件、服务 epoch 和适配器实际资源回收在后续切片落实。停止等待上限见下方切片。SessionDriver 必须有界响应取消并结算；若其不结算，协调器保持 Stopping，不能声称资源已释放。

## 验收

- [x] 主机行为验证：重复启动不重复分配；不同操作不能并发；启动中停止及晚到成功不能进入 Connected；停止完成前不可重启。
- [x] 主机故障验证：启动同步/异步失败走释放；清理失败阻止启动，重试清理成功后才可再次启动；快照不泄露驱动原始错误。
- [x] 首个切片独立复核（仅平台无关协调器，见下表）。
- [x] 主机验证取消通知、启动截止时间及超时后的晚到结果；超时不能提前放开新启动。
- [x] 本地 HAR 接入及隔离 ArkTS 消费夹具构建；正式 UI 尚不使用协调器。
- [x] 资源驱动的获取/保护/逆序清理、HarmonyOS 平台封装及主机故障测试；隔离 ArkTS 消费构建。
- [x] Native 会话所有者：每进程一次会话、保护派发与回调排空、环境退出不关闭已交出副本、终态后结束 Extension；主机与隔离 ArkTS 构建验证（独立复核与真机见下方切片）。
- [x] sing-box 配置派生、真实 TUN 启停与资源释放的真机验证（[首次端到端运行](../evidence/2026-10-12-extension-e2e.md)；故障路径见下方切片的 NOT RUN 项）。
- [x] 控制协议 v2、快照/事件、客户端复用与恢复，含服务 epoch 门禁（已完成：hello 修订号、epoch、幂等 start/stop、拉取快照、订阅/退订、合并 `state` 事件、1 Hz `traffic` 采样、Native 脱敏日志环形缓冲与游标拉取、`ControlSessionClient` 传输丢弃/退避重连/自动重订阅/`attach`/停止优先，独立复核 `PASS`（`dbe7cda`）；平板真机回归 `PASS` 见[设备回归证据](../evidence/2026-11-26-m2-device-regression.md)；限：瞬断自动重连到存活会话与自动重订阅仅主机测试、后台/熄屏空闲存活、`POLLHUP` 移除、分帧收发顺序设备复核、不同 uid 拒绝、手机与 100 次重连长稳未测）。
- [ ] C1–C4、C10 的设备与故障回归，逐项记录实际范围（已完成平板 Wi-Fi/IPv4 范围：C1 `fe80::` 路由无误、C2 `:vpn` SIGKILL 恢复与状态推送、C3 其它应用默认路由与 VPN DNS、C4 UDP/UDP DNS 平台保护失败不外发、C6 35 秒后台与故障构建约 20 小时跨夜存活、正式空闲 10 秒自停与 `core_start_failed` 清理，见[设备回归证据](../evidence/2026-11-26-m2-device-regression.md)；另已完成手机蜂窝 IPv6 下 `vpn-tun` + `fe80::` 默认路由与端到端 IPv6 HTTPS 200 实测，见[手机端证据](../evidence/2026-11-30-phone-m3-ipv6.md)，以及手机端经真实代理节点 IPv6 转发、IPv6 UDP DNS + IPv6 TCP `protect` 失败注入无回环、Wi-Fi↔蜂窝 20 轮连续切网 20/20 存活恢复，见[手机端深度验证证据](../evidence/2026-12-01-phone-ipv6-deep-verify.md)；该轮未完成：[M1 Go 条件](../reviews/2026-10-11-m1-go-review.md#进入-m2-的条件) 中故障注入外部观察端抓包对照、飞行模式/无网恢复、阻塞保护重叠断开与 C4 停止后会话门禁、`cache.db` 沙箱落盘核查、Go runtime 长期 RSS 基线与首次拒权弹窗）。首次拒权已补测，见[限制与下一步](#限制与下一步)。

## 证据

- [手机隧道状态与扩展生命周期对照及修复范围](../evidence/2026-12-19-vpn-tunnel-liveness.md)

主机验证使用已有 DevEco 工具中的 Node v24.14.1 与 TypeScript 4.9.5，不新增依赖；本轮独立运行，尚未接入统一 CI：

```sh
python3 tests/session/run_tests.py --node <DevEco工具目录>/node/bin/node --tsc <DevEco工具目录>/hvigor/hvigor/node_modules/typescript/lib/tsc.js
```

| 验收项 | 结果 | 证据与边界 |
| --- | --- | --- |
| TypeScript 严格类型检查与生命周期故障测试 | `PASS` | [主机测试](../../tests/session/coordinator.test.cjs)；不等同于 ArkTS 构建 |
| 失败对照 | `PASS` | 在临时副本中分别放开并行启动、允许晚到 Connected、将清理失败置 Idle、允许已停操作重启，四项均被测试拒绝；另注入永不结算的测试 Promise，确认 5 秒 watchdog 以失败退出，防止 Node 空闲退出形成假通过；原实现未改动 |
| ArkTS 应用接入与真机 | `NOT RUN` | 本切片尚未接入应用；驱动仅为故障测试替身 |
| 独立复核 | `PASS` | 独立技术审查基于 `c643a6a` 与固定切片快照（SHA-256 `df54ae10a282c349a6ef67e3bd76348939228d7e4e08752a0dc93a7760c91f98`），追加复核测试 watchdog 与 release 契约修正；修正后无阻断项 |

复核发现原测试入口可能在等待未结算 Promise 时退出 0；已补充 watchdog，独立复核确认挂起的 stop 在 5 秒后退出 1。复核者另外独立运行类型/行为测试与四个失败对照，结果均为 `PASS`。最终受检测试 SHA-256 为 `b50b35c9419d16c2b563902036bf9e57bbf279db81f4524b25df5f7356beb0e0`，契约文件 SHA-256 为 `385d261894825a8ab7e1db4d78b09caeba39faeacb5a49f27777a488d61885a8`。本复核不覆盖应用构建与真机。

## 取消通知与启动截止时间切片

基线 `d654d1b`。协调器拥有启动定时器，在就绪、启动失败或显式停止时清除；超时设置 `start_timeout` 并调用统一停止路径。驱动取消导致的拒绝不覆盖主动停止或超时原因。驱动必须等待已发出的资源获取结束，不能用 Promise race 丢弃晚到资源。

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 严格类型与行为测试 | `PASS` | 取消唤醒、迟注册等待者、超时后拒绝并发、晚到失败、清理前保持 Stopping、就绪后不受启动超时影响、超时参数校验；原生命周期测试回归 |
| 失败对照 | `PASS` | 去掉取消通知、去掉超时停止、覆盖超时错误原因，测试分别失败；仅修改临时副本 |
| 独立复核 | `PASS` | 独立技术审查以 `d654d1b` 与补丁 SHA-256 `264d850272382786c8d9da2afc705f5245113a82676b8abb5857cab66d3cb41f` 在临时目录还原，运行类型/行为测试、三个失败对照，并补查定时器清除、超时晚到成功/拒绝与 runner 超时传播；无阻断项。不覆盖 ArkTS 构建 |
| 隔离 ArkTS 消费探针 | `FAIL` | 直接跨 entry 模块相对导入协调器被 `useNormalizedOHMUrl` 拒绝（00309001）；下一切片须通过本地模块依赖接入，不关闭严格选项 |
| 真机 | `NOT RUN` | 尚未接入真实驱动 |

## 本地模块与 ArkTS 编译切片

基线 `0b23f68`。contract 与 vpn 以本地源码 HAR 注册；通过 `@proxypane/contract`、`@proxypane/vpn` 入口导出，保持工程的 normalized OHM URL 严格选项。entry 只依赖 contract。隔离测试页面直接消费 vpn，并实现 SessionDriver；产品页面不变。主机 TypeScript 测试使用 paths 映射同一源码入口，不安装额外依赖。

```sh
# 正式工程目录中运行
devecocli build --modules vpn entry --build-mode debug
# 仓库根目录；输出目录必须不存在
python3 tests/session/prepare_compile.py --output build/session-compile-check
# 隔离工程目录中运行
devecocli build --modules entry --build-mode debug
```

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 正式 HAR/HAP 构建 | `PASS` | 本地模块依赖解析与打包；产物未签名 |
| 隔离 ArkTS 消费 | `PASS` | `.ets` 经 HAR 入口构造协调器、实现 TS 驱动接口并引用取消通知；修复前跨模块相对引用触发 00309001，包名引用通过 |
| 主机类型与生命周期回归 | `PASS` | 通过同一 HAR 入口的 paths 映射执行原故障测试 |
| 包检查与 SBOM | `PASS` | sing-box 单内核库清单、桥接依赖与 67 包许可证清单；`python3 -m unittest scripts.tests.test_build_app scripts.tests.test_sbom` 16 项回归通过 |
| 独立复核 | `PASS` | 独立技术审查从 `0b23f68` 与变更快照 SHA-256 `75e2188729de8ebc5583886290e1413c391671385c58be12de90c0bed8127b1c` 还原：主机类型/生命周期、文档检查、隔离脚本保留文件/替换页面/依赖路径/拒绝覆盖及越界输出均通过；核对真实构建日志，无阻断项。复核者未重跑 Hvigor 或设备 |
| 安装与运行 | `NOT RUN` | 此切片仅编译验证，不将测试驱动当成真实 VPN |

本轮最终正式未签名 HAP SHA-256：`335953da33d8b12b04c95065379ff05e865567d7bbc87ed5010948e48137e24c`；隔离消费夹具 HAP：`ff96603a337a61f444cb5198a9fb18b56d4dc076faa02e5559ce0752f37461d7`。两者用途不同，均未安装。

构建仍提示本地源码 HAR 依赖不适合独立发布；本工程不发布 HAR。当前 Hvigor 还按工程模块名匹配 scoped 包名，产生 Missing module info 提示；模块路径与实际消费构建均已验证，不将此警告解释为通过真实平台契约。HAR 初始版本采用官方要求的 1.0.0；未签名提示符合本轮仅构建的范围。

配置依据：DevEco 本地官方文档 `har-package`、`ide-har-import`、`hap-to-har`、`ide-oh-package-json5` 与错误码 `ide-hvigor-errorcode-00309`（2026-10-11 核验）。

## 资源驱动与 HarmonyOS 平台封装切片

基线 `e54d410`。`ResourceSessionDriver` 通过 SessionPreparation 取得本次会话的 TunnelResource 与 CoreResource；准备阶段仅解析与校验不可变配置，不获取 VPN/内核/监听资源。驱动保存资源所有者后才 open；打开或启动失败仍保留所有者用于清理。协调器等待获取阶段结算后调用 release。

保护回调捕获本次 attempt，拒绝旧会话、已取消或正在清理的请求；入场 fd 校验为非负 int32。只允许 Native 桥接传入自有副本；平台调用结算前由桥接保留，驱动不 close fd。平台成功返回后再次检查取消，不把晚到成功当成继续外发许可。清理顺序为：关闭保护入口 → stop 内核与其 TUN 副本 → 等待已入场的平台保护 → drain Native 回调与副本 → close 平台 VPN/原 TUN。失败保留所有者，重试跳过已成功完成的清理阶段。

`HarmonyTunnel.ets` 调用真实 `VpnConnection.create/protect/destroy` API；create 失败保留 connection，destroy 成功才清空；destroy 失败后拒绝保护并允许重试。构造时传入本次会话私有且已验证的 VpnConfig 与延迟创建 connection 的工厂。该类不负责配置解析或路由派生；目前没有生产 SessionPreparation 或 sing-box CoreResource 实现，因此尚未在正式应用创建 VPN。

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 主机严格类型与故障测试 | `PASS` | `run_tests.py`；加入 [资源测试](../../tests/session/resources.test.cjs) 与 [平台封装测试](../../tests/session/platform.test.cjs)，验证取消中获取、失败清理、保护排空、旧回调、分阶段重试、非法 fd 和平台异常传播 |
| 平台封装主机测试方式 | `PASS` | 从实际 `.ets` 语法转译后注入假的 VpnConnection；只证明封装行为，不证明平台 API 行为或类型兼容 |
| 失败对照 | `PASS` | 临时副本跳过保护排空、接受停止后的保护成功、允许旧回调、destroy 失败前丢弃 connection，四项均触发断言失败 |
| 隔离 ArkTS 构建 | `PASS` | `prepare_compile.py --output build/session-resource-compile` 后运行 `devecocli build --modules entry --build-mode debug`；消费 ResourceSessionDriver 和 HarmonyTunnel，验证真实 API26 类型 |
| 包检查与 SBOM | `PASS` | 单 sing-box 包检查与许可证清单 |
| 独立复核 | `PASS` | 独立技术审查从 `e54d410` 与快照 SHA-256 `02917738f5a75cd862c54fd16e7474be55f8eda90f5dd49c84c7a225e424c188` 还原，运行严格类型与三组故障测试，并补测两个在途保护交错结算及并发 release 合并；清理顺序、所有者保留与阶段重试无阻断项。不覆盖真机 |
| 真机创建、保护与销毁 | `NOT RUN` | 尚缺 Native CoreResource 与经过校验的配置派生实现，不把替身测试当作真机证据 |

本轮隔离未签名 HAP SHA-256：`4458a7808b8b46eb5d52bcddfb6f043cad9fbf3b03265881580f76340e201946`；未安装。

复核建议已补入 CoreResource 注释：stop/drainCallbacks 拒绝时保留未释放资源，并支持重试；Native 实现须补充实际失败验证。此补充未改变类型或运行逻辑。

编译器提示 create/protect/destroy 可能抛异常；封装刻意将异常传播到驱动和协调器，测试覆盖失败后保留资源与重试，不加吞异常的兜底。另有前一切片已记录的 scoped 包名与未签名提示。

API 签名依据：DevEco 本地官方 `js-apis-net-vpnextension` 与 `js-apis-inner-application-vpnextensioncontext`（2026-10-11 核验）。原 fd 由平台销毁与逐 socket 副本保护的实测依据仍见[架构资源所有权](../architecture.md#平台回调与资源所有权)。

## 停止等待上限切片

基线 `54639a9`。stop 默认最多等待 10 秒，可用构造参数设置正整数毫秒上限；超时返回 `Stopping/stop_timeout`，原获取与释放仍由协调器持有，重复 stop 共享同一结果，禁止新启动与并行释放。实际清理结算后 snapshot 更新为 Idle 或 Failed；仅真实清理失败后才允许重试。成功清理保留原启动失败/超时原因，清除停止超时提示。调用方须继续读取权威快照，不把超时响应解释为断开成功。

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 主机类型与行为 | `PASS` | 三组 session 测试；新增获取未完成、释放未完成、迟到成功/失败、原错误恢复、参数校验与定时器清除 |
| 失败对照与独立复核 | `PASS` | 固定补丁 SHA-256 `07aa373b743777991acf02c2737fed0b45cb489beb30e36b8f7e8692da40a20f`；从基线还原并运行测试，超时提前释放操作门禁、丢弃原错误、漏清定时器三种突变均被拒绝；无阻断项 |
| 隔离 ArkTS 消费构建 | `PASS` | `prepare_compile.py --output build/session-stop-deadline` 后运行 `devecocli build --modules entry --build-mode debug`；仅验证编译，不安装夹具 |
| 真机 | `NOT RUN` | Native 适配与 Extension 尚未接入 |

## 内核失败所有权切片

基线 `72358d1`。Go sessionOwner 在 New/Start/Close 清理结果不明时保留失败，拒绝进程内重启；干净空闲关闭幂等。包装与现有探针同步更新，ABI 记为 `pp-box-1`；上游与工具链版本不变。Native 正式会话桥接尚未接入。[设备实验与限制](../evidence/2026-10-11-box-ownership.md)记录实际产物与回归范围。

```sh
python3 native/cores/sing-box/tests/run_tests.py --go <固定Go工具链>/bin/go
<Node> tests/session/probe-owner.test.cjs <TypeScript安装目录>/lib/typescript.js
```

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 主机故障与失败对照 | `PASS` | Go owner 与真实 Ability 转译测试；忽略 uncertain、伪造关闭成功、按 running 跳过失败获取的清理、过早清除 running 四种突变均被拒绝 |
| 独立复核 | `PASS` | 固定修正快照 SHA-256 `3d58a9c6073296ae6dfd391ecfae04fb7634e87cbba485826ec5370557522180`；最初发现探针消费者误报停止，修正后无阻断项。检查 Go 源码、实际产物摘要、上游关闭语义、C++/Ability 保留门禁。设备实测由实验记录单独证明 |
| 实际内核库、正式 HAP 与探针构建 | `PASS` | 重新编译固定内核包装，两个当前消费者构建通过；正式包单内核检查和 67 项 SBOM，通过 16 项构建/SBOM 脚本测试 |
| 手机最小内核启停与故障门禁 | `PASS` | 无 TUN/无监听配置正常启停、同进程再启动；解析失败可干净关闭、创建失败后拒绝重启；不等同于 VPN 回归 |
| 正式 Native 会话桥接与 VPN 网络回归 | `NOT RUN` | 后续切片接入保护回调排空和 Extension |

## Native 保护副本队列切片

基线 `38f10f2`。`ProtectionQueue` 为每个保护请求持有 CLOEXEC 副本，使用单调 ID 与有界队列。Close/超时唤醒内核线程，但已交给平台的副本只在 Settle 后关闭；未交付请求失效后不再调用平台。晚到成功不能恢复已取消的拨号。队列排空不等于线程或 TSFN 完成，未来会话所有者仍须 join 工作线程并独立等待 dispatcher finalize；尚未接入正式 Node-API。

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| Native 主机测试 | `PASS` | `python3 native/bridge/tests/run_tests.py`；已接入现有 CI 入口。真实 pipe/fcntl/线程覆盖超时保留副本、原 fd 关闭后复用、重复交付、晚到回执、停止门禁、队列满、派发失败和 ID 不复用；控制引擎回归通过 |
| 沙箱内控制测试 | `FAIL` | AF_UNIX bind 被宿主沙箱拒绝；提升权限原样重跑后通过，不计作产品行为失败 |
| API26 目标对象编译 | `PASS` | Native SDK clang++、C++17、全部警告视为错误；仅对象编译，不是 HAP 链接/设备证明 |
| 独立复核与失败对照 | `PASS` | 快照 SHA-256 `440a8933a9e44fc308d5851a3d47931dd09865f51df32bcc5853108056c1f7db`；独立编译运行，提前关闭副本和复用 ID 突变均被拒绝；额外 1000 次 Deliver/Settle/Close 竞争及派发后失败配合 AddressSanitizer/UndefinedBehaviorSanitizer 无报告，无阻断代码问题 |
| 正式 Node-API 和环境退出 | `NOT RUN` | 接入受[平台契约缺口](../research/platform-feasibility.md#m2-环境退出与在途保护的契约缺口)阻断；没有把 Drained 当作环境退出可安全释放的证据 |

## Native 会话所有者切片

基线 `896a514`。依据[进程边界实验](../evidence/2026-10-11-process-boundary.md)，`native/bridge/session/session_owner.*` 为每个 Extension 进程提供唯一的会话所有者，`session_napi.*` 注册 `sessionStart/Cancel/Stop/Drain/Settle/Snapshot` 与环境清理钩子；约定只在[架构](../architecture.md#平台回调与资源所有权)维护。内核接缝 `core_adapter.h` 新增 `PpCoreSetCallbacks/PpCoreStart/PpCoreClose`，由 sing-box 适配映射到 pp-box-1，桥接不按内核分支；内核日志经 hilog 以私有格式输出。保护队列新增有界 `WaitDrained` 与诊断用 `HeldDuplicates`。`NativeCoreResource` 以注入的绑定实现 CoreResource（取消时调用 `sessionCancel`，start 等待 Native 启动返回）；`ExtensionSession` 只接受进程内第一个操作，释放结算后经 `HarmonyExtensionExit`（`stopVpnExtensionAbility`）结束 Extension。尚未接入 VpnExtensionAbility、UI、控制协议或配置派生。

```sh
python3 native/bridge/tests/run_session_tests.py --node <DevEco工具目录>/node/bin/node --tsc <TypeScript>/lib/tsc.js
python3 tests/session/run_tests.py --node <同上> --tsc <同上>
python3 native/bridge/tests/run_tests.py
```

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| Native 会话主机场景 | `PASS` | 真实桥接源码（含 sing-box `core_adapter.cpp`）用 Node v24.14.1 的 Node-API 头文件构建为插件，链接按 `config/cores.json` pp-box-1 声明编译、模拟 Go owner 不确定语义的假内核共享库；10 个场景各在独立进程运行：第二次启动被拒且干净停止后仍拒绝；无效输入不占用进程；启动失败、不确定启动/关闭后持续失败；停止在保护期限前唤醒等待中的拨号（假内核的关闭像真实内核一样等待拨号返回，因此先关闭内核、后关闭保护入口会使停止失败）；排空在未结算副本期间不完成（超时 `callbacks_pending` 可重试）并等待派发器 finalize；取消唤醒启动中的拨号；worker 环境在平台调用未结算时退出：钩子运行并锁定，副本在拨号超时后仍打开，排空不宣称完成；此后新拨号失败，但在 Node 中这由线程安全函数的 finalize 造成，不能单独证明钩子使派发器失效；未启动会话的环境退出也锁定进程。连续 5 次通过 |
| VPN 模块在真实插件上的集成 | `PASS` | 编译后的 ExtensionSession→ResourceSessionDriver→NativeCoreResource 3 个场景：平台收到副本而非拨号 fd、平台拒绝使拨号失败、释放顺序、终态快照后才结束 Extension；不确定内核时 Failed、不销毁平台 VPN 且仍结束 Extension；启动中取消在平台结算前保留副本 |
| TypeScript 单元测试 | `PASS` | [extension.test.cjs](../../tests/session/extension.test.cjs)：操作上限、停止超时期间不结束、失败释放也结束且只请求一次、结束失败可见；NativeCoreResource 回执映射、取消唤醒、等待 Native 启动；被桥接拒绝的启动不取得所有权，其停止、排空与取消不触及进程中正在运行的会话（复核 B1 的回归用例）；结算接口抛错时不产生未处理的拒绝；HarmonyExtensionExit 传入自身 Want |
| 保护队列回归 | `PASS` | 新增 `WaitDrained`/`HeldDuplicates` 断言及工作线程退出唤醒等待者 |
| 失败对照 | `PASS` | 临时副本中 14 个突变均因行为断言被拒绝：放行第二次启动、干净释放清除锁定、钩子释放已交出副本、钩子不锁定、排空不等队列、排空不等 finalize、停止不关闭保护入口、不确定清理报告成功、宿主接受其它操作、宿主不结束 Extension、释放结算前结束、NativeCoreResource 不等待 Native 启动、取消不唤醒、队列工作线程退出不唤醒等待者 |
| 本地 CI | `PASS` | 合并 `origin/main` 后 `scripts/ci.py` 8/8，含新增 Native 会话套件 |
| 正式构建与包检查 | `PASS` | `apps/harmony/build.py --core sing-box`（固定库 `337d9750…`）：单内核包检查与 67 包 SBOM；桥接新增依赖系统库 `libhilog_ndk.z.so`（不入包）。`devecocli build --modules vpn entry` 通过；最终未签名 HAP SHA-256 `19b256105f6e2cb6bf6725954ab077ad82a854bb9820ea0abb7140257e1c2b1d`，未安装 |
| 隔离 ArkTS 消费构建 | `PASS` | `prepare_compile.py --output build/session-native-compile` 后 `devecocli build --modules entry --build-mode debug`：以 `libproxypane.so` 声明实现 `NativeSessionBinding`，并以 API 26 类型编译 `HarmonyExtensionExit`；仅编译 |
| 独立复核 | `PASS`（主机范围） | 首轮复核 `ea8bc78` 发现阻断 B1：被进程锁拒绝的启动仍可停止并释放正在运行的会话。`faab7ce` 改为只有桥接接受启动后才成为所有者，并加入回归用例（旧代码使其失败）；关闭顺序突变由“关闭等待拨号”的假内核捕获；钩子使派发器失效在 Node 中无法单独证明，已改写场景说明；结算抛错不再产生未处理的拒绝。复查结论 `PASS`：复核者在真实插件上重跑第二资源实验，运行中的会话未受影响。ArkTS 运行时与设备仍为 `NOT RUN`；Extension 自行停止后进程是否结束、Worker 环境锁定进程列入限制 |
| 真机 | `NOT RUN` | 尚无 VpnExtensionAbility 接入；不将主机结果当作设备证据 |

### 限制

- Node 不是 ArkTS 运行时：线程安全函数在环境退出时的 finalize、清理钩子与 async work 的调度只在 Node 语义下验证。若 ArkTS 在不调用 finalize 且钩子未运行的情况下释放线程安全函数，派发入口无法得知；当前依据仍是 UI 停止路径以进程终止为边界。
- 假内核只模拟 Go owner 的所有权语义，不证明真实 sing-box 的启动、关闭或 TUN 释放。
- 配置上限 1 MiB、工作目录 1 KiB、排空每步 5 秒为本切片选定值，未经设备数据校准。
- 任何加载 `libproxypane.so` 的 Worker 或 TaskPool 环境退出都会锁定进程；Extension 不得在其它环境中加载桥接。
- Extension 自行调用 `stopVpnExtensionAbility` 后进程约 0.1 s 内结束（[结束途径实验](../evidence/2026-10-12-stop-paths.md)，探针 3/3）；正式 Extension 接入后在设备回归中复验。

## 配置派生与 Extension 组装切片

基线 `origin/m2-003-config-storage`（`b06015b`）。约定只在[架构](../architecture.md#配置派生与-extension-组装)维护，此处只记录实现与验证。

- `modules/contract/TunnelPlan.ts`：中立的隧道计划与 `checkTunnelPlan`（两族默认路由、DNS、MTU、地址格式）；`ControlProtocol.ts`：正式控制协议 v2 的请求/回复与快照（`ServiceSnapshot`：`phase` + 会话快照 + 诊断码）。
- `apps/harmony/vpn/SingBoxProfile.ts`：sing-box JSON → TunnelPlan + 内核配置；`ProfilePreparation.ts`：生产 `SessionPreparation`，经存储只读入口读一个修订、派生、创建内核工作目录，返回未打开的平台与内核所有者，并记录首个失败阶段的诊断码；`ExtensionHost.ts`：控制端点上的协议、空闲自停、每进程一次会话与结束顺序；`HarmonyVpnConfig.ets`、`HarmonyExtensionAssembly.ets`：平台映射与组装；`CoreSelection.ts`：UI 唯一可见的内核相关面（标识与离线校验）。
- entry：`VpnAbility.ets`（HAR 不能声明 Ability，且 entry 拥有 `libproxypane.so`，因此只做注入）、`NativeBindings.ets`、控制客户端与最小页面（文件导入、连接、断开、权威快照、HTTP 探针）。`modules/profile-store` 注册为本地 HAR。
- `SessionCoordinator` 接受存储的引用格式 `<id>:r<rev>`（原正则拒绝 `:`，此前从未与存储连通）。
- 删除模板 `EntryBackupAbility` 与 `allowToBackupRestore: true` 的备份配置（违反 ADR 0009 第 8 项）；`build.py` 检查编译后的 `module.json`：无备份 Extension、恰有一个不导出的 VPN Extension。

```sh
python3 tests/session/run_tests.py --node <Node> --tsc <tsc.js>
python3 tests/session/run_mutations.py --node <Node> --tsc <tsc.js>
python3 apps/harmony/build.py --core sing-box --core-artifacts <固定产物目录> --module-cache <固定模块缓存>
```

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 主机测试 | `PASS` | [派生测试](../../tests/session/derivation.test.cjs)：计划与内核配置、覆盖说明、33 个拒绝用例、路径逃逸、UTF-8 大小、平台映射（`fe80::`、默认路由标记、无应用名单）、准备阶段的诊断码与取消；[宿主测试](../../tests/session/host.test.cjs)：修订号/epoch/非法请求、空闲自停、启动取消空闲、一进程一会话（含干净停止后）、停止回复先于关闭、结束顺序（关闭客户端 → 停止端点 → 平台结束）、关闭事件缺失时的上限、停止超时、端点打开失败，以及真实会话/驱动/准备在假平台与假 Native 上的启动、拒绝配置与内核启动失败 |
| 失败对照 | `PASS` | `run_mutations.py` 在临时副本中逐项去掉守卫，21/21 被拒绝：接受监听入站、静默丢弃 tun 字段、接受系统解析器、接受绑定选项、去掉 DNS 劫持规则、不强制接口控制、接受绝对路径、计划缺 IPv6 默认路由、计划检查不查默认路由、IPv6 网关 `::`、不声明 IPv6、同进程第二会话、不查修订号、不查 epoch、无空闲上限、先结束后关闭、释放后不报告 `ending`、等待中停止不结束、取消记为失败、拒绝 `:` 引用、接受备份 Extension。另有一项与原实现等价、不计入：去掉“结束前等待在途回复”，因为会话从定时器触发结束，停止回复总在其之前发出 |
| 本地 CI | `PASS` | `scripts/ci.py` 9/9（含 `PP_GO`），Native 会话套件经 `tests/session/packages.py` 解析编译后的包名 |
| 正式构建与包检查 | `PASS` | `build.py`：ArkTS 编译、单内核包检查、新增 module.json 检查、67 包 SBOM；最终未签名 HAP SHA-256 `7a489a2876064508b841638c7563ce3974580475e3442fea33470f84ac274e38` |
| 隔离 ArkTS 消费构建 | `PASS` | `prepare_compile.py --output build/assembly-compile` 后 `devecocli build --modules entry --build-mode debug` |
| 真机端到端 | `PASS`（限证据范围） | [首次端到端运行](../evidence/2026-10-12-extension-e2e.md)：导入、授权、启动、代理/直连/域名流量、锁屏 140 秒、停止后进程退出码 0、第二会话新进程；运行 1 暴露停止回复快照阶段缺陷，修正后复验 |
| IPv6 流量、切网、拒绝授权、故障路径、空闲自停（正式 Extension） | `NOT RUN` | 家庭 Wi-Fi 无 IPv6；其余不在本次运行范围 |
| 独立复核 | `PASS`（复查 `e15f780`；首轮 `426ac2d` 为 `FAIL`，阻断 B1 已修正） | 首轮独立技术审查固定于 `426ac2d`（基线 `b06015b`，提交 `e122dce`、`426ac2d`）：公共接口及全部实现/消费者、Extension 生命周期与清理所有者、派生拒绝策略、M2-003 敏感数据边界。复核者独立运行 `run_tests.py`（6 组 `PASS`）、`run_mutations.py`（21/21 `PASS`）、`python3 -m unittest scripts.tests.test_build_app`（21 项 `PASS`），并以自写派生探针对照固定 sing-box 源码；发现见下节。设备 `NOT RUN`（按委托不跑）。复查只覆盖 `b49dc8a..e15f780` 中 B1、N1、N4、N5 的受影响范围：`run_tests.py` 6 组 `PASS`、`run_mutations.py` 27/27 `PASS`；首轮探针重跑于 `e15f780`，`ntp` 的三种绑定字段、`action: "direct"` 规则（含逻辑规则）、TLS 嵌套 `netns`、DNS 规则的 `routing_mark` 均被拒绝，ws/http/DoH 的 `path` 被接受，rule-set 与 hosts 服务器的绝对 `path` 及绝对 `certificate_path` 仍被拒绝；无新阻断项。`routing_mark` 理由更正与源码一致（标记追加在保护之外，不替代保护）。未复查：同提交对 ADR 0005、保护覆盖证据与 `local` DNS 理由的文字修改（拒绝行为未变） |

### 独立复核发现（`426ac2d`）

- **B1 阻断：两条拨号路径绕过逐 socket 保护却被接受。** 依据：固定内核源码 `common/dialer/default.go` 的 `NewDefault` 中，`bind_interface`/`inet4_bind_address`/`inet6_bind_address` 置位时跳过 `AutoDetectInterfaceFunc`（保护入口），`routing_mark` 只打标记；`box.go` 以 `ntp` 的 `DialerOptions` 建拨号器，`route/rule/rule_action.go` 为 `action: "direct"` 的规则以其 `AbstractDialerOptions` 建拨号器。`SingBoxProfile.checkDial` 只检查出站、端点和 DNS 服务器。触发：配置含 `ntp.bind_interface`（或其它绑定字段）、或 `route.rules[]` 中 `action: "direct"` 带绑定字段；复核探针证实四种组合均被接受且原样进入内核配置。受影响验收：本切片“sing-box 配置派生”及[架构](../architecture.md#配置派生与-extension-组装)“绑定选项以诊断码拒绝”的目的（[ADR 0005](../decisions/0005-egress-protection-and-core-toolchain.md) 每个出口 socket 经平台保护）；失败对照未覆盖。修复建议：对整棵配置树（含逻辑规则的嵌套 `rules`）拒绝 `DIAL_REFUSED` 键，并补突变对照；修复后只复核派生与对照。
- N1 非阻断：`checkPaths` 把任何名为 `path` 的键当作文件路径，`/` 开头即拒绝，因此 ws/httpupgrade/http 传输的 `path`、http 出站的 `path`、DoH 服务器的 `path` 都以 `unsupported_path` 拒绝（探针证实前两种）。不静默放行，但常见配置无法导入。建议仅对文件类键（`*_path`、`rule_set[].path`、`hosts` 服务器 `path`）检查；归本切片或 M3-001，负责人：会话与平台集成负责人。
- N2 非阻断：诊断码含配置中的键名（如 `unsupported:inbounds[0].<键>`），UI 原样显示并以 `%{public}` 写入 hilog；快照经 `diagnosticCode` 只放行小写字符。键名不是值，但未知键是用户文本。建议未知键以固定标记代替；归 M3-001。
- N3 非阻断：UI 连接时不看 `hello` 快照，已有会话（如 UI 重启后）时仍发送新 `start`，由 Extension 回复 `busy`。不会重复启动，但未按[架构](../architecture.md#会话与事件)先显示既有会话；归 M3 正式界面。
- N4 非阻断：`MAX_REQUEST_BYTES`/`MAX_RESPONSE_BYTES` 与 UTF-16 长度比较，非 ASCII 时比字节上限宽；Native 引擎按字节强制，无实际越界。
- N5 非阻断（当前不可达）：`ExtensionHost.start` 若 `factory.create` 或首个 `session.start` 抛错，空闲定时器已清、无释放可触发结束，Extension 不会自行结束。现有协议格式是协调器格式的子集、构造器不抛错，故不可达；后续改动输入校验时须保持。
- 已核对无问题：TunnelPlan/控制协议/引用格式的所有实现与消费者（含 `compile-page.ets`）；端点打开失败（Native `Fail` 抛错）、空闲、等待中停止、释放后结束四条路径的顺序（回复 → 关闭客户端 → 停止端点 → `stopVpnExtensionAbility`）；快照与日志不含配置值或内核原始错误；`build.py` 的 module.json 检查与备份 Extension 删除；`coreWorkDirectory` 仅由校验过的 ID 组成路径。

### 复核修正（已复查）

| 发现 | 处理 | 验证 |
| --- | --- | --- |
| B1 | `checkDial` 改为遍历整个配置树：`bind_interface`、`inet4_bind_address`、`inet6_bind_address`、`routing_mark`、`netns`、`protect_path` 出现在任何位置（`ntp`、`action: "direct"` 的路由规则及逻辑规则、嵌套拨号器如 shadowtls 握手与 cloudflared `control_dialer`）都以带路径的诊断码拒绝。依据固定内核 `common/dialer/default.go:86–99`：前三者置位时不加入保护入口；`routing_mark` 不跳过保护，拒绝原因改为需要 `CAP_NET_ADMIN` 且标记由平台拥有，代码注释与[架构](../architecture.md#配置派生与-extension-组装)同步更正 | 6 个新拒绝用例；突变“只查顶层”“完全不查”均被拒绝 |
| N1 | 裸 `path` 只在 rule-set、geoip/geosite 与 `hosts` DNS 服务器处按文件路径检查；`*_path` 与 `output` 仍在任意位置检查。ws 传输、http 出站与 DoH 的 `path` 原样通过 | 接受与拒绝用例；突变“所有 path 视为文件”“不查 rule-set path”被拒绝 |
| N4 | `modules/contract/Text.ts` 的 `utf8Length` 统一计数；`parseRequest`/`parseResponse` 与 UI 分帧按 UTF-8 字节比较；派生改用同一函数 | 字节计数与超限用例；突变“按 UTF-16 计数”被拒绝 |
| N5 | 会话无法创建或首个操作被拒绝时，宿主直接结束 Extension（`start_refused`） | 两个宿主用例；突变“被拒后不结束”被拒绝 |
| N2、N3 | 未改，归 M3-001 与 M3 正式界面（见下方“限制与下一步”） | — |

修正后：`run_tests.py` 6 组 `PASS`；`run_mutations.py` 27/27 `PASS`（原 21 项加上表 6 项）；`scripts/ci.py`、正式构建与隔离 ArkTS 构建结果见提交说明。修正只增加拒绝或放宽 URL 路径，不改变已验证的设备路径，未重跑设备。

### 发现与限制

- 产品负责人的现用 sing-box 配置会被拒绝：`experimental.clash_api`（本机控制监听）、`type: local` 的 DNS 服务器（系统解析器不经逐 socket 保护）、tun 的 `exclude_package`（平台不支持按包排除）。拒绝符合“不静默吞掉”，但导入体验（例如经用户确认后移除）属于 M3-001/M3-003 的决定。
- 派生只做平台约束校验；其它字段由 sing-box 在启动时校验，失败显示为 `core_start_failed`，不回显内核原始错误。启动时才发现的配置错误不阻止导入，M3 需要在导入时调用内核校验（CoreAdapter `validate`）。
- 绑定选项（`bind_interface` 与绑定地址）要在本平台使用，需修补固定 sing-box 使其在绑定时仍加入保护入口（进入 `patchSet`、重新构建与复现），并以设备证明应用可绑定接口；接口名与地址随网络变化，更合适的产品形式是“该节点使用 Wi-Fi/蜂窝”并映射到平台网络选择。暂不实施，见 M3。
- 应用名单见下方切片。当前 `local` DNS 由平台传输接管，见[离线配置派生](../architecture.md#离线配置派生)。
- `protectProcessNet` 不覆盖 Go 内核 socket 的机制见[保护覆盖证据的源码核对](../evidence/2026-10-08-protect-coverage.md#源码核对2026-10-13)。
- 停止回复只表示释放已结算；Extension 随后结束，EOF 后再连接得到“端点不存在”（控制服务端停止时删除端点文件），与 ADR 0007 第 6 项的 `Connection refused` 不同，客户端两者都视为无服务。
- hello 修订号为 `pp-control-2/<versionCode>/<updateTime>`：每次安装都变化，跨应用更新存活的旧 Extension 会被拒绝；同一安装内不同构建无法区分（开发时总伴随重装）。
- 页面中的 HTTP 探针与默认地址仅为 M2 调试入口，M3 正式界面替换。

## 平台应用名单与 local DNS 切片

基线 `c18b45d`（本任务前一切片合并后的 `main`）。约定见[架构](../architecture.md#配置派生与-extension-组装)。

- `TunnelPlan.apps`（契约变更）：`all` / `only` / `except` 与 HarmonyOS 包名（7–128 字符、点分段，最多 256 项，去重）；`checkTunnelPlan` 校验。
- 派生：tun 的 `include_package` → `only`、`exclude_package` → `except`（接受单个字符串或列表，以说明返回），二者同时出现时拒绝；内核配置中不再保留这两项，由平台执行。`local` DNS 首轮被接受，复核发现其本地区域查询不经保护（B1）后恢复拒绝；没有 `type` 或 `type: legacy` 的旧格式服务器在导入时拒绝。
- 平台映射：`only` → `VpnConfig.trustedApplications`，`except` → `blockedApplications`，`all` 两者都不设（官方 `js-apis-net-vpnextension`：二者不能同时配置，API 23 起各最多 256 项）。
- UI 导入提示由“platform overrides”改为“notes”，因为说明不只表示覆盖。

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 主机测试 | `PASS` | 名单映射、单字符串、去重、同时出现、空列表、非法包名、超过 256 项、计划检查拒绝非法应用策略、平台映射到正确名单且不同时设置 |
| 失败对照 | `PASS` | `run_mutations.py` 35/35：新增名单不进计划、接受两份名单、不校验包名、排除名单映射为信任名单、计划检查不查应用策略、接受 local、接受旧格式、包名不判类型 |
| 本地 CI、正式构建、隔离 ArkTS 构建 | `PASS` | `scripts/ci.py` 9/9；`build.py`；`prepare_compile.py` + `devecocli build` |
| 设备 | `PASS`（排除名单）/ `NOT RUN`（`local` 应答方） | [设备检查](../evidence/2026-10-13-app-lists.md)：手机上排除本应用时其流量走家庭出口，排除其它应用时本应用经 VPN；`local` 为唯一 DNS 时域名可解析，但平台 DNS 回退使应答方无法确认 |
| 独立复核 | `PASS`（复查 `99f84fc`；首轮 `ae84186` 为 `FAIL`，阻断 B1 已修正） | 独立技术审查固定于 `ae84186`（基线 `c18b45d`，提交 `35b6594`、`ae84186`）：契约 `TunnelPlan.apps`（`checkTunnelPlan`、`isBundleName`）及全部实现与消费者（`SingBoxProfile.ts`、`HarmonyVpnConfig.ets`、`ProfilePreparation.ts`、`HarmonyExtensionAssembly.ets`、测试与 `compile-page.ets`）、名单派生对照官方 `js-apis-net-vpnextension`（二者不能同时配置，API 23 起各最多 256 项）、`local` DNS 对照固定 sing-box 源码（`c82b9b8`，`build/repro-box-5` 清单）、设备证据的结论。复核者独立运行 `run_tests.py`（6 组 `PASS`）、`run_mutations.py`（33/33 `PASS`）、`scripts/ci.py`（8 组 `PASS`，sing-box 会话所有者 `NOT RUN`：未给 `PP_GO`），并以自写派生与计划检查探针补测 13 种名单/DNS 输入和 5 种非法应用策略；发现见下节。正式构建、隔离 ArkTS 构建与设备 `NOT RUN`（按委托不跑）。复查只覆盖 `335fb53..99f84fc` 中 B1、N1–N3 的受影响范围：`run_tests.py` 6 组 `PASS`、`run_mutations.py` 35/35 `PASS`、`check.py` `PASS`；复查探针确认 `type: local`（含带 `detour`）、旧格式 `address: "local"` 与 `address: "dhcp://auto"`、`type` 为 `null`/数字/空串/`legacy` 均以 `unsupported:dns.servers[i].type` 拒绝，`tls`/`https`/`hosts`/`fakeip` 仍接受；大小写不同的 `type: "LOCAL"` 被派生接受，但固定内核按类型名区分大小写查表（`dns/transport_registry.go` `CreateOptions`），启动时以未知类型失败，不会建立 `local` 传输；`checkTunnelPlan` 对 `bundles`、`routes`、`dnsServers` 中的 `null`、对象、数字及 `ipv4: null`、`bundles: null` 均返回本身错误码，无 `TypeError`；证据更正注明 N3 数值的来源。无新阻断项。遗留非阻断：上方“失败对照”行仍写 33/33 与“`local` 不给说明”，应改为 35/35 与新突变；“复核修正”与“限制”引用的“接口绑定实验”小节尚不存在（设备实验待提交，不属本次复查） |

### 独立复核发现（`ae84186`）

- **B1 阻断：`local` DNS 对本地区域的查询不经受保护拨号器，而是走按接口绑定的 mDNS socket。** 依据：固定内核 `dns/transport/local/local.go` 的 `Start` 在非 Darwin 平台创建 `mdns.NewRawTransport`，`ExchangeAsync` 对 `mdns.IsLocalDomain` 为真的名称（`dns/transport/mdns/mdns.go` 的 `mdnsLocalZones`：`local.`、`254.169.in-addr.arpa.`、`8`–`b.e.f.ip6.arpa.`）转交该传输；其 `listenPacket` 以 `net.ListenConfig` 仅附加 `control.BindToInterface` 打开 UDP socket，对每个启用、支持组播、非回环的接口（`fetchInterfaces`）各发一次，不经 `dns.NewLocalDialer` 的拨号器，因此没有逐 socket 保护入口。这正是本派生拒绝 `type: mdns` 的理由（“经指定接口查询”），只是换成 `local` 后被接受；`local_shared.go` 的受保护路径只覆盖其余名称。触发：配置含 `type: local` 的服务器，且 `.local` 名称或链路本地地址的反向查询被分派到它（例如证据配置 B 中 `local` 是唯一服务器，设备上任何应用查询 `printer.local` 都经 VPN DNS 劫持到达它）。受影响验收：本切片“`local` 被接受，查询经受保护拨号器发出”（代码注释、[架构](../architecture.md#配置派生与-extension-组装)、上方切片说明）与 [ADR 0005](../decisions/0005-egress-protection-and-core-toolchain.md) 每个出口 socket 经平台保护；主机测试与失败对照都未覆盖该分支，设备证据第 5 步为 `NOT RUN`。修复建议（三选一）：恢复拒绝 `local`；或在派生中加入先于配置规则的 DNS 规则，对上述区域以 `action: "predefined"`（固定内核 `constant/rule.go` 有此动作）返回 NXDOMAIN，并更正说明、补拒绝用例与突变对照；或经产品决定接受链路本地 mDNS 不受保护，同时改写 `mdns` 的拒绝理由并以设备证据确认这些 socket 的去向。修复后只复核派生、说明与对照。
- N1 非阻断：旧格式 `address: "local"` 被接受并给说明（主机测试断言接受），但固定内核已移除所有旧格式 DNS 服务器（`option/dns.go`：`type` 为空或 `legacy` 即返回 `legacyDNSServerRemovedMessage`），导入成功而启动显示 `core_start_failed`。失败为关闭方向，但切片说明“及旧格式被接受”不准确。建议派生对没有 `type` 的服务器以 `unsupported:dns.servers[i].type` 拒绝，或删除该分支与说明；归本切片，负责人：会话与平台集成负责人。
- N2 非阻断：`checkTunnelPlan` 遇到 `apps.bundles` 中的 `null` 抛 `TypeError` 而非 `invalid_tunnel_plan:apps`（探针证实；`routes` 含 `null` 时已有同样行为）。派生先经 `appList` 校验，当前不可达，且仍是拒绝。可在契约入口先判字符串类型。
- N3 非阻断：限制中“设备上为 `114.114.114.114`、`8.8.8.8`”在证据中没有来源，证据第 5 步反而写明 Extension 沙箱内的 `/etc/resolv.conf` 无法从 shell 读取。应在证据中补观察方法与原始记录位置，或删去该值。
- 已核对无问题：`TunnelPlan.apps` 的唯一构造者 `singBoxTunnelPlan` 复制名单，`toVpnConfig` 先 `checkTunnelPlan` 再按 `only`/`except` 只设一个列表、`all` 两者都不设，复制数组；`ProfilePreparation` 与 Extension 组装只透传计划，`compile-page.ets` 不构造计划；上限 256 与互斥符合官方文档。派生：两份名单同时出现、空列表、`null`、嵌套列表、非字符串、129 字符、非法包名与超过 256 项（含重复后才超限）均以诊断码拒绝；单字符串与 256 项接受；`include_uid`、`include_android_user` 等仍拒绝；tun 入站由平台值重建，名单不进入内核配置；`local` 服务器上的 `bind_interface` 仍被拒绝。`local` 对其余名称读取 `/etc/resolv.conf`（`systemconfig/source_resolv.go`）并经 `NewLocalDialer`（`DirectResolver` 的默认拨号器，含接口控制）发出；本差异未放行其它 DNS 类型。设备证据的 `PASS`（排除本应用走家庭出口、排除其它应用时本应用经 VPN、停止与崩溃记录）与观察一致，第 5 步 `NOT RUN` 的归因说明成立；设备步骤未重跑。
- 范围外观察（未核对，不计入结论）：路由规则的 `package_name` 原样进入内核配置（探针 P12），其在本平台是否能匹配未核对，可在后续切片确认。

### 复核修正（已复查）

| 发现 | 处理 | 验证 |
| --- | --- | --- |
| B1 | `local` 重新列入拒绝的 DNS 类型；代码注释写明原因（固定内核 `dns/transport/local/local.go` 把本地区域名称交给只按接口绑定、无保护的 mDNS 传输）。架构与切片说明同步更正 | `local` 拒绝用例；突变“接受 local”被拒绝 |
| N1 | 没有 `type`、空 `type` 或 `type: legacy` 的 DNS 服务器以 `unsupported:dns.servers[i].type` 拒绝（含旧格式 `address: "local"`、`address: "dhcp://…"`） | 4 个拒绝用例；突变“接受旧格式”被拒绝 |
| N2 | `checkTunnelPlan` 对 `apps.bundles`、`routes`、`dnsServers` 中的非字符串或 `null` 条目返回本身的错误码 | 3 个用例；突变“包名不判类型”被拒绝 |
| N3 | 删除限制中无证据来源的服务器值；`local` 已不再接受，该限制改为说明拒绝原因 | 文档 |

修正后检查结果见提交说明。另据复核建议，绑定是否能让应用 socket 绕过 VPN 已在设备上实验，见下方“接口绑定实验”。

### 接口绑定实验

复核 B1 之后的问题：sing-box 在设置接口绑定时跳过保护入口，在本平台是否因此回环。[接口绑定证据](../evidence/2026-10-13-bind-escape.md)两轮（平板、Wi-Fi、IPv4）：按接口绑定（名称或索引）的 TCP、UDP 单播与组播都离开 VPN，未绑定的对照被捕获；只绑定源地址的 TCP 与 UDP 仍进入 TUN；绑定不存在的接口返回 `ENODEV`。结论 `PASS`（限所列范围）。

据此：`bind_interface` 与 `local` DNS（mDNS 按接口绑定）在本平台不回环，可以在后续切片接受（是否接受由产品负责人决定，接口名随设备与网络变化）；`inet4_bind_address`/`inet6_bind_address` 会回流，继续拒绝，拒绝理由由“跳过保护入口”补充为“设备实测回流”。IPv6 与蜂窝仍为 `NOT RUN`。

### 限制

- 名单值按 HarmonyOS 包名解释；为 Android 编写的配置中的包名可能与对应 HarmonyOS 应用不同，被错列的应用不会被排除。导入时显示说明，名单内容的界面展示归 M3。
- 本切片拒绝上游 `local` 的未保护 mDNS 路径。上方实验覆盖平板 Wi-Fi 的 IPv4 TCP、UDP 单播与组播，不能推广到其它网络。后续 `pp-box-4` 使用受保护的 [`harmonyLocalTransport`](../architecture.md#离线配置派生)。
- `include_package` 在正式应用中未上设备；探针曾以 `trustedApplications` 限定实验包。

## 控制协议 v2 事件、流量、日志与客户端恢复切片

基线 `62e7860`（`main`）。约定只在[架构](../architecture.md#配置派生与-extension-组装)维护，此处只记录实现与验证。

- Native 脱敏日志环（`native/bridge/session/log_ring.*`）：容量 256 条、单调序号，入口剥离控制字符、脱敏 URL 用户信息/查询串及常见凭据键值对（含 JSON 引号键与 `Authorization: Bearer/Basic/Digest`），按 UTF-8 边界截断至 512 字节；经 `SessionOwner` 与 `sessionLogs(afterSeq, limit)` 暴露给 Extension。
- 契约与客户端（`modules/contract/`）：扩展 `ControlProtocol.ts`（`subscribe`/`unsubscribe`/`logs`、`ControlEvent`、`TrafficSnapshot`、`LogPage`、`parseEvent`、`parseServerMessage`、`parseLogPageJson`）；新增平台无关 `ControlTransport.ts` 与 `ControlSessionClient.ts`（字节级换行分帧、拒绝未请求回复/旧 epoch/乱序事件、超时丢弃旧传输并退避重连与自动重订阅、EOF 进入 `syncing` 仅在端点拒绝/不存在时判定 `service_ended`、`attach` 既有会话与 `stop` 优先）。
- 服务端与 UI（`apps/harmony/vpn/`、`entry/`）：`SessionCoordinator` 与 `ExtensionSession` 增加 `setObserver`；`ExtensionHost` 支持 `subscribe`/`unsubscribe`/`logs`、微任务合并 `state` 事件、链式 1 Hz `traffic` 采样（`BigInt` 差值与速率，离开 `Connected` 或无订阅者立即停止定时器）；`HarmonyExtensionAssembly.ets` 接入 `statistics.getIfaceRxBytes/TxBytes('vpn-tun')` 与 `sessionLogs`；`Index.ets` 与 `LocalSocketTransport.ets` 替代轮询 `ControlClient.ets`，支持启动前 `attach` 既有会话（解决前轮复核 N3）与日志拉取展示。

```sh
python3 native/bridge/tests/run_tests.py
python3 native/bridge/tests/run_session_tests.py --node <Node> --tsc <tsc.js>
python3 tests/session/run_tests.py --node <Node> --tsc <tsc.js>
python3 tests/session/run_mutations.py --node <Node> --tsc <tsc.js>
python3 apps/harmony/build.py --core sing-box --core-artifacts <固定产物目录> --module-cache <固定模块缓存>
```

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| Native 桥接与日志环测试 | `PASS` | `log_ring_test`（回绕丢弃计数、游标、UTF-8 截断、URL/JSON/Bearer 脱敏、并发读写）及控制/保护队列回归 |
| Native 会话主机场景 | `PASS` | 13/13 场景通过；`fake_box.cpp` 注入含凭据日志，`scenarios.cjs` 验证 `sessionLogs` 脱敏与边界校验 |
| 会话协调与客户端主机测试 | `PASS` | `run_tests.py` 7/7 套件，含新增 `client.test.cjs`（分片 UTF-8、乱序/旧 epoch/未请求回复、EOF 与 `ECONNREFUSED` 区分、`hello` 超时清理、未 `attach` 直接 `stop`、终态重连不重订阅）及 `host.test.cjs` 事件/流量/日志/参数校验 |
| 失败对照 | `PASS` | `run_mutations.py` 51/51 拒绝（在原 35 项基础上新增 16 项覆盖客户端与服务端事件/协议/握手/重连守卫） |
| 正式构建与包检查 | `PASS` | `build.py`（固定内核 `337d9750…`）：单内核包检查、module.json 检查与 67 包 SBOM；最终未签名 HAP SHA-256 `bd0c1f103e4732d9a1546309e6ab9ba39b7df990d3617ed15530527025c43ee3` |
| 本地 CI | `PASS` | `PP_CI_STRICT=1` 下 `scripts/ci.py` 9/9 通过（0 `NOT RUN`） |
| 隔离 ArkTS 消费构建 | `PASS` | `prepare_compile.py` + `devecocli build --modules entry --build-mode debug` |
| 独立复核 | `PASS`（终审 `dbe7cda`；首轮 `42f2a88` 为 `FAIL`，`31e0513` 关闭 B1–B3 与 N1–N10 并发现 B4/N11，`dbe7cda` 全部关闭） | 首轮独立技术审查固定于 `42f2a88`；`31e0513` 复查关闭全部 B1–B3 与 N1–N10，另发现 `tryReconnect()` 缺 `opToken` 归属守卫（B4）与测试超时（N11）。B4 与 N11 在 `dbe7cda` 修正后，最终只读复查（核对 `31e0513..dbe7cda` 差异、51 项突变锚点唯一性及 `scripts/check.py`）结论为 `PASS`；主机测试与构建由实现侧在 `dbe7cda` 运行并通过，真机回归仍为 `NOT RUN` |

### 独立复核发现（`42f2a88`）

- **B1 阻断**：`ControlSessionClient.connectOnce()` 在 `hello` 完成前即挂载 `this.transport`，`onClose`/帧错误未区分握手阶段而进入 `handleConnectionLoss()`，泄漏后台重连定时器并与 `connectWithRetry()` 竞态；`service_ended` 未清空 `epoch`/快照归属，第二会话在 `hello` 失败时可能误用上一会话的终态快照。
- **B2 阻断**：`connectWithRetry()` 的休眠定时器不可取消且未检查 `stopIntent`，在 `stop()` 期间醒来会调用 `dropTransport` 中断在途 `stop` 请求或覆盖状态。
- **B3 阻断**：`Index.ets` `connectVpn()` 使用 `.catch(() => undefined)` 吞掉非端点消失类 `attach()` 错误且未拦截 `phase === 'ending'`，可能在旧会话状态未知或仍在结束时直接拉起新 Extension；`attach()` 在 `syncing` 失败时也未恢复 `syncing` 重连。
- **N1–N10 非阻断**：`tryReconnect` 中 `subscribe` 失败未丢弃传输、`stop` 默认 3 s 超时短于服务端 10 s、`attach`/`stop`/选项边界校验、`ExtensionHost` 宏任务退出窗口与在途 `sample()` 重复计数、`LogRing` 多 `@` URL/下划线前缀键/转义引号与截断严格 ≤ 512 字节、`decodeUtf8` 严格校验、`LocalSocket` 订阅 `error` 事件、服务结束后重置日志游标、补充对应测试与文档同步。

### 复核修正（已复查）

- 已全部修正 B1–B3、N1–N10，以及 `31e0513` 复查发现的 B4（`tryReconnect()` 追踪 `opToken` 与 `handshaking` 守卫、`dropTransport` 仅在归属有效时释放、`dropTransport` 复位 `handshaking`）与 N11（`client.test.cjs` #5 显式传入 `stopTimeoutMs: 45` 并补测 `stopTimeoutMs > requestTimeoutMs`）；全部构建、51/51 失败对照与主机检查已重跑通过，最终只读复查（`dbe7cda`）结论为 `PASS`。

### 限制

- 主机测试使用 `FakeTransport` 与 `FakeEndpoint`；ArkTS `LocalSocket` 真实连接/超时/断线行为与 `statistics.getIfaceRxBytes/TxBytes('vpn-tun')` 在设备上的可用性待真机回归验证。
- 日志脱敏基于固定规则与关键词匹配，不能替代不在源头打印敏感字段的约束。

## 真机回归与故障注入切片（2026-11-26）

基线 `6a102f8`（`main`）。在平板 `WEB-W00`（HarmonyOS `7.0.0.111(SP12C00E111R5P4)`、Wi-Fi 仅 IPv4）上执行正式产物回归与隔离故障注入，详见[设备回归证据](../evidence/2026-11-26-m2-device-regression.md)。

- 真机修正 1（`native/bridge/session/log_ring.cpp`）：`SanitizeLogText` 在替换控制字符前剥离 ANSI CSI 转义序列（`\x1b[...m`），消除 sing-box 彩色日志中的 `[36m`/`[0m` 残余，并保留按键名/URL 脱敏；`log_ring_test.cpp` 补充回归用例。
- 真机修正 2（`apps/harmony/entry/src/main/ets/pages/Index.ets`）：`connectVpn()` 在三条启动路径中均先执行 `subscribe` 再发送 `start`，保证快速启动失败（如 `core_start_failed`）时客户端收到权威终态事件而非晚订阅导致的 `server closed`。
- **C2 客户端实现决策**：结合 M1 失效观察与本次真机回归（正常断开、`:vpn` SIGKILL 恢复、20 小时存活），保留 ArkTS `LocalSocket` 配合超时丢弃重连与新实例重建；仅当后续百次长稳压测暴露未解失效时再切换 Native 客户端。

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 本地 CI | `PASS` | `PP_CI_STRICT=1` 下 `scripts/ci.py` 9/9 通过（含 `log_ring_test` ANSI 剥离回归） |
| 失败对照 | `PASS` | `run_mutations.py` 51/51 拒绝 |
| 正式构建与包检查 | `PASS` | `build.py`（固定内核 `337d9750…`）：未签名 HAP SHA-256 `c1507b6326e174d94d47e75dda063e700f495f15279cb68a7bc656a50fc28f84`、67 包 SBOM |
| 平板真机与故障回归 | `PASS`（限证据范围） | [设备回归证据](../evidence/2026-11-26-m2-device-regression.md)：v2 事件/流量/游标、C1 `7.0.0.111` 路由、C2 SIGKILL 恢复、C3 其它应用默认路由与 VPN DNS、C4 UDP/UDP DNS 平台保护失败、C6 35 秒后台与故障构建约 20 小时跨夜存活、10 秒空闲自停、0 崩溃；阻塞保护重叠断开、IPv6 流量与蜂窝/切网为 `NOT RUN` |
| 独立复核 | `PASS` | 独立技术审查固定于 `323099e`（只读静态审查、`scripts/check.py` 与 `git_guard`）：`log_ring.cpp` ANSI CSI 剥离边界安全、`Index.ets` 先订阅后启动在各错误/清理/重连路径正确、证据无敏感信息与越界结论，无阻断项；N1–N5 文档表述已修正，N6/N7（边界补测与 M3 UI 清理，负责人：会话与平台集成负责人）记入后续；未重跑编译与真机 |

## 限制与下一步

- 主机测试不证明真实 fd、线程、回调、VPN 会话或订阅已释放；这些由后续驱动契约与真机证据验证。
- `whenCancelled` 可唤醒合作式等待，但不能中断平台 Native 调用；启动和清理仍须等待实际工作结算。启动超时不代表清理完成，停止等待上限仅结算调用方等待，不中断清理。不得把该切片单独作为生产 VPN 生命周期实现。
- [sing-box 1.14.7 升级](../evidence/2026-12-01-sing-box-1147-pp-box-3.md)和[热切换与网络重置](../evidence/2026-12-01-phone-hot-mode-reset-network.md)是历史对照，当前 ABI 见[内核清单](../../config/cores.json)。
- [手机 IPv6 与切网](../evidence/2026-12-01-phone-ipv6-deep-verify.md)已补测。[平板首次拒权](../evidence/2026-12-20-q1-close.md#平板首次授权)提示与重试入口 PASS，但重新授权后两轮建连均 FAIL，手动再连恢复。修正扩展读取启动参数的路径后，[首次允许、拒权后再次允许和已授权重连](../evidence/2026-12-20-vpn-authorization.md)在平板 PASS。
- 保护阻塞与断开竞态现按两类互补链路分工：
  - 主机确定性回归由两条互补链路分别覆盖（不混为一谈）：① 真实 C++ 桥接与 Node-API 插件配合模拟内核/平台（`native/bridge/tests/run_session_tests.py`）；② 真实 TS `SessionCoordinator` 与 `ResourceSessionDriver` 配合模拟内核/隧道的精确定点挂起重放（`tests/device-fixtures/fault-protect.cjs`）。
  - 真机侧不再常规维护专用定点挂起故障包（降为出现真实停止卡死、资源残留、平台回归或修改保护桥接协议时的条件触发深入调查，见[故障夹具](../../tests/device-fixtures/fault-protect.md)）。下一步在正常签名候选包上制造**持续新建并发 TCP/UDP/DNS 拨号**（单一大文件下载复用 socket 不算数）期间触发正常停止，重复 5–10 轮核对停止终态、Extension 退出、TUN/路由回收及重连正对照，并区分停止中旧会话外发与断开后系统正常直连。**该真机实验即使连续通过 10 轮，也只证明受测负载下的停止与回收行为，不能宣称已命中 OS `protect()` 阻塞竞态**；OS `protect()` 永不结算、撤销回调顺序、商业系统 fd 生命周期、ArkTS/IPC 调度与真实保护失败外发仍属主机无法证明的平台边界。
  - [M1 Go 条件 C4](../reviews/2026-10-11-m1-go-review.md#进入-m2-的条件) 的全部安全边界保持不变：保护失败拒发、停止开始后旧会话不接纳新受保护拨号、迟到成功不恢复已取消拨号、已交出 fd 副本不提前关闭/复用、排空超时不提前宣称释放、真实出口保护失败外部负对照均不放宽。
- 原有未完成事项逐项归属：`cache.db` 沙箱落盘与工作目录清理随本轮真机断开回收一并核查；长期 RSS 观察转归 [M2-001 空闲资源与异常耗电风险基线](M2-001-project-baseline.md#性能预算) 及 [testing.md](../testing.md#公开发布前门禁) 专项压测；飞行模式/无网恢复与 100 次启停归属 [testing.md](../testing.md#真机最低验收矩阵) 的发布分层门禁，不能用[平板快速停启](../evidence/2026-12-20-sing-box-baseline.md)代替。
- 原切片移交的配置导入、兼容性和未知键诊断见 [M3-001](M3-001-profile-subscription.md)。
