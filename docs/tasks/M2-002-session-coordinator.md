# M2-002：会话协调器与平台契约

- 状态：in_progress（会话协调、资源驱动与 HarmonyOS 平台封装；Native 适配待接入）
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
- [ ] sing-box Native 启停适配、配置派生和真实资源释放验证。
- [ ] 控制协议 v2、快照/事件、客户端复用与恢复，含服务 epoch 门禁。
- [ ] C1–C4、C10 的设备与故障回归，逐项记录实际范围。

## 证据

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

## 限制与下一步

- 主机测试不证明真实 fd、线程、回调、VPN 会话或订阅已释放；这些由后续驱动契约与真机证据验证。
- `whenCancelled` 可唤醒合作式等待，但不能中断平台 Native 调用；启动和清理仍须等待实际工作结算。启动超时不代表清理完成，停止等待上限仅结算调用方等待，不中断清理。不得把该切片单独作为生产 VPN 生命周期实现。
- 下一步：[进程边界实验](../evidence/2026-10-11-process-boundary.md)表明 UI 停止路径以进程终止为边界。据此接入 Native 启停与回调排空：每个 Extension 进程最多承载一次会话；环境退出路径不关闭已交出的副本，并阻止进程内再启动。其余结束途径的进程边界列入设备回归。配置到 TunnelPlan 的校验/派生、控制协议接入和真实 VPN 回归仍未完成。
