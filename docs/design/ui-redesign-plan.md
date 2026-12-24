# ProxyPane UI 改版与代码补齐计划

> 历史设计稿。此处保留当时的交互方案和实现假设。当前行为见[架构](../architecture.md)，验收依据见[测试策略](../testing.md)。

- 交互原型入口：[模块化原型](prototype/index.html) / [单文件预览包](ui-prototype.html)
- 关联规范与上下文：[项目章程](../project-charter.md)、[系统架构](../architecture.md)、[基线决策 ADR 0006](../decisions/0006-baseline-and-m1-scope.md)、[平台可行性评估](../research/platform-feasibility.md)、[VPN 授权真机证据](../evidence/2026-10-09-authorization.md)、[配置存储决策 ADR 0009](../decisions/0009-profile-storage-and-secrets.md)

## 1. 设计定稿基线（HarmonyOS 7.0 / API 26）

本次改版将当前 `2,140` 行的单体页面 `apps/harmony/entry/src/main/ets/pages/Index.ets` 重构为面向普通手机用户的原生 HarmonyOS 7.0 应用界面，核心基线如下：

- **信息架构**：保留底部四标签（首页 / 节点 / 配置 / 设置），将运行日志、关于收拢为设置页二级页面（移除早期开发残留的 HTTP GET 连通性自检探针，节点可达性统一由节点页代理测速承担），参数选择与添加配置统一使用半模态弹窗（Sheet），高风险变更使用居中确认框（Dialog）。
- **视觉规范**：采用 HarmonyOS 7.0 原生浅色（画布 `#F1F3F5` / 卡片 `#FFFFFF`）与纯黑深色（画布 `#000000` / 卡片 `#1C1D1F`）令牌体系，**分离文本强调色（`accentText`，浅 `#0A59F7` / 深 `#5291FF`）与主按钮填充色（`accentFill`，浅 `#0A59F7` / 深 `#1F5FE0`）**，全场景满足 WCAG AA `>= 4.5:1` 文本对比度与 `>= 44vp` 触控热区要求，去除冗余装饰图标与开发者术语。
- **系统边界与安全状态机真实化**：
  - 系统 VPN 授权弹窗由 `com.huawei.hmos.vpndialog` 独占拉起，应用内不绘制伪造的系统授权框。
  - HarmonyOS `@ohos.net.vpnExtension` 无预检 API，授权触发与连接过程统一表现为 `connecting`（连接中），且**连接中始终保留可点击的 `取消连接` 按钮**以撤销启动意图。
  - 严格承接 `modules/contract/UiFormat.ts` 既有的 `canStartConnection` / `canCancelConnection` / `canStopConnection` 门禁：`syncing`（恢复状态中）、`cleanup_failed`（清理未确认）、`stop_timeout` 及 `disconnected` 但快照非 `Idle`（状态未确认）时均**必须保持停止/断开入口可点击**，绝不因 IPC 失联而禁用断开按钮。
  - 明确区分授权被拒（`auth_denied`）与其他应用 VPN 占用冲突（`vpn_conflict`，错误码 `2203002`）。
  - 实时流量指标不可用（`TrafficSnapshot.available === false`）或尚未收到首个有效样本时统一展示 `—`，不伪造 `0 B/s`。
  - `urltest` 自动策略组在节点页仅做只读展示（`selectable = false`），不允许手动点选覆盖。
  - 在运行期触发受 `ProfileManager.requireDisconnected()` 约束的配置操作（更新订阅、添加订阅、本地文件覆盖重导、恢复历史版本、删除配置）时，统一通过明确确认框引导“断开并继续”。

## 2. 审计发现的代码待补齐项（Category B）

结合 HarmonyOS 7.0 / API 26 SDK 与现有仓库代码的综合审计及独立复核，以下 **9 项能力或结构改造** 需随 UI 改版一并补齐：

