# M4-008 · 收敛 UI 会话状态与操作准入

- 状态：in_progress
- 负责人：UI 会话维护者，独立审查者复核接口和生命周期。
- 基线：`0a979a1`，沿用 [M4-005](M4-005-ui-session-ownership.md) 的单一写入者约束。参见[会话与事件](../architecture.md#会话与事件)和[项目章程](../project-charter.md)。

## 目标与范围

让 UiSessionCoordinator 的可见状态、命令准入和异步结果提交条件可单独验证。保持普通连接、重载和受控切换的确认边界。保留 IPC、扩展资源所有权、单内核行为和现有框架。不用文件长度衡量完成度。

## 实施与验收

按阶段复核并分别提交。故障修复与纯重构分开。

- [x] P0 对照实现绘制 UML，核对并发边界，区分注入反例和正式路径。
- [x] P1 沿扩展、客户端和 UI 核对停止结果。覆盖终态、非终态、拒绝、端点消失、清理失败与再次停止。确认哪些结果会保留在线状态，验证未确认时不能自动重启、迟到结果不能提交。仅在正式路径可达时修复，不为假设增加状态。
- [x] P2 先用表驱动测试覆盖真实入口，再集中派生展示、命令权限与抢占规则。热写不改变开关外观，停止仍能打断普通启动和重载，受控重启不被重复发起。
- [x] P3 复用现有策略与生命周期模块收敛重载和重启编排。保留操作身份、目标版本、部分成功和应答乱序检查。仅在消费者需要时细分返回值，核对配置绑定和内核交接。
- [ ] P4 根据 P3 后的重复判断、写入者和独立可测性决定是否继续拆分。没有明确收益时记录依据，直接进入 P5。
- [ ] P5 整体独立复核与回归。主机验证竞态及失败分支，UI 自动化验证操作和闪烁，平板真机核对授权、连接、停止、重连和重载。手机仅在涉及手机特有交互或平台差异时补测。

## 证据

| 范围 | 检查 | 结果 | 记录 |
| --- | --- | --- | --- |
| P0 | 源码自审、六张 Mermaid 图渲染、主机会话套件 | PASS | [审计报告](../reviews/2026-12-20-ui-session-state-audit.md)，注入反例单列于报告第 5 节 |
| P1 | `python3 -B tests/session/run_tests.py --node "$PP_NODE" --tsc "$PP_TSC"`（分编译和运行两步） | PASS | [停止联测](../../tests/session/host.test.cjs)、[客户端](../../tests/session/client.test.cjs)、[策略切换](../../tests/session/ui_contract.test.cjs)及[重连](../../tests/session/ui_session_lifecycle.test.cjs) |
| P2 | 同 P1 主机套件、定向负向对照、`python3 apps/harmony/build.py debug --core sing-box` | PASS | [准入矩阵](../../tests/session/ui_session_lifecycle.test.cjs)、[重连变异](../../tests/session/run_mutations.py)，复用固定内核，未签名 HAP 和 SBOM 检查通过 |
| P3 | 同 P2 主机套件和 debug 构建，五项定向变异及启动确认负向对照 | PASS | [四条重启路径](../../tests/session/ui_session_lifecycle.test.cjs)、[重载与回退](../../tests/session/ui_controllers.test.cjs)，固定内核摘要与 HAP 一致，SBOM 检查通过 |

### P1 自审与边界

[扩展请求分派](../../apps/harmony/vpn/ExtensionHost.ts)的 stop 直接进入停止处理，不经过可能回复 busy 的异步队列。已握手且 epoch 正确时，常规结果是成功或 already_stopping。若请求的 epoch 已过期，扩展回复携带扩展自己的 epoch，[客户端](../../modules/contract/ControlSessionClient.ts)会在匹配请求前检查响应身份。未找到正常配对的客户端和扩展在同一 epoch 下产生 stop_refused 的路径。保留停止意图保护，本阶段不改生产逻辑。

六条主机轨迹使用真实的 UI 协调器、控制客户端、扩展和会话协调器。传输与资源驱动由测试替代，拒绝与过期响应由测试对端注入。每次都先挂起直连策略校验，待停止返回再放行，断言既不写模式也不保存策略。

| 条件 | 观察 |
| --- | --- |
| 正常释放、清理失败 | 均为 service_ended，仅正常释放时 disconnectVpn 返回 true。受控重启在停止返回 false 时不启动，由策略切换测试单独验证 |
| 释放超时 | syncing，再次停止仍未确认。释放完成后模拟端点消失，复核进入 service_ended，全程只释放一次 |
| 发送失败、响应 epoch 不匹配 | syncing，允许重试停止 |
| 注入同 epoch 拒绝 | 通道保持 connected，重载被拒绝，首页启动条件为 false，重试停止成功。未直接调用 runConnect 或渲染页面，P0 的提示问题仍限于注入条件 |

负向对照 PASS。只在主机测试进程中去掉 sameConnection 的 stopRequested 检查，拒绝轨迹在禁止迟到 setMode 的断言处按预期失败。可选 sing-box CLI、HAP 和真机 NOT RUN。此轮仅变更主机测试，未对平台行为作推断。

### P2 自审与边界

[操作权限](../../modules/contract/SessionOperations.ts)统一执行器与页面使用的四个忙碌标志。核对了合约导出、协调器、页面展示及执行器测试。普通重连沿用同一把启动锁，内部启动不再次申请。入口附着和配置重载保留各自的准入边界。

主机测试加载实际 SessionPresentation，替代 ArkUI 的 Observed 装饰器。七组轨迹覆盖空闲、离线编辑、在线热切、受控重启、配置重载、启动中和停止中。分别断言展示、操作许可、电源键动作和调用次数。已连接时再次调用 runConnect，修改前记录两次 requested，修改后仅一次。此观察限于命令入口，未观察到第二条隧道。

负向对照 PASS。分别让策略写入触发展示忙碌、禁止热切时停止、允许抢占受控重启、误放行在线电源键，测试均捕获错误。重连自锁变异更新到执行器的新位置并定向运行。完整变异集、可选 sing-box CLI、UI 渲染与真机 NOT RUN。实际闪烁、页面点击和平台行为留到 P5 独立复核与设备验收。

### P3 自审与边界

[协调器](../../modules/contract/UiSessionController.ts)共用停止后捕获代次、等待和重启前复核的步骤。手动重连在等待结束后读取当前策略，配置回退和受控切换保留已准备的目标。只有受控切换额外检查是否仍有会话，普通重连自己持有连接忙碌位。启动和重载确认后共用运行配置写入，现有热切部分成功处理与重载应答乱序检查不变。

[普通重连](../../modules/contract/SessionOperations.ts)和配置回退收到匹配的 Starting 即可结束操作等待。[策略切换](../../modules/contract/PolicySwitch.ts)仍单独区分停止未确认和启动未确认，收到有效应答和同操作 Connected 后才保存。配置删除与内核交接只需要判断能否继续，保留 disconnectVpn 的布尔契约。未增加公共结果类型。

对照手动重连、配置重载回退、DNS 策略重载回退、应用范围变更四条路径的调用顺序、取消权限和保存时机。五项定向变异覆盖取消后发布启动结果、忽略第二次停止、重连自锁、接受被替代会话的重载和迟到拒绝触发重启。另在临时测试进程中绕过受控启动确认，策略轨迹如期失败。可选 sing-box CLI、完整变异集、UI 自动化和真机 NOT RUN。

## 下一步

P4 复核剩余状态写入者和重复分支，评估是否值得继续拆分。
