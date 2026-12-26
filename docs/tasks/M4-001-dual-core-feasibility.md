# M4-001 双内核可行性与解耦顺序

- 状态：blocked（[PR #123](https://github.com/shpirt/proxypane/pull/123) 已合并 A–F 实验记录，第二实现的完整离线校验仍受阻）
- 负责人：平台与 Native 负责隔离试验，应用与配置负责单核回归，集成负责人核对跨层结论。
- 依赖：现有 M2 会话和 M3 sing-box 基线。设计依据见 [ADR 0015](../decisions/0015-dual-core-process-isolation.md)、[配置兼容](../decisions/0003-clash-family-compatibility.md)。
- 审计基线：`6570d15`。文件定位以此版本为准。以下是实验设计，不代表双核已可用。

## 恢复条件

本轮实验已收口，失败对照保留在[验收表](#验收与证据)。[单核重启交接](M4-007-core-runtime.md)已独立验证。观察期不再重复标准子进程和双扩展探针。若平台能力变化，再由平台维护者复核 C 的限制。

恢复第二实现评估时，由配置与内核维护者先复验 [E 的资源与状态副作用](../evidence/2026-12-18-mihomo-offline.md#阶段结论)。确认异常资源不会破坏有效副本、触发意外联网或污染运行状态后，再评审正式接入。F 的内存控制结果不代表转发或出口保护通过。

## 实验顺序

先在隔离工程尝试把固定版本的 mihomo 与已固定的 sing-box 放入同一签名 HAP。验证识别、加载、退出、离线校验与最小控制能力，不接入正式首页或修改日常包。同步在现有单核应用补齐行为回归。用实验结果决定接口，正式应用按[路线图](../roadmap.md#双内核交付顺序)先解耦再接入。

复现 A 时先记录候选版本、上游提交、工具链、许可和可复现构建输入，在 API 26 arm64 上尝试最小入口。若候选无法构建，保留第一个阻塞及最小复现。可以用不同 SONAME 的小型测试库单独验证装载机制，但第二内核可行性仍为 NOT RUN。

## 已核实的依赖与风险

| 路径 | 现状 | 影响 |
| --- | --- | --- |
| [CMake](../../apps/harmony/entry/src/main/cpp/CMakeLists.txt)、[控制适配](../../apps/harmony/entry/src/main/ets/control/HarmonyControlAdapters.ets)、[配置访问](../../apps/harmony/entry/src/main/ets/control/HarmonyProfileAccess.ets) | 公共桥直接链接 ppcore。UI 既调 coreInfo 又调 checkConfig | 两个入口都必须处理。仅移走配置校验仍有加载依赖 |
| [Native 会话所有者](../../native/bridge/session/session_owner.cpp)、[配置准备](../../apps/harmony/vpn/ProfilePreparation.ts) | Claim 保护启动，校验可先发生。Reload 在当前进程重建会话，准备逻辑直接调用 deriveSingBox | 在首次装载之前绑定进程，异核重载在释放旧资源前拒绝 |
| [控制客户端](../../modules/contract/ControlSessionClient.ts)、[自停](../../apps/harmony/vpn/ExtensionSession.ts)、[服务组装](../../apps/harmony/vpn/HarmonyExtensionAssembly.ets) | ended 可先于自停完成，host 重建会生成新 epoch | 进程身份、控制通道代次和会话操作号分别校验。不能将任一项当作旧进程退出证明 |
| [配置校验实现](https://github.com/shpirt/proxypane/blob/6570d15ef7706bb42ae521a8648ddbe8ff859531/spikes/sing-box/box_session.go.fixture)、[配置管理](../../modules/profile-store/ProfileManager.ts)、[存储](../../modules/profile-store/ProfileStore.ts) | 原生检查包含构造与关闭。存储已有 family/dialect 和内核目录，读取修订不能单独证明当前选中版本 | 保留真实校验强度。运行目标绑定不可变内容，处理失败后修订号复用及延迟响应 |
| [会话控制器](../../modules/contract/UiSessionController.ts)、[节点控制器](../../modules/contract/UiNodesController.ts) | 默认出口、内核缓存、内部 selector、节点重放与停止重连交织 | 先用真实样例固定语义，提取纯决策，保留原执行路径与单一取消责任方 |

## 隔离实验

### A · 包内加载与隔离

1. 编译两个实现，复用已校验的固定内核输入。检查签名 HAP 的库清单、SONAME、摘要、导出和传递依赖。公共桥与 UI 不链接任一内核，两库互不依赖。先试按包内白名单延迟装载与 C ABI 绑定，验证 SDK 打包及签名后可用性。
2. 用无敏感数据的配置记录 UI 冷启动、查询能力、导入、空闲 Extension、首次加载及重复请求的进程实例与库映射。对照实际调用到的版本，防止只检查文件名。
3. 并发请求不同实现、缺符号、错误 ABI、校验先于启动、同进程环境重建。首次尝试后不得换库或卸载重试。失败需退出且不建立隧道。

### B · 旧进程退出与新会话

1. 先用当前单核测试快速停启。分开记录 stop 回复、资源结算、自停请求、平台观察到旧进程结束、新进程首次加载。核验普通应用能使用的退出判据。HDC 只作外部观察。
2. 可试进程持有至退出的独占锁。验证进程未退但 host 已销毁、旧进程延迟退出、崩溃、锁提前释放和超时。锁可用或新实例出现，单独都不足以证明旧进程已退。若无法可靠判定，暂停自动跨核切换并回到决策评审。
3. A 成立后双向往返，覆盖取消、重复点击、旧 stop 重试、UI 重新附着及第二核启动失败。确认先退后载，旧请求不能误停新实例，TUN、fd、回调、订阅与出口保护副本按原所有权释放。超时不强启、不假报连接。

### C · 离线完整校验

1. 先以当前 sing-box 真实校验为对照，验证普通应用能否启动独立、可回收且只加载目标内核的校验进程。核对权限、签名、并发配额和进程复用。覆盖从未授权 VPN 时导入、A 在线时导入 B、反向导入。
2. 用语法有效但内核拒绝的配置作负对照。不得出现 VPN 授权弹窗、联网、监听、占用运行目录或中断现有连接。校验候选通过私有引用读取，拒绝越界路径。仅回传脱敏结果，超时与死亡后回收临时数据。
3. 校验结果绑定请求、内容摘要、目标实现与版本、派生策略。模拟候选替换、迟到响应及订阅刷新失败，原有效修订保持可用。若不可行，停止迁移；将校验延迟至首次启动需另行确认产品语义和回滚方案。

## D · 应用级选择与进程重启

[双端实验记录](../evidence/2026-12-18-dual-core-restart.md)验证 UI 与 Extension 固定同一实现，换核先退出 Extension 再重启应用。应用级选择见 [ADR 0015](../decisions/0015-dual-core-process-isolation.md)。

## E · mihomo 离线校验

在隔离环境运行固定版本解析入口，比较有效配置、无效引用、外部资源缺失和重复解析。区分解析成功、资源实际可用和会话可启动。观察文件、网络、监听与全局状态变化。见[方案评审](../research/dual-core-validation.md)。

[E 阶段结论](../evidence/2026-12-18-mihomo-offline.md#阶段结论)保留资源限制，后续独立控制实验无需先改造解析器。

## F · mihomo 最小控制能力

用固定配置在独立进程内读取分组、切换并回读嵌套选择，检查无效选择、重复解析、模式变化与新配置替换。只观察内核对象，不启动 VPN 或控制服务。实际流量、并发控制和跨进程同步另行验收。

## 验收与证据

| 验收项 | 当前结果 | 后续证据 |
| --- | --- | --- |
| 基线代码调用链与历史进程观察核对 | PASS | 上表及 [进程边界](../evidence/2026-10-11-process-boundary.md)、[自停](../evidence/2026-10-12-stop-paths.md)，仅限原观察范围 |
| A 双库签名包与进程映射 | PASS | [签名包、负对照与双端观察](../evidence/2026-12-17-dual-core-load.md) |
| B 隔离探针新旧进程无重叠加载 | PASS | [双端时序和故障注入](../evidence/2026-12-17-dual-core-exit.md) |
| B 结束 UIAbility 后附着原探针实例 | FAIL | 未建隧道的实例已销毁，见同一记录 |
| B 真实单核会话退后台与移除任务 | PASS | [双端生命周期对照](../evidence/2026-12-17-dual-core-exit.md#补测--正式单核会话的任务移除) |
| B 正式单核会话快速停启与资源释放 | PASS | [平板三轮停启、通道恢复及资源计数](../evidence/2026-12-20-sing-box-baseline.md)，不含 UI 死亡后重新接管 |
| C 双端标准子进程校验 | FAIL | [手机 801、平板 sing-box 正反例](../evidence/2026-12-17-dual-core-offline.md) |
| C 同包两个 VPN Extension 进程隔离 | FAIL | [其他 Extension 的限制与手机双组件实测](../evidence/2026-12-17-dual-core-offline.md#补测一--无需-vpn-授权的-extension) |
| D 应用重启双向换核与限频回退 | PASS | 仅限独立探针，正式会话与完整校验 NOT RUN |
| E 基础配置与错误引用辨别 | PASS | [主机和双端对照](../evidence/2026-12-18-mihomo-offline.md) |
| E 原版完整解析保持离线且不修改状态 | FAIL | [资源齐备与损坏对照](../evidence/2026-12-18-mihomo-offline.md#补测固定地理数据库)，正式接入前复核 |
| F 分组选择与配置替换 | PASS | [主机和平板两次启动](../evidence/2026-12-20-mihomo-control.md)，仅限内存控制 |
| C 完整校验不干扰运行会话 | NOT RUN | 权限、资源、校验结果与故障对照 |

各实验按[模板](../templates/experiment.md)记录版本、最小复现、可观察结果和限制。首次可复现阻断即可结束该轮；保留原 sing-box 路径。真机转发与出口保护留给正式适配验收。变更生命周期、公共接口或保护路径后须独立复核。

## 2026-12-18 · 0.1.5 合并后的单核回归

基线为 `35f7f2c`。0.1.5 更新了会话与节点控制器，后续拆分以合并后的实现为准。A、B、C 的观察仍对应原实验提交。

- [会话与节点](../../tests/session/ui_controllers.test.cjs)覆盖首页和节点页双向重试。选择失败后保留原出口、释放操作锁，另一页重试同一节点成功后两页一致，只保存一次。
- [配置刷新](../../tests/profile/ui_profile_controller.test.cjs)模拟运行中订阅刷新。校验器拒绝语法有效的候选后保留原修订，不断开、不触发应用。下次有效更新清除错误，仅通知一次。
- 主机测试 `tests/session/run_tests.py`、`tests/profile/run_tests.py` 均为 PASS。反例检查 PASS。在临时编译副本中分别提前写入出口、忽略 `invalid_config`，两项变更均触发对应新增断言。
- 本轮使用模拟控制客户端和校验器。可选 sing-box CLI、设备 UI 和真实 TUN 快速停启均为 NOT RUN。C 的阻塞仍在，继续保留当前完整校验路径。

## 2026-12-20 · 解耦前的单核回归补充

基线 `0fe53cc` 已包含 main 的隧道异常处理。新增[控制器回归](../../tests/session/ui_controllers.test.cjs)与下列反例。反例仅修改临时编译副本，每次从原始编译结果开始。

| 场景 | 应保持的行为 | 能触发新增断言的反例 |
| --- | --- | --- |
| 默认出口与运行时选择不同 | 使用 sing-box 配置解析得到默认成员，启动时不下发预览值。读取运行时成员后两页同步，用户主动选回默认值时只切换和保存一次 | 将空的全局出口替换为配置默认值后发给启动请求 |
| 首页选择请求返回前身份变化 | 分组名、节点名和操作号相同也不能将旧结果写入新会话或新修订，操作锁应释放 | 分别移除服务 epoch 和运行修订检查 |
| 主动停止后重载返回错误 | 配置和策略重载均不得因迟到的错误发起重连或追加失败事件 | 分别移除两条重载异常路径上的有效性检查 |

主机会话与配置测试 PASS，五项反例检查 PASS。运行时分组和 RPC 使用模拟客户端，未验证真实内核缓存文件。[CLI、平板模拟器及真实 TUN 快速停启验收](../evidence/2026-12-20-sing-box-baseline.md)另行记录。