1. **VPN 授权结果监听与 `2203002` 冲突错误链路打通**
   - **现状缺口**：`@ohos.net.vpnExtension` 无 `isAuthorized()` 预检接口，且 `startVpnExtensionAbility` 失败 Promise 不携带拒绝原因；同时 `2203002`（已有其他 VPN 运行）实际由 `:vpn` 进程内 `VpnConnection.create(config)` 抛出，当前 `HarmonyTunnel.ets` 与 `ProfilePreparation.ts`（`StageTunnel.open()`）将其统一吞为 `'tunnel_open_failed'`，且 `UiFormat.ts` 缺少 `'vpn_conflict'` 与 `'auth_denied'` 映射。
   - **目标位置**：`apps/harmony/vpn/HarmonyTunnel.ets`、`apps/harmony/vpn/ProfilePreparation.ts`、`modules/contract/UiFormat.ts`、`apps/harmony/entry/src/main/ets/pages/Index.ets`（及拆分后的连接状态控制器）。
   - **改造要求**：
     - `HarmonyTunnel.open()` 捕获 `BusinessError.code === 2203002` 抛出带受控诊断码 `vpn_conflict` 的错误，`StageTunnel.open()` 识别后记录 `this.record('vpn_conflict')`（不泄露原始平台错误）；UI 亦在 `startVpnExtensionAbility` 异常分支兜底检查 `code === 2203002`。
     - `UiFormat.ts` 补齐 `vpn_conflict`、`auth_denied` 的中文脱敏文案。
     - UI 单一所有者注册 `vpnExtension.createVpnObserver().onAuthorizationResult`，使用 generation guard 防止过期回调污染状态并在销毁时 `offAuthorizationResult` 释放；正确处理 `onAuthorizationResult` 与 `startVpnExtensionAbility` 拒绝的双向竞态，且用户在 `connecting` 点击 `取消连接` 后若晚到授权拉起 Extension，UI 绝不发送 `start`（必要时主动停止 waiting Extension）。

2. **应用 UI 偏好持久化（主题 / 测速地址 / 节点视图与排序）与冷启动颜色模式同步**
   - **现状缺口**：`SessionPreferences` 仅存 `policy` 与 `nodeSelections` 且强校验 `version === 1`；`nodeProbeUrl` 仅存在 `Index.ets` 内存状态中，重启即丢失；`EntryAbility.ets` 启动硬编码 `COLOR_MODE_NOT_SET`，若在 `loadContent` 后才异步切换主题易闪屏。
   - **目标位置**：`modules/contract/SessionPreferences.ts`、`apps/harmony/entry/src/main/ets/control/HarmonyPreferencesStorage.ets`、`apps/harmony/entry/src/main/ets/entryability/EntryAbility.ets`、`apps/harmony/entry/src/main/resources/{base,dark}/element/color.json`。
   - **改造要求**：
     - 保持 `SESSION_PREFS_VERSION = 1` 向后兼容，新增可选字段 `themeMode`（`'system' | 'light' | 'dark'`）、`nodeProbeUrl`（复用 `validProbeUrl` 校验）、`nodeLayout`（`'grid' | 'list'`）、`nodeSortMode`（`'default' | 'latency_asc' | 'hide_timeout'`），缺省或非法值回退默认值，绝不破坏既有用户的 `policy` 与 `nodeSelections`。
     - `EntryAbility.onWindowStageCreate` 在 `windowStage.loadContent('pages/Index', ...)` 成功回调中同步读取 `themeMode` 并通过共享辅助函数 `applyApplicationColorMode` 调用 `ApplicationContext.setColorMode(ConfigurationConstant.ColorMode.*)`（替换硬编码 `COLOR_MODE_NOT_SET`）；设置页切换复用同一辅助函数即时生效，并同步更新深浅色资源文件。

