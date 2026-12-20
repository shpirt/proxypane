# UI 会话状态机设计审计

基线为 `main` 合并 #129 后的 `0a979a1`。审计对象是 [UiSessionController.ts](../../modules/contract/UiSessionController.ts) 中的 `UiSessionCoordinator` 及其协作对象。下图记录该提交的行为，省略日志和重复渲染。实施范围和验收见 [M4-008](../tasks/M4-008-ui-session-state.md)。

**建议保留分层状态机，局部收紧操作准入和完成语义。** 扩展独占资源，客户端独占传输，UI 用快照和操作身份判断能否提交结果，方向合理。主要维护风险是同一个动作能从多个入口发起，按钮、执行器和异步回调分别判断许可。发现一个停止未确认的条件反例，尚无正常扩展可触发该错误的证据。没有足够收益支持整体重写或引入 XState。

## 1　对象和所有权

```mermaid
classDiagram
  direction TB
  EntryRuntime *-- UiSessionCoordinator
  EntryRuntime *-- ControlSessionClient
  EntryRuntime *-- UiNodesController
  UiSessionCoordinator *-- SessionOperationExecutor : 命令互斥
  UiSessionCoordinator *-- SessionLifecycle : 授权与取消
  UiSessionCoordinator *-- PolicySwitch : 受控切换
  UiSessionCoordinator *-- ForegroundProbe : 静默探测
  UiSessionCoordinator ..> UiNodesController : 经端口同步选择
  UiSessionCoordinator ..> ControlSessionClient : 命令与观察
  SessionLifecycle ..> ControlSessionClient : 附着与停止
  ControlSessionClient ..> ExtensionHost : 本地套接字
  ExtensionHost *-- SessionCoordinator : 扩展进程
  SessionCoordinator --> SessionDriver : 启动与释放
```

- [EntryRuntime](../../apps/harmony/entry/src/main/ets/control/EntryRuntime.ets) 装配端口并关闭客户端。页面销毁时协调器标记 disposed、停探测、打断切换等待。这里不主动 stop，也不能据此推断系统是否保留扩展进程。
- [SessionLifecycle](../../modules/contract/SessionLifecycle.ts) 持有尝试代次、拒绝记录、共享停止 Promise 和迟到清理。[ControlSessionClient](../../modules/contract/ControlSessionClient.ts) 持有传输、未决请求、订阅意图和重试计时器。UI 不持有 TUN、保护副本、内核线程或 native 回调。
- [ExtensionHost](../../apps/harmony/vpn/ExtensionHost.ts) 管理协议阶段和扩展退出。[SessionCoordinator](../../apps/harmony/vpn/SessionCoordinator.ts) 管理操作对象，驱动负责实际获取和清理资源。此次审计止于驱动契约，未重审 native 资源实现。

## 2　三组可以同时变化的状态

### 扩展会话

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Starting : start 受理
  Starting --> Connected : 驱动完成且未取消
  Starting --> Stopping : 取消、失败或超时
  Connected --> Connected : 重载成功换操作号，非致命拒绝保留旧操作
  Connected --> Stopping : 停止或致命故障
  Stopping --> Stopping : 等待超时，清理继续
  Stopping --> Idle : 释放完成
  Stopping --> Failed : 清理失败
  Failed --> Stopping : 协调器再次收到 stop
```

协议另有 `waiting / session / ending`。等待启动的扩展可直接停止进入 ending。图中 Failed 的重试能力限于会话协调器，扩展可能已结束。启动超时走停止路径，清理完成后的 Idle 仍可能携带错误。操作 ID 相同也要看阶段和错误。

### 控制通道

```mermaid
stateDiagram-v2
  [*] --> disconnected
  disconnected --> connecting : 附着或启动重试
  connecting --> connected : hello 成功
  connecting --> disconnected : 取消重试或到期
  connecting --> syncing : 附着失败且结局未知
  connecting --> service_ended : 附着确认端点不存在
  connected --> syncing : 失联或停止待核实
  syncing --> connected : 恢复或为停止重新接通
  syncing --> syncing : 有界复核仍未确认
  syncing --> service_ended : 终态或端点消失
  connected --> service_ended : 确认结束
  service_ended --> connecting : 新一轮附着
  disconnected --> syncing : 为停止查找端点
