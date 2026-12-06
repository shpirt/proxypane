# ProxyPane 综合代码审阅

审阅日期为 2026-12-06。基线为 `fix/silent-vpn-notification` 的 `4566f9cf6cca`，审阅开始时工作区干净。行号均对应此提交。

**静态审阅结论为 FAIL。** 共列出 34 项，其中 P0 1 项、P1 18 项、P2 15 项。最严重的问题是应用能把只有直连成员的策略组标为可用全局代理，随后把全局流量送入这个组。其次，热重载的错误分类、运行配置身份和首次重附失败的处理，都可能让用户看到的 VPN 状态与实际运行状态分离。构建、测试、流量观测和真机验证均为 **NOT RUN**。

## 最高风险 Top 5

| 顺位 | 问题 | 用户可见后果 |
|---|---|---|
| 1 | R01，全局代理能力判断忽略组成员 | 用户选择全局模式，普通业务流量仍可全部直连，目标端可能看到真实出口 IP。 |
| 2 | R03，策略设置失败仍公布连接成功 | 用户看到已选择的模式或出口，内核却可能保留另一项设置。 |
| 3 | R04，热重载准备失败被升级为停机 | 新配置尚未接管，原本正常的旧 VPN 已被主动断开。 |
| 4 | R05，跨进程快照没有运行配置身份 | 切换或重附时，旧配置的节点选择可能被发送给新会话。 |
| 5 | R06，首次重附超时被当成可离线操作 | 活动 VPN 仍可能存在，UI 却允许下载订阅，甚至删除运行配置的工作目录。 |

## 四路共用的约束卡片

1. 手机优先，HarmonyOS 7.0 / API 26，采用 Stage 模型。
2. 编译时选择单一内核，当前交付 sing-box v1.14.7，注册 ABI 为 `pp-box-5`。Clash 家族后置。
3. 不做后台保活。页面销毁、主进程死亡和 Extension 独立死亡是三个场景；前台通过控制端点确认会话。
4. 每个 VPN Extension 进程最多承载一次会话。控制端点先启动，收到带不可变配置引用的 start 才申请 VPN，空闲或释放结算后退出。
5. ArkTS `LocalSocket` 客户端连接 Native `AF_UNIX` 服务端。服务端检查 `SO_PEERCRED`，协议用 revision、epoch 和 operation ID 关联请求。
6. Native 外联逐 socket 调用 `protect`。桥接用 `F_DUPFD_CLOEXEC` 持有保护副本直到平台结算，项目明确排除 `protectProcessNet`。
7. 平台 TUN 同时承载 IPv4、IPv6 默认路由，IPv6 网关固定为 `fe80::`。
8. 支持的模式、全局出口可直接热切。配置重载先比较 `TunnelPlan`，计划相同则预校验后复用 TUN；计划改变则受控停止重建。换芯前失败应保留旧会话，换芯后无法恢复则停机退出。