3. **剪贴板安全粘贴控件（HarmonyOS `PasteButton`）与 ADR 0009 链接脱敏编辑**
   - **现状缺口**：HarmonyOS 7.0 下普通按钮读取 `pasteboard.getSystemPasteboard().getData()` 会受权限拦截；同时依据 [ADR 0009](../decisions/0009-profile-storage-and-secrets.md)，`ProfileMeta` 不保存完整订阅 URL（仅存 `host`），编辑弹窗不得预填明文订阅链接。
   - **目标位置**：添加配置半模态（`AddProfileSheet.ets`）与编辑/修复订阅链接半模态。
   - **改造要求**：添加配置与编辑/修复订阅链接面板统一使用 `@kit.ArkUI` 官方安全控件 `PasteButton`（置于输入框外侧同排的独立高对比度实底胶囊，`minHeight >= 44vp`，不被父容器裁切或透明叠放，规避安全控件 `Error code 2` 校验失败；同时处理授权失败回退提示）；编辑页默认留空并占位提示当前 `host`（`url_unreadable` 时必填），提交或关闭弹窗后立即清空内存中明文 URL；复制脱敏诊断报告继续使用无限制的 `pasteboard.setData()`。

4. **离线策略组与节点预览（严格内核分层隔离）**
   - **现状缺口**：当前仅在 VPN 连接成功后由内核返回策略组列表，未连接时节点页无法预览或预选默认节点。
   - **目标位置**：`apps/harmony/vpn/SingBoxProfile.ts`、`apps/harmony/vpn/CoreSelection.ts` 及节点页控制器（**禁止将 sing-box JSON 解析放入内核无关的 `modules/contract/`**）。
   - **改造要求**：在 `SingBoxProfile.ts` 实现离线策略组解析，仅通过 `CoreSelection.ts` 暴露内核无关接口（如 `analyzeProfileGroups(body: string): NodeGroup[]`），复用契约 `NodeGroup` / `GroupMember` 类型；`selector` 分组允许离线预选并写入 `SessionPreferencesStore`（连接后由 `replaySavedNodeSelections` 回放）；`urltest` 分组标记 `selectable = false` 只读展示。

5. **订阅流量配额头解析与配置摘要元数据（`subscription-userinfo`）**
   - **现状缺口**：`HarmonySubscriptionTransport.ets` 与 `ProfileManager.ts` 中的 `FetchResponse` / `SubscriptionDownloader` 未透传 `subscription-userinfo` 响应头；`ProfileMeta` 虽已有 `updatedAt`，但缺少可选配额、`nodeCount`、`appScope`、`skippedNotes` 与独立刷新失败记录（且 `modules/profile-store/` 不得直接解析 sing-box JSON）。
   - **目标位置**：`modules/profile-store/harmony/HarmonySubscriptionTransport.ets`、`modules/profile-store/ProfileManager.ts`、`modules/profile-store/ProfileStore.ts`、`apps/harmony/vpn/SingBoxProfile.ts`、`apps/harmony/vpn/CoreSelection.ts`。
   - **改造要求**：
     - 在 `HarmonySubscriptionTransport.ets` 大小写无关提取 `subscription-userinfo`（限长 `<= 512` 字节、剥离控制字符），经 `FetchResponse`（定义于 `ProfileManager.ts`）与下载器透传；入口解析函数拒绝负数/非整数/`NaN`/超安全整数值，正确处理 `total=0`（无限流量，不除零也不标红）与 `expire=0`/缺失（不显示到期），头格式异常时静默忽略配额且不阻断拉取，原始响应头不入日志或元数据。
     - `ProfileValidation` / `ProfileCheck` 新增可选 `nodeCount`、`appScope`、`skippedNotes`，由 `SingBoxProfile` 校验阶段计算回传 `ProfileManager`，确保 `modules/profile-store` 零内核耦合。
     - `ProfileStore.parseMeta` / `copyMeta` 向后兼容旧版 `index.json` 并在入口校验新增可选字段；上次刷新失败使用独立的脱敏字段（`lastRefreshErrorCode` / `lastRefreshFailedAt`），不得污染 `ProfileStatus`（`ok | unreadable | url_unreadable`）。