```

图示常用路径。close 可从任意状态回到 disconnected 并终止客户端。syncing 中普通恢复会重建订阅，停止复核只查状态，探测结束即释放该传输。预算耗尽仍可能停在 syncing。前台恢复会主动核实，静默期限默认 4 秒，仅在前台、已连接且无冲突操作时安排。[ForegroundProbe](../../modules/contract/ForegroundProbe.ts) 每次安排一个定时器，后台取消。该探测不能单独证明数据面可用。

### UI 操作与观察

UI 没有单一的 Idle → Connecting → Connected 枚举。应同时读通道、快照和以下操作。名称取自源码，表中忙碌位指协调器内部字段。

|动作|准入与占用|退出或并发|
|---|---|---|
|启动附着 runAttach|检查 disposed、connectBusy、stopBusy，自行占 connectBusy|已有且未结束则订阅，结束时核对通知。绕开执行器，依赖入口安排|
|连接、普通重连、显式重载|执行器排除连接、停止、策略操作及重载，占 connectBusy|允许停止抢占。重载另占 profileReloadInFlight|
|断开或取消 runDisconnect|排除 stopBusy、switchingPolicy，占 stopBusy|可抢占启动、热写和普通重载。内部 disconnectVpn 直接走生命周期，调用者另管互斥|
|策略变更|占 policyOpInFlight，共享选择器可另有 reservedSelector|热写或重载期间允许停止。受控重启从校验起占 switchingPolicy，屏蔽普通断开|
|销毁|disposed 后关闭观察入口|停止前台探测和确认等待，已发出的远端请求可能已生效|

下图按主操作与用户停止两个并发区域表示执行器的许可。空闲仅指没有该类命令在执行。收到 Starting 应答后，主操作可以先回到空闲，此时仍能取消。受控重启内部直接请求停止，不占用用户停止区域。

```mermaid
stateDiagram-v2
  state "操作协调" as UI {
    [*] --> Free
    state "主操作空闲" as Free
    state "附着或连接" as Launch
    state "重连或配置重载" as Reload
    state "策略写入" as Edit
    state "受控重启" as Restart
    Free --> Launch : 入口附着或启动
    Free --> Reload : 用户重连
    Free --> Edit : 修改策略
    Launch --> Free : 请求结束
    Reload --> Free : 请求结束
    Edit --> Free : 提交、拒绝或失效
    Edit --> Restart : 需要重建隧道
    Restart --> Free : 完成或未确认
    --
    [*] --> Ready
    state "无用户停止请求" as Ready
    state "用户停止中" as Stop
    Ready --> Stop : 允许断开且未受控重启
    Stop --> Ready : 请求结束
  }
  UI --> Disposed : 页面销毁
  Disposed --> [*]
```

同一个字段名在三处表示不同集合。这是保留按钮视觉稳定、允许抢占的关键，也是最容易在新增入口时写错的地方。

|消费者|connectBusy|switchingPolicy|
|---|---|---|
|内部|附着或执行器占用|受控重启|
|执行器读取|内部值或配置重载或策略操作|受控重启|
|snapshot 对外|内部值或配置重载|受控重启或策略操作，另有 policyRestarting 仅表示前者|

[UiFormat](../../modules/contract/UiFormat.ts) 与 [SessionPresentation](../../apps/harmony/entry/src/main/ets/control/SessionPresentation.ets) 共同决定可见状态。关键不变量如下。

1. `isSessionConnected` 要求通道 connected、阶段 session、会话 Connected。正在启动时 effectiveStatus 可把断开、已结束、已接通但仍待命映为 connecting，避免提前显示可再启动。
2. `hasExistingVpnSession` 保守阻止重复启动。忙碌、启动中、通道同步或未结束的非 Idle 历史快照都可能算已有会话。排除忙碌后 service_ended 优先于旧快照。切换期间 isVpnSessionActive 还覆盖停启间隙。
3. 启动要求已选配置、内核可用、通道允许且无冲突。短策略写入期间 showStartEnabled 保持外观，canStartUi 返回 false。生产页面 Index 读取 showStartEnabled，实际启动由执行器拦截。当前仅测试调用 canStartUi，不能单凭它证明页面准入正确。取消适用于 connecting 或已接通的 Starting。停止还覆盖 syncing 和残留会话。两者可同时成立，电源键都走 runDisconnect。
4. 运行配置与选中配置可不同。在线能力跟随运行版本，重载目标取选中版本。快照、运行策略和已保存偏好各有时序，内核确认不保证偏好写入成功。

## 3　连接、授权和取消

```mermaid
sequenceDiagram
  participant U as UI 协调器
  participant L as SessionLifecycle
  participant V as 系统与扩展
  participant C as 控制客户端
  U->>L: beginConnect 获取代次
  L->>C: 等清理后复用通道或 attach
  alt 已有 session 或 ending 或状态未知
    L-->>U: 附着或提示，结束本次启动
  else 没有端点
    L->>V: 请求启动扩展
    alt 本次拒绝
      V-->>U: 授权回调
      U->>L: 使代次失效并取消连接重试
    else 用户取消后允许
      U->>L: requestStop 立即使旧启动失效
      L->>C: stop
      V-->>U: 迟到的允许
      U->>L: 检查尝试身份
      L->>C: 等当前停止完成，仍需清理才补停
    else 正常启动
      L->>C: connectWithRetry
    end
  end
  opt 通道就绪且代次有效，包括已有 waiting
    L->>C: subscribe 状态与流量
    U->>C: start 携带操作号、配置版本和策略
    C-->>U: 应答与状态事件可先后到达
  end