依据见[架构与资源所有权](../architecture.md)、[项目状态](../status.md)、[内核注册表](../../config/cores.json#L29)。

## 已确认问题

表中“触发与依据”指审阅到的实际代码路径。涉及调度、短读、队列满或文件故障的行会写明触发条件。分级按本轮的 P0、P1、P2 定义。

### P0

| 问题 | 触发与依据 | 实际影响 | 最小修复 |
|---|---|---|---|
| **R01 全局模式可以只走直连** | 对一个有效配置，若业务出口只有 direct 和一个仅含该 direct 的 selector，候选收集仍把 selector 认作代理，能力分析返回支持。无显式模式规则时，派生器把 Global 业务路由直接指向这个 selector。已有显式 selector 时，过滤后为空也会退回全部成员。[候选分类](../../apps/harmony/vpn/SingBoxProfile.ts#L342)、[成员回退](../../apps/harmony/vpn/SingBoxProfile.ts#L560)、[全局路由](../../apps/harmony/vpn/SingBoxProfile.ts#L722)、[UI 能力来源](../../apps/harmony/vpn/SingBoxProfile.ts#L884) | 在这一配置下，“全局”没有代理出口可用，仍可启用。按派生配置解析，普通业务流量走 direct，破坏全局代理的隐私预期。 | 解析候选组可达的实际出口，涵盖嵌套、循环与已选成员。无可用代理时返回已有的 `policy_global_no_proxy`；使能力分析和最终派生复用同一结果。 |

### P1

| 问题 | 触发与依据 | 实际影响 | 最小修复 |
|---|---|---|---|
| **R02 派生改写用户的默认出口或显式 Global 规则** | 没有普通分流规则且未设置 final 时，Rule 兜底取首个代理，sing-box 规定取首出站。另一条路径先按 final 求 Global 目标，再解析显式规则：final 指向 A、Global 原指向非 selector 的 B，多个候选时就可能把这条规则改向默认 A 的合成 selector。多个带条件的 Global 规则也被统一替换。[Rule 兜底](../../apps/harmony/vpn/SingBoxProfile.ts#L703)、[Global 解析](../../apps/harmony/vpn/SingBoxProfile.ts#L681)、[规则替换](../../apps/harmony/vpn/SingBoxProfile.ts#L583)、[上游 final 语义](https://sing-box.sagernet.org/configuration/route/#final) | 能正常运行的配置被导入后改变分流；已有明确 Global 出口的配置也可能在冷启动时被报歧义。 | 保留原首出站与显式规则优先级。仅在用户明确覆盖出口时替换，保留各条规则的条件和目标差异。 |
| **R03 策略尚未生效，服务已公布成功** | 显式模式不齐全时，分析仍可报告 Global 可用，Direct 固定为可用。Go 按实际 ModeList 匹配并可拒绝请求。启动与重载中的 setMode、selectNode 均未等待，拒绝被忽略，重载继续回成功。[能力](../../apps/harmony/vpn/SingBoxProfile.ts#L883)、[Go 模式匹配](../../spikes/sing-box/box_session.go.fixture#L917)、[重载响应](../../apps/harmony/vpn/ExtensionHost.ts#L578)、[首次连接](../../apps/harmony/vpn/ExtensionHost.ts#L635) | 界面能保存或展示未落实的模式、出口。即使实现支持该模式，晚到的自动设置也可能覆盖之后的用户操作。 | 按可执行规则导出能力；请求的策略应用并得到确认后再发布就绪。用操作 ID 约束迟到写入，在失败回复里保留实际策略。 |
| **R04 非破坏性重载失败会断开原 VPN** | 准备阶段的派生异常发生在换芯前。Native 预校验失败时返回 code=`invalid_config` 和独立 detail，N-API 将 detail 置于 Error.message；协调器只按 message 白名单决定是否调用 stop。[准备顺序](../../apps/harmony/vpn/ResourceSessionDriver.ts#L76)、[Native 保留旧芯](../../native/bridge/session/session_owner.cpp#L109)、[N-API 错误](../../native/bridge/session/session_napi.cpp#L223)、[停机分支](../../apps/harmony/vpn/SessionCoordinator.ts#L172) | 候选配置的派生或校验失败，本应继续工作的旧会话也被停止。 | 在驱动边界返回结构化失败阶段及稳定 code；准备、计划比较和预校验失败保留旧会话，只在破坏性阶段失败后停机。 |
| **R05 重附或重载会冒认运行配置，并重放错误节点** | 快照只有状态、操作 ID 和原因，没有 profileRef。UI 重附时从当前选中项猜运行配置；热重载时客户端先在收帧回调分发新快照，页面发起节点重放，await reload 的后续代码才登记新配置。节点重放抓取旧配置偏好，之后只验证新操作 ID。[快照](../../modules/contract/ControlProtocol.ts#L57)、[收帧](../../modules/contract/ControlSessionClient.ts#L689)、[重放触发](../../modules/contract/UiSessionController.ts#L550)、[登记新配置](../../modules/contract/UiSessionController.ts#L797)、[节点选择](../../modules/contract/UiNodesController.ts#L265) | A、B 配置共用组名和成员名时，A 的偏好可能实际修改 B 的出口。页面重建时也可能显示错误的运行配置。 | 服务快照携带已验证的配置 ID、修订和生效策略。UI 原子更新会话身份后再按该身份重放，发送前同时验证 epoch、op 和 profileRef。 |
| **R06 首次握手失败会放行离线专属操作** | 新页面首次 attach 遇到握手超时等非“端点消失”错误，客户端进入 disconnected；没有历史快照时，活动守卫返回 false，前台探测还会直接返回。订阅下载、删除都依赖这个守卫。[重附失败](../../modules/contract/ControlSessionClient.ts#L285)、[活动守卫](../../modules/contract/UiSessionController.ts#L388)、[前台探测](../../modules/contract/UiSessionController.ts#L695)、[删除落点](../../modules/profile-store/ProfileStore.ts#L503) | 服务仍运行时，可以启动订阅网络请求，或删除当前配置密文与内核工作目录。普通 EOF 单独不能排除这种状态。 | 显式表示“服务状态未知”；继续有界重附，保留停止入口。得到终态快照或确认端点消失后再放行离线操作。 |
| **R07 下载订阅与启动 VPN 存在时间窗口** | 添加订阅只在整个下载前后检查断开状态。下载器可在两次检查之间等待或跟随重定向，首页此时仍可发起连接。[下载前后检查](../../modules/profile-store/ProfileManager.ts#L504)、[逐跳请求](../../modules/profile-store/ProfileManager.ts#L385)、[连接入口](../../apps/harmony/entry/src/main/ets/pages/Index.ets#L851) | 最后的检查能阻止后续提交，已在 VPN 活动期间发出的订阅请求无法收回。 | 下载与启动共用一处互斥状态或取消机制；切换时终止在途请求，并在每次重定向前核对。 |
| **R08 旧 snapshot 回复能覆盖更新的终态事件** | attach、前台 verify 在 await 后采用 snapshot 回复，收帧处理没有把 snapshot 纳入同步采纳的方法。若同一数据回调先收到回复再收到终态事件，事件先更新状态，随后 await 恢复又写回旧快照。[前台快照](../../modules/contract/ControlSessionClient.ts#L367)、[回复处理](../../modules/contract/ControlSessionClient.ts#L676)、[事件顺序检查](../../modules/contract/ControlSessionClient.ts#L743) | 已进入 Stopping 或 ending 的会话可能重新显示 Connected，影响按钮、通知与 EOF 分类。 | 在收帧处统一按顺序采用快照，删除 await 后的重复写入；同一 epoch/op 内禁止终态回退。 |
| **R09 停止请求超时以后缺少自动核实** | stop 先置 stopIntent，超时丢弃 transport。后台重连和前台 verify 都检查该标志并退出，UI 自动重试仅处理 server closed。[停止意图](../../modules/contract/ControlSessionClient.ts#L492)、[断链条件](../../modules/contract/ControlSessionClient.ts#L769)、[前台验证](../../modules/contract/ControlSessionClient.ts#L345)、[UI 重试](../../modules/contract/UiSessionController.ts#L1000) | 服务可能已经停掉，也可能继续运行；UI 会停留在同步中，直到手工再操作。 | 允许仅连接既有端点的停止后核验。确认端点消失或终态后收敛，仍在停止则有界重查。 |
| **R10 屏幕和物理 DNS 更新都可能留下旧状态** | 熄屏和亮屏各自提交独立 N-API 异步任务，Go 分别执行 DevicePause、DeviceWake。DNS 同样异步下发，且监视器在成功前就登记新列表为已处理。[屏幕与 DNS 派发](../../apps/harmony/vpn/ExtensionHost.ts#L656)、[N-API 入队](../../native/bridge/session/session_napi.cpp#L234)、[Go 暂停](../../spikes/sing-box/box_session.go.fixture#L954)、[DNS 去重](../../apps/harmony/vpn/HarmonyNetworkMonitor.ets#L83) | 旧 pause 晚于新 wake 执行时，亮屏后内核仍可能暂停。旧 DNS 列表也可能覆盖新值，且同一列表一次下发失败后不会因重复通知获重试。 | 分别串行应用最新屏幕状态和 DNS 列表；成功后更新已应用值，失败保留待处理值。 |
| **R11 系统日志与诊断复制的脱敏边界存在缺口** | 页面把显示文案直接用 public 格式写入 hilog；实际调用传入配置名称、订阅 host、用户选择的全局节点。另一条路径中，Native 和报告层都会保留 URL 路径，核心日志一旦含有路径凭据，诊断复制仍可带出。[公开日志](../../apps/harmony/entry/src/main/ets/pages/Index.ets#L609)、[配置名称](../../modules/profile-store/UiProfileController.ts#L185)、[订阅 host](../../modules/profile-store/UiProfileController.ts#L269)、[Native 脱敏](../../native/bridge/session/log_ring.cpp#L49)、[报告脱敏](../../modules/contract/DiagnosticReport.ts#L31)、[复制入口](../../apps/harmony/entry/src/main/ets/pages/Index.ets#L690) | 配置身份和节点标签进入系统日志；用户以为已脱敏的反馈材料也可能含私密链接。未观察真实凭据或实际外发。 | 将 UI 文案与公开日志参数分开，公开日志只接受稳定事件码。诊断导出丢弃 URL 私有部分和分享 URI 载荷，对自由文本采用同一脱敏规则。 |
| **R12 文件路径检查遗漏受支持的 DHCP 租约文件字段** | 通用检查识别以 `_path` 结尾的键及 output；专用检查覆盖数种 route/dns 字段，漏掉 sing-box 1.14 的 `route.dhcp_lease_files`。[通用检查](../../apps/harmony/vpn/SingBoxProfile.ts#L164)、[专用检查](../../apps/harmony/vpn/SingBoxProfile.ts#L173)、[上游字段定义](https://sing-box.sagernet.org/configuration/route/#dhcp_lease_files) | 越出会话工作目录的路径可以进入派生配置。该平台是否真的读取这些文件、能访问哪些内容，仍待验证。 | 对该字段逐项应用工作目录规则，或在当前平台明确拒绝。按固定版本的文件字段清单校验。 |
| **R13 控制 IPC 的背压在异步处理前就被解除** | Native 在同步 JS 回调返回后立即归还帧配额。groups、select、get_mode 等在 Host 中只增加在途计数，没有按客户端限制到 Promise 结算。另在事件队列满时，已关闭 fd 的 Closed 通知可以丢失，Host 仍持有对应的 client ID。[帧交付](../../native/bridge/control/control_server.cpp#L144)、[关闭通知](../../native/bridge/control/control_server_engine.cpp#L109)、[Host 分发](../../apps/harmony/vpn/ExtensionHost.ts#L279)、[在途计数](../../apps/harmony/vpn/ExtensionHost.ts#L850)、[客户端表](../../apps/harmony/vpn/ExtensionHost.ts#L193) | 同 UID 客户端可以积压工作并延迟停止。若关闭通知持续丢失且没有后续发送触发清退，陈旧记录可占满 Host 的 16 个名额，妨碍重附。 | 在异步结算时释放每客户端配额，为 stop 留出处理能力；关闭事件保证交付，或由 Host 与 Native 活跃连接表对账。 |
| **R14 三处文件短读会覆盖已读内容** | 导入、密文/索引读取、偏好读取都把同一 ArrayBuffer 传给第二次 readSync。API 26 的 offset 指文件偏移，每次读取仍从目标缓冲区头写。提前 EOF 还会返回部分数据。[导入](../../apps/harmony/entry/src/main/ets/pages/Index.ets#L85)、[存储](../../modules/profile-store/harmony/HarmonyStore.ets#L247)、[偏好](../../apps/harmony/entry/src/main/ets/control/HarmonyPreferencesStorage.ets#L28)、[官方文件 API](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-file-fs/) | 普通文件发生短读时，合法配置可能解析失败，完整密文可能被报认证失败，偏好可能回退。picker 返回后的同步读取还占用 UI 线程。 | 共用有大小上限的完整读取函数，每块从独立缓冲区复制到累计偏移；校验实际总长，在 UI 路径使用异步读取。 |
| **R15 页面销毁后，挂起的连接仍可恢复执行** | 页面关闭 client 并 dispose 控制器；控制器只停止前台探测。已经等待系统授权或启动的操作恢复后，仍可调用会清除 closed 标志的 connectWithRetry，然后订阅、发送 start。[页面销毁](../../apps/harmony/entry/src/main/ets/pages/Index.ets#L570)、[控制器销毁](../../modules/contract/UiSessionController.ts#L727)、[授权后的操作](../../modules/contract/UiSessionController.ts#L913)、[重开客户端](../../modules/contract/ControlSessionClient.ts#L302) | 旧页面能继续驱动 VPN 或回写 UI，与重建页面争用同一控制端点。 | 页面离开时使其挂起操作代次失效，在每个异步恢复点核对所有者；保留已建立会话的独立生命周期。 |
| **R16 首页错误状态会隐藏有效的停止或连接操作** | 配置加载与服务重附并行，profiles 为空时整个主操作区域都被替换。另有现成配置、仅订阅 URL 不可解密时，存储明确标记正文可用，首页却把所有非 ok 状态都视为配置不可用。[并行初始化](../../apps/harmony/entry/src/main/ets/pages/Index.ets#L547)、[空列表分支](../../apps/harmony/entry/src/main/ets/components/HomeTab.ets#L313)、[按钮判定](../../apps/harmony/entry/src/main/ets/components/HomeTab.ets#L249)、[存储契约](../../modules/profile-store/ProfileStore.ts#L26) | 运行中的 VPN 遇到索引读取失败后，首页可能持续没有停止按钮；订阅 URL 损坏也会阻断用已有有效正文连接。 | 独立显示已观察到的会话和停止/取消动作；分别判断“正文可连接”和“订阅可刷新”。 |
| **R17 固定内核构建未固定参与编译的 ABI 头文件** | 构建核验 .so 摘要和导出符号，对输入头文件只搜索声明子串，然后暂存该文件供 C++ 编译。[输入校验](../../apps/harmony/build.py#L220)、[暂存](../../apps/harmony/build.py#L325)、[编译引用](../../native/cores/sing-box/core_adapter.cpp#L11) | 头文件发生其他影响编译的变更时，库摘要仍可匹配，构建仍标记为 pinned。当前头文件的导出声明已对齐。 | 同时固定并核验头文件摘要，或由仓库提供受控 ABI 头并据此校对生成声明。 |
| **R18 控制服务停止标志存在 C++ 数据竞争** | Stop 在 stopMutex 保护下写普通 bool stopped；Stats 持另一把 mutex 读取。N-API 对外的统计接口允许与异步 Stop 重叠。[写与读](../../native/bridge/control/control_server_engine.cpp#L354)、[统计接口](../../native/bridge/control/control_server.cpp#L227) | 并发查询统计时构成 C++ 未定义行为。设备崩溃与实际发生频率均未测。 | 使用同一把锁保护全部读写，或将该独立标志改为原子量。 |
| **R19 HAP 校验异常可留下未核验产物** | HAP 先在常规输出路径生成，随后读取 ZIP、校验成员。清理分支未捕获 BadZipFile。[校验及清理](../../apps/harmony/build.py#L334) | 遇到损坏归档时命令会失败，但原路径可能留有供后续签名流程拾取的包。 | 在临时路径完成核验后再发布，或在 finally 中根据成功标记回收本次输出。 |

### P2

| 问题 | 触发与依据 | 实际影响 | 最小修复 |
|---|---|---|---|
| **R20 重载覆盖 start 的幂等身份** | 成功 reload(B) 把进程入口记录的首次 start(A) ID 改为 B，但协调器仍持原启动操作。[入口记录](../../apps/harmony/vpn/ExtensionSession.ts#L52)、[协调器](../../apps/harmony/vpn/SessionCoordinator.ts#L99) | 延迟重发的首次 start 得到拒绝；重复 reload 也可能再次执行换芯。 | 分存首次 start ID 与当前配置操作 ID，按方法和 ID 重放已知结果。 |
| **R21 等价的分应用列表触发 VPN 重建** | 派生时去重但保留输入顺序，TunnelPlan 再逐下标比较应用包名。[包名处理](../../apps/harmony/vpn/SingBoxProfile.ts#L232)、[计划比较](../../modules/contract/TunnelPlan.ts#L136) | 仅调整包名顺序也会产生断开重建。 | 按集合比较或规范化包名顺序，保留 DNS 等有序列表原有的比较语义。 |
| **R22 protect 回调的 JS 队列无界** | protect TSFN 的 max_queue_size 为零。Native 请求超时后可归还未交付副本并从 map 删除，已入 JS 队列的请求 ID 仍会排队。[TSFN 创建](../../native/bridge/session/session_napi.cpp#L268)、[超时回收](../../native/bridge/session/protection_queue.cpp#L53) | JS 长时间繁忙且连接持续产生时，过期回调会累积并延迟有效请求。 | 将 TSFN 队列限制与保护队列容量对齐，复用已有的非阻塞入队失败处理。 |
| **R23 离线预校验忽略临时内核关闭错误** | box.New 成功后丢弃 created.Close() 的错误并返回 0。[Go 校验](../../spikes/sing-box/box_session.go.fixture#L652) | 未确认候选实例释放就允许进入停止旧芯阶段。 | 把清理失败作为非破坏性校验失败返回，并保留旧芯。 |
| **R24 内核侧的本机地址表遗漏 IPv6** | OpenInterface 只收集 Inet4Address，MyInterfaceAddress 原样返回该列表。[地址收集](../../spikes/sing-box/box_session.go.fixture#L1040)、[返回值](../../spikes/sing-box/box_session.go.fixture#L1091) | 双栈平台向内核报告的本机地址不完整；对依赖这张表的规则影响待测。 | 同时收集 Inet6Address，并验证双栈地址枚举。 |
| **R25 开发构建的 SBOM 可错误归属内核版本** | allow-unpinned 可接受另一份库，SBOM 仍以注册表中的版本和 revision 描述打包内核。[构建参数](../../apps/harmony/build.py#L228)、[SBOM 归属](../../apps/harmony/sbom.py#L259) | 产物哈希正确，版本来源仍可能错误，影响审计或故障追溯。 | 向 SBOM 传入实际固定状态，仅对匹配摘要的产物声明固定来源。 |
| **R26 索引可以写成自己读不回的大小** | load 限制索引为 4 MiB，save 写入编码后的整个索引时未作等价检查。[读写边界](../../modules/profile-store/ProfileStore.ts#L594) | 一次成功写入后，下一次列举、选择和删除都可能失败。 | 在原子替换前校验实际编码字节数，保留上一版可读索引。 |
| **R27 用户的一次配置操作可能只提交一半** | 创建成功后另做自动选择；编辑时先重命名，再校验并更新 URL。后一步失败均以整个操作失败反馈。[创建并选择](../../modules/profile-store/ProfileManager.ts#L699)、[编辑](../../modules/profile-store/UiProfileController.ts#L470) | 重试导入可能出现重复项，编辑失败也可能已经改名。 | 先验证全部输入，相关元数据共用索引提交点；若保留两步语义，向 UI 返回已完成部分。 |
| **R28 偏好保存失败仍提示节点预选成功** | 持久化写入失败时仍 resolve 所有等待者；离线预选吞掉错误并显示连接后生效。[偏好写入](../../modules/contract/SessionPreferences.ts#L442)、[节点反馈](../../modules/contract/UiNodesController.ts#L346) | 内存状态和下次启动的状态不同，用户无法发现选择丢失。 | 返回保存结果，区分本次生效和已持久化，只有保存成功才承诺下次重放。 |
| **R29 节点页数据源和列表键可保留旧成员** | 已连接但运行组为空时，页面带着在线控制能力渲染离线组。另在离线切换配置时，同名同选中项、成员数相同但成员不同的组可生成相同 ForEach 键。[数据源](../../apps/harmony/entry/src/main/ets/pages/Index.ets#L1342)、[列表键](../../apps/harmony/entry/src/main/ets/components/NodesTab.ets#L669) | 展示的节点可能来自另一配置，点击却发往当前会话；离线组成员也可能持续显示旧数据。 | 运行组加载中、失败和空列表分别呈现；列表键或可观察数据包含配置修订及成员变更。[ArkUI ForEach 官方说明](https://developer.huawei.com/consumer/cn/doc/harmonyos-faqs/faqs-arkui-619/) |
| **R30 首次导入失败可能没有可见反馈** | 无配置的页面分支忽略 profileErrorText，picker 读取和解码又在导入 try 之前；上层只更新未被界面渲染的 messageText。[空状态](../../apps/harmony/entry/src/main/ets/components/ProfilesTab.ets#L164)、[导入入口](../../modules/profile-store/UiProfileController.ts#L221)、[消息落点](../../apps/harmony/entry/src/main/ets/pages/Index.ets#L607) | 文件过大、不可读或非 UTF-8 时，首次使用者停留在空白配置页，缺少纠正提示。 | 将读取纳入导入错误分类，并在空状态直接呈现错误和重试入口。 |
| **R31 冷启动恢复主题早于 API 26 规定时机** | EntryAbility.onCreate 调用 setColorMode，loadContent 在稍后的 onWindowStageCreate。已安装 SDK 26.0.0.105 的 `application/ApplicationContext.d.ts` 第 310–313 行要求窗口已创建且页面已加载。[主题设置](../../apps/harmony/entry/src/main/ets/entryability/EntryAbility.ets#L47)、[加载页面](../../apps/harmony/entry/src/main/ets/entryability/EntryAbility.ets#L64) | 首次应用失败只记录日志，设置标签可能显示深色而窗口仍取系统色。实际设备出现概率待测。 | 在 loadContent 成功回调统一应用已保存主题；交互切换共用该入口。 |
| **R32 表单关闭后晚到的系统粘贴可恢复旧链接** | 两个 Sheet 都检查系统 PasteButton 授权，但异步读取结束后直接更新父页面草稿。[新增表单](../../apps/harmony/entry/src/main/ets/components/AddProfileSheet.ets#L64)、[编辑表单](../../apps/harmony/entry/src/main/ets/components/EditProfileSheet.ets#L103) | 关闭后可重新写入刚清空的私密地址，或覆盖下一张表单正在编辑的链接。 | 读取时捕获表单代次和目标 ID，提交、关闭或更换配置时使该代次失效。 |
| **R33 双进程轮转共用日志可能丢行** | UI 和 VPN 都追加同一生命周期日志。超过阈值后各进程独立读取旧内容，再用 TRUNC 重写保留行。[轮转](../../apps/harmony/entry/src/main/ets/control/LifecycleLog.ets#L66)、[VPN 写入](../../apps/harmony/entry/src/main/ets/vpnability/VpnAbility.ets#L40) | 另一个进程在读取与截断之间刚写入的事件可能消失，影响排查 Extension 异常退出。 | 按进程保存并合并展示，或为轮转与追加提供共同的跨进程同步。 |
| **R34 非法路由规则在提交校验前被静默丢弃** | 无显式模式规则时，派生器遍历 route.rules，只将保留规则和对象加入结果；其他类型的数组元素没有报错。[规则映射](../../apps/harmony/vpn/SingBoxProfile.ts#L695) | 内核校验看到的是删减后的数组，原本损坏的配置可能被导入，用户也无法定位错误。 | 映射前逐项检查规则类型，拒绝异常元素并报告数组下标。 |

## 跨层复核与待实测项

| 接口或疑点 | 复核结论 | 后续验证 |
|---|---|---|
| Go ↔ C++ ↔ N-API ↔ ArkTS | 已核对 `pp-box-5` 的 14 项 C 导出声明、回调类型、适配器、N-API 与 ArkTS 声明；关键差异是错误对象的消费、策略结果确认和异步顺序，见 R03、R04、R10。 | 用预校验失败与破坏性换芯失败分别验证旧会话归属。 |
| TUN、保护副本及回调释放 | 平台持有原始 TUN，Go 向设备交付独立副本。protect 队列持有另一类副本，未交付者在放弃时关闭，已交付者在平台结算时关闭。资源驱动先停止内核、等待在途保护、排空回调，再销毁平台隧道。当前证据不足以认定重复关闭。[平台 TUN](../../apps/harmony/vpn/HarmonyTunnel.ets#L52)、[Go TUN 副本](../../spikes/sing-box/box_session.go.fixture#L1031)、[保护副本](../../native/bridge/session/protection_queue.cpp#L64)、[逆序释放](../../apps/harmony/vpn/ResourceSessionDriver.ts#L141) | **NOT RUN**。设备压力下核对迟到 protect、fd 复用、停止超时与环境退出。TSFN release 解锁后到调用前遇 finalize 的平台保证仍待查证。Go 会话锁实现在指定文件清单之外，未据此外推完整锁顺序。[TSFN release](../../native/bridge/session/session_napi.cpp#L46)、[构建输入](../../spikes/sing-box/build_box.py#L66) |
| 客户端鉴权、背压和端点替换 | Native 在 accept 时核验 peer UID，有帧和待发送字节上限；Host 的异步处理与关闭通知是 R13 的缺口。端点路径跨进程固定，正常退出先等 endpoint.stop 再结束平台进程。未建立正常交接中旧进程误删新 socket 的证据。[鉴权](../../native/bridge/control/control_server_engine.cpp#L132)、[帧限额](../../native/bridge/control/control_server_engine.h#L29)、[固定路径](../../apps/harmony/vpn/HarmonyExtensionAssembly.ets#L198)、[退出顺序](../../apps/harmony/vpn/ExtensionHost.ts#L899) | **NOT RUN**。异常终止、旧端点残留、慢消费者和新实例交接下验证 stop 是否可达。 |
| Extension ↔ ControlProtocol ↔ UI | 客户端已有 epoch/事件序号过滤和断链退避；同 epoch 同步回复的覆盖顺序、stop 超时与权威配置身份仍有 R05、R08、R09。订阅守卫和两个首页边界已与实际生产按钮、存储入口核实，见 R06、R07、R16。[事件过滤](../../modules/contract/ControlSessionClient.ts#L743)、[退避](../../modules/contract/ControlSessionClient.ts#L774) | **NOT RUN**。同批回复与终态事件、重载后立刻重附、前台恢复与 Extension 被杀应分别验收。 |
| 外联、DNS、IPv6、切网 | 平台声明双栈并设置 `fe80::` 网关；本机地址元数据遗漏见 R24。物理 DNS 枚举多个物理网络，DNS 发布顺序见 R10。静态证据仅支持这些具体缺口。[网关](../../apps/harmony/vpn/HarmonyVpnConfig.ets#L22)、[物理 DNS 枚举](../../apps/harmony/vpn/HarmonyNetworkMonitor.ets#L42) | **NOT RUN**。Wi‑Fi 与蜂窝并存、默认网切换、熄亮屏交错时观察最终 resolver、IPv4/IPv6 真实流向与保护结果。 |
| Stage、授权、通知、ArkUI | VPN Extension 声明 exported=false，桌面入口 exported=true，清单只请求 INTERNET 与 GET_NETWORK_INFO，未注册备份 Extension。授权回调只有布尔值，当前实现把结果归给可变 activeAttempt；系统粘贴的授权检查已实现。尚无证据证明系统必然把上一次授权结果送到下一次尝试。[清单](../../apps/harmony/entry/src/main/module.json5#L13)、[授权监听](../../apps/harmony/entry/src/main/ets/control/VpnAuthObserver.ets#L10)、[通知适配](../../apps/harmony/entry/src/main/ets/notification/HarmonyNotificationPort.ets#L28)、[官方 VPN API](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-net-vpnextension/) | **NOT RUN**。真机验证首次授权、拒绝/撤销后重试、通知拒绝后从设置恢复、弹窗期间销毁页面，以及日夜主题、1.2 倍大字号、Sheet 底部操作与 urltest。 |

## 架构与修复顺序

资源所有权和模块边界值得保留。平台原 TUN、Go TUN 副本、在途 protect 副本各有明确释放方；控制协议已有分帧、同 UID 鉴权和实例身份；存储用独立数据密钥封装正文和订阅 URL，以用途、配置 ID 和修订作为认证数据，提交密文后再切换索引。UI 已通过编译期适配器和能力描述读取内核信息，修复路由语义可以集中在适配层。[保护队列](../../native/bridge/session/protection_queue.cpp#L26)、[密封与认证](../../modules/profile-store/SecretBox.ts#L42)、[原子切换 URL](../../modules/profile-store/ProfileStore.ts#L415)、[内核能力边界](../../apps/harmony/vpn/CoreSelection.ts#L38)

| 收益顺序 | 建议合并处理 | 验收条件 |
|---|---|---|
| 1 | R01–R04，实际出口、模式确认和重载失败阶段 | 纯直连组不能启用全局代理；显式路由和首出站保留；请求的模式失败可见；换芯前失败保住原会话。 |
| 2 | R05–R09、R15–R16，统一服务身份、未知状态和 UI 生命周期 | 重附能回答“正在运行哪一版配置、什么策略”；停止可核实、旧页面不再发命令；下载与启动互斥；配置损坏仍能停止 VPN。 |
| 3 | R11–R14、R17–R19，收紧隐私、IPC、文件和构建边界 | 诊断出口使用统一脱敏；路径和在途请求有界；短读还原原数据；头文件可追溯；失败输出隔离；停止时查询统计无数据竞争。 |
| 4 | R10、R20–R25、R34，收敛系统事件、幂等和内核输入 | 最终状态匹配最新屏幕和网络；重复操作不再次申请资源；队列有界；临时实例关闭失败及损坏的规则均可见。 |
| 5 | R26–R33，存储一致性和 ArkUI 恢复反馈 | 部分写入、首次导入失败有准确反馈；URL 损坏后有效正文可连接；切配置、关 Sheet、冷启动恢复均不沿用旧状态。 |

## 完整覆盖矩阵

目录均相对仓库根。花括号展开为同目录下的文件，组件和实现列出的文件名继承本行扩展名。“精读”覆盖实现的主要执行和失败路径，“略读”覆盖声明、绑定、构建入口或特定接口。

| 边界 | 已精读 | 仅略读或有界对照 | 未审阅 |
|---|---|---|---|
| 基线与规范 | 主控通读 `README.md`、`docs/{status,roadmap,architecture}.md`、`config/cores.json` | `docs/workflow.md` 与既有审阅用于对齐报告格式 | 其余历史证据未逐项复验 |
| Go、C++、N-API、构建 | `spikes/sing-box/{build_box.py,box_session.go.fixture}`；`native/bridge/{core_adapter.h,napi_init.cpp}`、`control/{control_server,control_server_engine}.{h,cpp}`、`session/{log_ring,protection_queue,session_napi,session_owner}.{h,cpp}`；`native/cores/sing-box/core_adapter.cpp`；`apps/harmony/{build.py,sbom.py}`；entry 的 `src/main/cpp/{CMakeLists.txt,types/libproxypane/Index.d.ts}` 和 `ets/vpnability/NativeBindings.ets`（ets 位于 src/main 下） | `spikes/sing-box/check_config.go.fixture` 的编译探针；`apps/harmony/.core-inputs/libppsingbox.h` 核对全部 ABI，生成样板略读 | 实际二进制、白名单外的 Go 会话锁实现 |
| VPN Extension | `apps/harmony/vpn/{CoreSelection,ExtensionHost,ExtensionSession,NativeCoreResource,ProfilePreparation,ResourceSessionDriver,SessionCoordinator,SingBoxProfile}.ts` 与 `{HarmonyExtensionAssembly,HarmonyExtensionExit,HarmonyNetworkMonitor,HarmonyScreenMonitor,HarmonyTunnel,HarmonyVpnConfig}.ets`；`apps/harmony/entry/src/main/{ets/vpnability/VpnAbility.ets,module.json5}`、`apps/harmony/AppScope/app.json5` | VPN 的 `Index.ts`、`hvigorfile.ts`、`oh-package-lock.json5`、`src/main/module.json5` 及下列包配置；对照 ControlProtocol、Session、TunnelPlan | 无其他范围内的跟踪实现 |
| 领域契约 | `modules/contract/{ControlProtocol,ControlSessionClient,ControlTransport,DiagnosticReport,PolicySwitch,SessionPreferences,UiNodesController,UiSessionController,VpnNotification}.ts` | 同目录 `{BatchProbe,CoreDescriptor,Index,RoutingPolicy,Session,SessionResources,Text,TunnelPlan,UiFormat,hvigorfile}.ts`、`src/main/module.json5`；补读 TunnelPlan 比较、UiFormat 能力文案。偏好的简单 setter 略读 | 自动生成的构建目录与文件 |
| 加密存储、订阅、控制客户端、通知 | `modules/profile-store/{ProfileManager,ProfileStore,SecretBox,UiProfileController}.ts`、`harmony/{HarmonyStore,HarmonySubscriptionTransport}.ets`；`apps/harmony/entry/src/main/ets/control/{ControlRevision,HarmonyPreferencesStorage,LifecycleLog,LocalSocketTransport,VpnAuthObserver}.ets`，及 `notification/HarmonyNotificationPort.ets` | profile-store 的 `{Index,Ports,hvigorfile}.ts`、`src/main/module.json5` | 自动生成的构建目录与文件 |
| ArkUI | `apps/harmony/entry/src/main/ets/{pages/Index,theme/ThemeTokens,entryability/EntryAbility}.ets`；该目录的 `components/{HomeTab,NodesTab,ProfilesTab,AddProfileSheet,EditProfileSheet,NotifySheet,LogsPage}.ets`；交叉回读三个 Ui 控制器 | `components/{AboutPage,DnsStrategySheet,GlobalExitSheet,NodeSortSheet,ProbeUrlSheet,ProfileFormat,ProfileInfoSheet,ProfileMoreSheet,SettingsTab,SwitchProfileSheet,ThemeModeSheet}.ets`，核对数据绑定、字号、滚动和交互入口 | 资源色值逐项测量与画面实测 |
| 模块依赖和工程清单 | 核对 Stage/API 26、entry → vpn/contract/profile-store 和 vpn → contract 的声明方向 | `apps/harmony`、其 `entry`、`vpn`，以及 `modules/{contract,profile-store}` 的 `oh-package.json5` 和 `build-profile.json5`；`apps/harmony/entry/src/main/cpp/types/libproxypane/oh-package.json5` | 依赖安装、编译和打包 |

**执行边界。** 审阅覆盖四个模块域的生产源码与清单；排除的探针实现、`spikes/sing-box/host/`、`spikes/sing-box/prepare_host.py` 和所有 `tests/` 未纳入本轮静态审阅。审阅与落档只新增本报告。