6. **配置重命名、本地文件覆盖重导与断开保护策略**
   - **现状缺口**：`ProfileManager.ts` 目前仅支持 `updateSubscriptionUrl`，缺少 `renameProfile` 与 `replaceLocalProfile`，也缺少统一且过滤 BIDI 字符的自动命名辅助逻辑；同时 `deleteProfile` 在 `ProfileStore.ts` 删除当前选中项后会清空 `selected = ''`。
   - **目标位置**：`modules/profile-store/ProfileManager.ts`、`modules/profile-store/ProfileStore.ts`。
   - **改造要求**：
     - 新增 `renameProfile(id, name)`（不得覆盖正文 `savedAt`）与 `replaceLocalProfile(id, body)`（受 `requireDisconnected()` 保护）。
     - 名称留空时从主机名或文件名自动提取并剥离控制符与 BIDI 字符，满足 `validateProfileName` 与 `<= 64` 字符约束。
     - UI 层对所有受 `requireDisconnected()` 约束的操作（更新订阅、添加订阅、重导本地文件、恢复历史版本、删除配置）提供“断开并继续”确认流；若后续拟放开“删除非运行中配置”的断开限制，须同步评估并更新 `tests/profile/manager.test.cjs` 契约与突变测试。

7. **大分组串行分批延迟测速与结构化延迟状态**
   - **现状缺口**：单次 `client.probeNodes()` 受限于 `MAX_PROBE_NODES (32)`，`ExtensionHost.ts` 强制单进程仅允许一个 `probeInFlight`（并发触发即报 `probe_busy`），且无取消探测 RPC；`Index.ets` 以字符串映射存延迟不利于精确排序与过滤。
   - **目标位置**：`modules/contract/ControlSessionClient.ts`（或节点页测速调度器）。
   - **改造要求**：按 `MAX_PROBE_NODES` **严格串行**切片分批调用 `client.probeNodes()`，每批完成即时增量刷新 UI；切换页面/分组或断开时通过 generation token 停止派发后续批次并丢弃在途晚到结果；在途未结束期间禁用所有分组测速按钮并优雅处理 `probe_busy`；节点延迟采用结构化状态（`ok(ms) | timeout | unsupported | error | unprobed`），确保 `unprobed`/`direct` 排序时绝不排在有效低延迟节点之前且不可测出站不被误测。

8. **ArkTS 单体页面模块化拆分、主题 Token 化与既有能力防回归**
   - **现状缺口**：`apps/harmony/entry/src/main/ets/pages/Index.ets`（2,140 行）集中耦合了连接状态机、四屏 UI、弹层、日志轮询与表单校验；同时 `onServiceEnded` 当前会清空 `logLines`，导致首页异常中断红条跳转「查看日志」为空。
   - **目标位置**：`apps/harmony/entry/src/main/ets/` 下新增 `ThemeTokens`（区分 `accentText` 与 `accentFill`）、状态控制器及独立页面/组件（`HomeTab.ets`、`NodesTab.ets`、`ProfilesTab.ets`、`SettingsTab.ets`、`LogsPage.ets`、`AboutPage.ets`、`AddProfileSheet.ets` 等）。
   - **改造要求**：严格保持 UI 仅依赖统一领域接口；完整保留 `CoreDescriptor` 12 项能力门禁与真机自动化测试依赖的关键 `.id(...)` 映射；`onServiceEnded` 仅重置 `logCursor = 0` 并保留退出前 `logLines`（追加脱敏中断记录）直至下次 `connectVpn()` 或手动清空。