```

- 授权回调只处理当前非零 historyAttempt 且尚未连接的尝试。拒绝使旧等待失效，允许不额外发第二次启动。扩展启动参数兼容路径见[首次授权记录](../evidence/2026-12-20-vpn-authorization.md)。授权、通道握手、启动受理、建立连接是四个检查点。
- 同一次停止的多个请求共享执行，但每个请求都递增代次，第二次停止可以否决先前安排的重连。迟到启动只在仍需停止时串行清理。新启动等待已在执行的清理，随后重新查端点。
- 普通 start 应答匹配 phase、操作号且为 Starting 或 Connected 就返回 true。已有会话被附着时 connectVpn 也可能返回 false。调用者需要区分命令返回和界面观察。
- stop 返回 ended 且无 cleanup_failed 才能继续自动重启。已结束但清理失败保留诊断并返回 false。未确认则记录 unconfirmed，禁止沿本次操作自动再启。server closed 只重试一次。

## 4　策略与配置的提交边界

```mermaid
sequenceDiagram
  participant U as 协调器
  participant P as 策略决策与校验
  participant C as 控制客户端
  participant W as PolicySwitch
  U->>P: 捕获运行身份和目标配置，决定路径
  alt 离线
    U->>P: 校验所选版本，复查仍离线
    U->>W: 更新选择
  else 热切
    U->>P: 校验运行版本
    opt 更换成员
      U->>C: selectNode
    end
    opt 模式变化且仍属原会话
      U->>C: setMode
    end
    U->>U: 再核对身份，提交或刷新部分结果
  else 重载
    U->>C: reload 新操作号和目标版本
    C-->>U: 状态事件与应答顺序不定
    U->>U: confirmReload 核对新旧身份
  end
  opt 策略要求重启或允许回退至重启
    U->>W: apply，校验并复查目标
    W->>U: 停止，确认后等待稳定
    U->>U: 复查代次、目标及已有会话
    U->>W: confirmStart 先注册观察
    W->>C: 通过回调发送 start
    C-->>W: 同操作有效应答和 Connected 证据
    W-->>U: 确认后提交，未确认不重复启动
  end