9. **全局出口节点热切换（免重启 VPN）**
   - **现状缺口**：`SingBoxProfile.ts` 将 `clash_mode: 'global'` 的 `outbound` 静态绑定为启动时选中的单个 `hotGlobalTarget`；若配置含显式 `clash_mode` 规则不会生成内置全局规则；`experimental.cache_file`（`cache.db`）会在重连时覆盖 JSON `default`；`Index.ets` 的 `applyPolicyChange()` 当前在更换 `globalOutbound` 时走 `PolicySwitch` 重启 `:vpn`。
   - **目标位置**：`apps/harmony/vpn/SingBoxProfile.ts`、`apps/harmony/vpn/CoreSelection.ts`、`apps/harmony/vpn/ExtensionHost.ts`、`apps/harmony/entry/src/main/ets/pages/Index.ets`（及拆分后的策略与节点控制器）、`tests/session/derivation.test.cjs`。
   - **改造要求**：
     - 派生配置时仅在非显式 `clash_mode` 且 `globalSupported === true` 时注入防冲突的内部 `selector` 出站（如 `__pp_global__` 及去重后缀，成员严格为 `classes.globalCandidates`，不含 `direct`/`block`/`dns`，`default` 为当前 `hotGlobalTarget`），并通过 `ProfileRoutingCapabilities.globalSelectorTag` 将实际 tag 传给 UI（不支持或显式 `clash_mode` 时为空字符串）。
     - 连接建立（`Connected`）后若 `globalSelectorTag` 非空且存在目标 `globalOutbound`，主动调用一次 `selectNode(globalSelectorTag, target)` 以覆盖旧 `cache.db` 记忆；节点页过滤隐藏 `globalSelectorTag`（且空分组判定基于可见分组数），`replaySavedNodeSelections` 跳过该内部组。
     - `applyPolicyChange` 覆盖三路径：(a) 已在 `global` 仅换出口 -> `selectNode(globalSelectorTag, next)`；(b) 切到 `global` 且换出口 -> 先 `selectNode` 再 `setMode('global')`；(c) 无 `globalSelectorTag`（如显式 `clash_mode`）或遇到 `group_not_found`/`mode_not_found` -> 降级走 `PolicySwitch` 重启（并向用户说明）；无需改动 `pp-box-4` ABI，同步更新 `derivation.test.cjs` 与突变测试。

## 3. 分阶段实施切片（Implementation Slices）

- **Slice 1 — 基础能力与契约补齐（无大面积 UI 改写）**
  - 完成 `HarmonyTunnel.ets` / `ProfilePreparation.ts` / `UiFormat.ts` 的 `2203002 -> vpn_conflict` 与 `auth_denied` 映射。
  - 完成 `SessionPreferences` 向后兼容 UI 偏好字段（`themeMode`、`nodeProbeUrl`、`nodeLayout`、`nodeSortMode`）与 `EntryAbility` 冷启动前颜色模式同步。
  - 完成 `subscription-userinfo` 入口校验解析、`ProfileMeta` 兼容摘要字段（经 `ProfileCheck`/`ProfileValidation` 透传 `nodeCount`/`appScope`/`skippedNotes`）、`renameProfile`、`replaceLocalProfile` 与对应单测。
  - 完成 `SingBoxProfile` + `CoreSelection` 离线策略组解析、串行分批测速调度器与 `globalSelectorTag` 全局热切换派生及 `derivation.test.cjs` 更新。
- **Slice 2 — `Index.ets` 拆分骨架、ThemeTokens 与首页重构**
  - 抽离 HarmonyOS 7.0 `ThemeTokens`（含 `accentText` / `accentFill` 与 `resources/{base,dark}/element/color.json`）及页面状态控制器；接入 `vpnExtension.createVpnObserver().onAuthorizationResult`（含双向竞态与取消撤销）。
  - 重构 `HomeTab.ets`：完整落地 `UiFormat.ts` 门禁（`connecting` 可取消、`syncing` / `cleanup_failed` / `stop_timeout` / 未确认快照均可停止）、`auth_denied` / `vpn_conflict` 状态呈现、`TrafficSnapshot.available === false` 与未首采样时的 `—` 兜底（统一与 `UiFormat.ts` 的速率/流量单位约定）、`globalSupported === false` 与多代理歧义态处理、无策略组配置安全降级、全局出口热切换、点击「当前配置」原地弹出「切换配置」半模态（附底部「管理配置」入口）、空配置时居中引导卡片（原地「添加订阅链接」/「从本地文件导入」不跳 Tab）与配置待生效提醒。