```

[策略决策](../../modules/contract/PolicyDecision.ts) 区分能力拒绝、需选出口、离线、热切、重载与重启。[策略执行](../../modules/contract/PolicyExecution.ts) 核对所有权。[PolicySwitch](../../modules/contract/PolicySwitch.ts) 只负责离线选择与受控切换。图中校验和 RPC 经协调器端口调用。

|竞态|提交条件与失败处理|
|---|---|
|异步校验期间停止、换会话|sameConnection 要求未销毁、无停止意图、历史尝试和 epoch 不变、通道及会话在线。sameSession 还比对运行配置 ID、版本和操作号。仅凭同一配置不足以证明所有权|
|显式选择全局出口与节点页同时写|预留共享选择器并等待被接管的写入，重新核对能力及已提交成员。热切针对运行版本，单独改变所选配置不撤销已成功的远端操作|
|成员已改，模式写失败|成员与模式分两次写，共享组刷新实际选择。仅 mode_unavailable、mode_not_found、group_not_found 可重新决策，不能承诺回滚|
|重载事件先于应答|成功时允许原会话仍在或目标操作已被观察，核对回复中的操作号、状态、错误和可用的版本。拒绝时要求原会话及所选目标仍匹配，只有 tunnel_plan_changed、reload_unsupported 可回退|
|普通重连与再次停止|在线且支持 reload 时优先重载。其余路径和配置重载回退走停止、默认 400 ms 等待、再核对代次和所选版本。扩展释放前等待进行中的重载结束|
|应用范围改变、受控重启|不能热改或原位重载。在线重启先校验，停后再次确认没有既有会话。有效 Connected 应答本身可同时满足受理与连接。Starting 应答仍需事件，失联、中止、超时均不能据此保存新选择|
|旧异步读返回|运行路由读取核对请求对象、版本及在线状态。新操作切断旧请求。节点回放等权威版本，每操作一次，附着时保护共享选择器的现有成员|

## 5　验证与反例

主机使用项目 TypeScript 工具链编译测试输入，再运行 [session 测试入口](../../tests/session/run_tests.py)。会话套件 PASS，含[控制器联动](../../tests/session/ui_controllers.test.cjs)、[生命周期](../../tests/session/ui_session_lifecycle.test.cjs)和[节点选择模型](../../tests/session/selection_model.test.cjs)。模型的 29 条轨迹、102 步只覆盖选择场景，未穷举以上状态组合。可选 sing-box CLI 检查、HAP 构建和真机复现均为 NOT RUN。

另用 [ui_harness](../../tests/session/ui_harness.cjs) 注入客户端结果，使用真实协调器，每条轨迹从新实例开始。

|轨迹|预期与实测|结果|
|---|---|---|
|启动应答和观察均为同操作 Starting|connectVpn 返回 true，isSessionConnected 为 false，允许取消|PASS|
|热切校验挂起，停止完成后校验成功|未调用 setMode，策略保存次数为零|PASS|
|正常连接后改直连，再重载|发送 setMode，模式变 direct，重载返回 true|PASS|
|停止抛错且通道仍在线，然后执行同样操作|期望拒绝原因可见或命令执行。实际三个忙碌位都为 false，仍显示已连接，模式停在 rule，仅执行校验，重载返回 false|FAIL|
|上条轨迹再次停止成功，重新连接后改直连|模式变 direct|PASS|

### 停止未确认时的条件反例

复现片段放在仓库根目录运行的异步 CommonJS 测试内，沿用上述入口编译输出和 harness 的 argv[2] 约定。删去注入与停止两行即可得到正常对照。

```js
const { setupHarness, makeRouting } = require('./tests/session/ui_harness.cjs')
const h = setupHarness({ authoritativeStart: true })
const s = h.session
s.setSelectedProfile('prof-a', makeRouting())
await s.connectVpn()
h.client.stopErrors.push(Error('stop_refused'))
s.runDisconnect()
await new Promise(setImmediate)
await s.changeRoutingMode('direct')
console.log(s.isSessionConnected(), s.canStopUi(), s.currentPolicy().routingMode)
console.log(await s.reloadSelectedProfile(), h.calls.map(call => call[0]))
```

`beginStop` 锁定停止意图，只有 `beginConnect` 清除。停止抛错后 performStop 记录未知状态并返回 false，runDisconnect 的异常分支不会触发。执行器已释放 stopBusy，旧 Connected 仍满足展示条件，但 sameConnection 拒绝后续写入。**无法确认停止时继续保护旧会话是合理的，缺口在于界面没有表达这层限制。**

[扩展停止处理](../../apps/harmony/vpn/ExtensionHost.ts) 常规回复为成功或 already_stopping，后者由客户端专门处理。注入的拒绝覆盖客户端容错分支，未证明当前扩展正常路径会发送这种回复。非终态停止通常转 syncing，与本反例不同。客户端正常握手后，发送失败和请求超时都会走 handleConnectionLoss，后续联测应优先核对明确拒绝且保留传输的路径。不要为了恢复按钮直接清掉停止意图。

## 6　重构决策

1. **优先补停止结果的契约测试。** 分别注入终态、非终态、端点消失、拒绝、释放失败和再次停止。判据为不重复启动、可重试停止、界面能解释不可用操作。若确认在线未决可达，单独修正展示和准入，仍以终态或重新核实为恢复依据。
2. **下一次改动操作入口时，集中派生权限。** 先把当前的显示忙碌、命令忙碌、允许抢占三列固化为表驱动测试，再提取无副作用的权限计算。保留入口直调与受控重启的区别。验证取消仍能打断启动、热切不闪烁、再次停止能否决重连。
3. **按调用方需要细化返回值。** 新调用方若需要区分已附着、已受理、已连接和未确认，先在内部引入带原因的结果，逐个迁移消费者。保留独立的代次、epoch、操作号和配置版本，它们分别防不同的迟到结果。
4. **暂缓整体迁移。** 保留现有生命周期、策略决策与执行、节点选择和前台探测边界。引入通用运行时仍要处理跨进程事件、资源释放与应答乱序，还需验证 ArkTS 集成。待出现多个独立会话并行或多处重复转移逻辑，再评估框架。当前无需为第二内核提前复制会话状态机。