- **Slice 3 — 节点页重构**
  - 落地 `NodesTab.ets`：默认采用无框双列色块卡片网格（浅蓝底 + 细描边选中态，在顶栏「排序与视图」半模态中切换单列列表）；分组头展开/收起保持统一结构（组名省略保护 + 数量胶囊 + 按组串行分批测速 + 折叠箭头），收起态在组名下方展示当前已选节点与延迟；顶栏支持搜索、排序与视图、全部展开/收起（空配置与无策略组态隐藏顶栏工具按钮）；省略 `Selector` 英文噪音，仅 `urltest` 标注 `自动` 并保持只读；支持结构化延迟排序与离线 `selector` 预选持久化。
- **Slice 4 — 配置页与添加配置重构**
  - 落地 `ProfilesTab.ets` 与 `AddProfileSheet.ets` / 编辑配置半模态：在添加与编辑链接处集成 `@kit.ArkUI` `PasteButton`（遵循 ADR 0009 不预填明文 URL 并在关闭后清空）、本地 `.json` 导入与重导、流量配额条（兼容 `total=0` 无限流量与无到期日；超额仅通过红色进度条与红色用量数字提示，右侧保留到期日期）、`url_unreadable` / `unreadable` 恢复入口、配置信息动态展示 `appScope` 与上次更新失败详情（卡片不常驻失败文案），以及全量运行态变更操作“断开并继续”确认流。
- **Slice 5 — 设置页、二级子页与真机全量验证**
  - 落地 `SettingsTab.ets`、`LogsPage.ets`、`AboutPage.ets` 及通知/DNS/测速地址/主题半模态：
    - 移除旧 `Index.ets` 中易在规则模式下误导用户的早期开发探针（`http.createHttp()` `baidu.com` 连通性自检）；设置页仅保留真正走代理链路的延迟测速地址（`nodeProbeUrl`，`validProbeUrl` 校验）。
    - `LogsPage` 聚焦内核日志（自动刷新开关 + 手动「刷新」+「清空」，`onPageHide` / 退出子页清理轮询定时器，并承接 `onServiceEnded` 保留的退出前日志）、一键复制脱敏诊断报告与折叠技术信息。
    - `SettingsTab` 通知弹窗按 4 态处理（`enabled`/`denied` -> `openSettings()`、`unknown` -> `requestEnable()`、`unavailable` -> 不可用提示），保留 `onPageShow` 权限刷新与启动对账；`AboutPage` 保留独立开源与非官方关联声明。
- **Slice 6（规划增量）— 活跃连接管理（查看实时连接、命中规则与手动断开）**
  - **定位**：紧随本轮 UI 改版（Slices 1–5）之后的独立内核 + UI 能力增量，不阻塞首轮 UI 重构落地，但作为正式规划项保留扩展接口。
  - **底层与契约改造**：
    - Go 桥接由 `pp-box-4` 扩展至 `pp-box-5`：基于 `sing-box` 内置连接追踪（Tracker）导出活跃连接分页快照查询与单条/全部连接关闭接口。
    - `modules/contract/CoreDescriptor.ts` 新增 `connections` 能力键并按统一能力门禁控制 UI 入口；`ControlProtocol.ts` / `ControlSessionClient.ts` 新增连接快照与关闭连接 RPC（入口校验列表条数与字符串长度上限，退后台或离开页面立即停止轮询并释放）。
  - **UI 落地**：新增「活跃连接」二级页面（由设置页或首页入口进入），展示目标域名/IP、命中规则、实际出站链、实时流量与持续时长，支持按域名搜索与手动断开单条/全部连接。

## 4. ArkUI (API 26) 原生组件映射与复现一致性约束

为避免 HTML 原型落入 ArkUI 时发生布局、样式或交互漂移，各核心界面元素固定映射如下：

| 原型组件 | ArkUI (API 26) 落地实现 | 防走样与避坑约定 |
| --- | --- | --- |
| 令牌与深浅色 | `ThemeTokens.ets` + `resources/{base,dark}/element/color.json` | 令牌单一来源，禁止页面硬编码十六进制色值、圆角与散装间距 |
| 顶/底安全区 | 窗口 `avoidArea` / `expandSafeArea` | 禁止写死顶部状态栏或底部导航条高度 |
| 二级子页（运行日志/关于/活跃连接） | `Navigation` + `NavDestination` | 复用原生侧滑返回手势与转场，不手写自定义遮罩页 |
| 半模态面板 | `bindSheet`（`title` + `showClose: true` + `dragBar: true` + `detents: [SheetSize.FIT_CONTENT]`） | 使用系统自带拖拽条与关闭键，不重复绘制第二套标题栏 |
| 居中确认框 | `AlertDialog` / `CustomDialog` | 统一高风险操作确认样式 |
| 剪贴板粘贴 | 独立 `PasteButton({ icon: LINES, text: PASTE, buttonType: Capsule })` | 与 `TextInput` 同排并列于外侧，实底高对比且 `>= 44vp`，严禁透明背景或塞入输入框裁切区域（避免 `Error code 2`） |
| 双列节点卡片 | `List` + `ListItemGroup` + `LazyForEach` 渲染双列 `Row`（`layoutWeight(1)` + `space: 8`） | 严禁在 `List`/`Scroll` 内嵌套可滚动 `Grid`，避免嵌套滚动与高度错乱 |
| 分流分段控件 | 3 项胶囊 `Row` + `animateTo` | 精确控制 `globalSupported === false` 禁用态 |
| 图标 / 分割线 / 数字 | `SymbolGlyph`（`$r('sys.symbol.*')`）、`Divider().strokeWidth('1px')`、`Text.fontFeature("'tnum' 1")` | 全应用统一系统图标（禁用 emoji/字符符号），横向行值显式加 `layoutWeight(1)` + `maxLines(1)` + `Ellipsis` |

## 5. 验证门禁与交付标准

每个切片完成后必须通过以下验证，全部以 `PASS` / `FAIL` / `NOT RUN` 如实记录：

1. **宿主机自动化测试**：TypeScript 契约/状态机/配置存储/派生单元测试与变异测试全量通过（含 `SessionPreferences` 旧版兼容、`UiFormat` 门禁、`derivation.test.cjs` 与 `manager.test.cjs`）；`python3 scripts/check.py` 通过。
2. **正式构建与签名校验**：HarmonyOS 正式构建与手机端签名 HAP 构建通过。
3. **逐 Slice 真机视觉对照门禁**：Slice 2–5 每完成一个 UI 切片，在真机上通过截屏（浅色 + 深色 + `1.2x` 大字号 + 真实超长节点/组名）与 [单文件预览包](ui-prototype.html) 逐屏并排比对，间距、对齐、截断、对比度存在漂移时当场在当前切片内修齐。
4. **真机关键路径实测**：
   - 首次连接触发系统 VPN 授权弹窗：测试“允许”、“拒绝（展示 `auth_denied`）”、“授权期间点击 `取消连接`（晚到授权不再误启动）”。
   - 存在其他活跃 VPN 时触发 `2203002`：展示 `vpn_conflict` 与明确重试路径；`syncing` / 断连未确认态下停止按钮始终可用。
   - 深色模式（跟随系统 / 浅色 / 深色）冷启动无闪屏恢复、主按钮对比度与即时切换效果；大字号 `1.2x` 及超长节点名/超长 emoji 策略组名在双列卡片与单列列表下的防截断/防溢出表现。
   - `PasteButton` 一键粘贴订阅链接无 `Error code 2` 与额外系统权限拦截，编辑页不回显明文 URL。
   - 规则 / 全局 / 直连切换与全局出口热切换免重启（含 `cache.db` 覆盖与显式 `clash_mode` 降级）、大分组串行分批测速与 `probe_busy` 防护、运行态配置变更的断开确认与重连生效。
5. **文档同步**：重构各切片合入后，同步更新 [当前状态](../status.md)、[路线图](../roadmap.md) 及涉及契约变更时的 [系统架构](../architecture.md)，保持单一事实源。
