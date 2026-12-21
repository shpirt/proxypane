# M3-014 · 状态管理 V2 迁移

- 状态：done
- 负责人：应用维护者
- 依赖：[连接刷新修复](M3-013-connection-refresh.md)
- 关联：[状态管理指南](../arkui-state-management.md)、[架构](../architecture.md)、[开发流程](../workflow.md)

## 交付与验收

正式应用、UI 自动化源集及注入脚本共同迁移。保留历史探针。不要改变 VPN 协议、内核、领域控制器或用户已保存的设置。每批检查受影响消费者、DevEco lint、相关 UI 行为和独立复核。

- [x] 建立开发规则，盘点循环渲染和共享对象。
- [x] [通用展示组件与回调](#通用组件验收)。
- [x] [连接、日志和进程日志](../evidence/2026-12-21-v2-monitoring.md)，复跑 C01、C02、日志滚动与筛选。
- [x] [配置、订阅和编辑草稿](../evidence/2026-12-21-v2-profiles.md)，核对复用行更新、取消后切换目标和首页选择。
- [x] [节点、分组和测速](../evidence/2026-12-21-v2-nodes.md)，核对换位后的选择及原行更新时的键盘焦点。
- [x] [设置与应用分流](../evidence/2026-12-21-v2-settings.md)，核对筛选换位、名单编辑、弹窗重开和偏好恢复。
- [x] [首页、会话与根页](../evidence/2026-12-22-v2-root.md)，核对流量、重连、冷启动和语言。
- [x] [测试注入与静态防回退](../evidence/2026-12-22-v2-storage.md)，检查旧存储迁移和双端回归。

## 通用组件验收

2026-12-21，基线 `cc7013c`，受检改动见 `19389f4`。17 个产品文件中的 18 个组件改用 V2，输入用 `@Param`，回调用 `@Event`，ToolbarAction 的悬停和按压状态用 `@Local`。父级仍持有选择与配置，重点检查首次显示后替换输入是否生效、事件是否回到正确目标。

API 26 手机模拟器，`sm`。用 `python3 tests/ui/build.py --fixture <场景>` 构建，再用 `python3 tests/ui/run.py build/ui/packages/<场景> --target <模拟器> --width sm` 为每个用例追加一次 `--case`。构建时使用基线上的工作区，提交后核对构建输入与包摘要。下表为 SHA-256 前 16 位。

| 场景 | 用例 | 应用包 | 测试包 | 结果 |
| --- | --- | --- | --- | --- |
| latency | H01、P01、N02、H02 | `7307416ef973e97c` | `b3b26bb8078b3826` | PASS |
| pages | S01、C02、N04 | `0ca15b858897415e` | `0e16c988d4f6a646` | PASS |

H01 在首页依次选择规则、全局、直连、规则，核对选中项与对应内容。随后通过首页弹窗从 A 切到 B，两份配置都有配额。ProfileQuotaSummary 从 654 B 变为 321 B，旧值消失。SegmentedControl 收到更新的选项后禁用直连，规则仍选中。P01 保留无配额与有配额之间的切换。两组前后 Home 检查与清理均 PASS。

### 手机补测与视觉复核

2026-12-21，在 `0f40db1` 核对构建输入后复用上表两组包。通用组件也用于应用分流、连接与日志，首轮 7 项未覆盖所有调用场景。按相同命令分组补测，5 组运行的前后 Home 检查与清理均 PASS。

- PASS 常规用例合计 16/16。latency 补测 N01、N03，pages 补测 A01、A01Capacity、A02、C01、L01Empty、L01Long、L02。
- PASS latency 的 V01 与 N01、N03 同组。复核规则切全局的 12 帧，等待期内部采样间隔 96–114 ms。连接开关、应用分流、当前配置三个区域相对首帧的灰度平均绝对差均为 0。
- pages 单独一组执行 V01Logs 和 V02。按[视觉验证流程](M3-011-ui-automation.md#t4-模拟器视觉验证)，交互和采集 PASS，执行器保留待审结果 NOT RUN。以下为采集后的逐图复核结论。
  - PASS V01Logs，14 帧中搜索框和级别栏位置稳定，键盘展开时遮住下方日志，收起后末行 120 可见，采样中未见回跳。
  - PASS V02，11 张图覆盖简中浅色、繁中深色与英文浅色 1.3 倍字号。三种语言的弹窗标题完整，操作按钮未重叠。英文首页卡片纵向排列，滚动后可读完整分流信息。横屏分流页改为双列，保留选中项与勾选标记。

### 验收边界

仅覆盖手机模拟器 `sm` 及 V02 的旋转场景。采样间隔内的单帧闪动无法排除。平板分栏和真机 NOT RUN。共享模型、存储与测试注入通道按后续批次迁移。

## 迁移边界

- 正式组件、共享展示模型和测试信号均使用 V2。旧偏好导入例外见[共享与持久化](../arkui-state-management.md#共享与持久化)。历史探针不变。
- 测试信号的注入端、读取端和清理逻辑使用同一对象。当前页面测试要求 V2 接口，历史复现使用对应版本的脚本，见[测试隔离](M3-011-ui-automation.md#测试数据与隔离)。
- 过渡期的 V1 父到 V2 子交互验证见[通用组件验收](#通用组件验收)。

## 依赖与风险

基线 `19a801a` 的 Index 持有七个共享模型。SessionPresentation 由首页和设置共同读取，HomeTraffic 只驱动首页流量。ProfileCatalog 跨首页、配置列表和表单，ProfileForms 跨列表和表单。基线的 NodesPresentation、SettingsPresentation、ConnectionsPresentation 分别由对应页面读取。迁移后节点页使用[快照、分组与 NodeDisplay](../evidence/2026-12-21-v2-nodes.md#状态和列表身份)。设置和节点页共享 [V2 设置模型](../evidence/2026-12-21-v2-settings.md#状态和列表身份)。[根页迁移后](../evidence/2026-12-22-v2-root.md#状态与所有权)直接替换 ProfileSnapshot，首页和配置页共同使用。

HarmonyOS 7.0 / API 26，2026-12-21 核对[组件内迁移](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/arkts-v1-v2-migration-inner-component/)、[混用边界](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/arkts-v1-v2-mixusage/)及[存储迁移](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/arkts-v1-v2-migration-application/)。

旧版持久化 `appLanguage`、`connectionStateFilter`。覆盖安装前选非默认值，升级后验证首次读取、修改、冷启动。普通包与隔离测试包分别取证。测试脚本依赖源码锚点并通过进程内存传信，须同步改动。

### 按批次核对的迁移点

- **弹窗回写。** 基线有 6 处 `bindSheet` 使用 `$$`，分布在 Index、ConnectionsDestination、ProcessLogPanel、SettingsTab、NodesTab、AppProxyPage。[连接与日志](../evidence/2026-12-21-v2-monitoring.md)、[节点和全局出口](../evidence/2026-12-21-v2-nodes.md#状态和列表身份)、[设置与分流](../evidence/2026-12-21-v2-settings.md#测试时序和对照)均已改为显式关闭回写。按[双向绑定与监听时机](../arkui-state-management.md#双向绑定与监听时机)复验关闭后重开。
- **监听顺序。** 基线的 8 处同步 `@Watch` 包括 LogsPage 的 4 处、ConnectionsPage 的 3 处及 ConnectionsDestination 的 1 处。[迁移时按副作用选择监听时机](../evidence/2026-12-21-v2-monitoring.md#状态与风险)。日志追加、键盘改变可用高度和筛选定位需分别验证贴底及用户上滚后的位置。连接页核对同帧数据替换、左滑收起及详情目标消失。
- **测试与存储。** `tests/ui/pages.py` 在临时工程中替换展示偏好模块。按[共享与持久化](../arkui-state-management.md#共享与持久化)包装原始值，覆盖连接失败。[名单容量、弹窗退出和输入控制器](../evidence/2026-12-21-v2-settings.md#状态和列表身份)改用 AppStorageV2，A02 检查退出后共享引用已清除。

## 循环渲染审查

主线基线 `19a801a`，正式 entry 源码中 50 个 V1 组件，25 处 ForEach、1 处 LazyForEach、1 处 Repeat。下表为静态审查，列出后续行为验证目标。未实测项 NOT RUN。

| 页面及循环数 | 身份和更新来源 | 需核对的动作 |
| --- | --- | --- |
| Index 1 | 语言作为重建边界 | [H03 核对切换和重建后的翻译](../evidence/2026-12-22-v2-root.md#首页回归)，另核对运行会话 |
| ProfilesTab、SwitchProfileSheet 各 1 | 基线仅前者按位置与 ID 取状态数组，[迁移后两处一致](../evidence/2026-12-21-v2-profiles.md#状态与风险) | 重命名、刷新、切换后目标仍为原 ID |
| GlobalExitSheet 1 | 键含位置、标签、选中态与延迟文本，类型另读 memberTypeMap | 迁移时验证标签唯一后用稳定标识，单独替换类型映射及测速，[检查类型、焦点和选择目标](../evidence/2026-12-21-v2-nodes.md#失败对照) |
| LogsPage 1 | LogListSource 依据序号和内容决定增删或重载 | 追加、裁剪、筛选及尾部跟随 |
| NodeSortSheet 2、ThemeModeSheet、LanguageSheet、DnsStrategySheet、ProbeUrlSheet 各 1 | 基线为固定选项加选中态，迁移后四个设置弹窗只用选项标识 | 修改后选中标记、草稿与实际保存值一致 |
| ConnectionsPage 1 | ID 加当前记录索引 | [连续快照回归](../evidence/2026-12-21-connection-refresh.md) |
| ProcessLogPanel 4 | 事件、近期和历史分组依赖默认键，能力以能力名标识 | 展开历史、同组追加及切换状态，检查重复和错行 |
| SegmentedControl 1 | 键含标签，禁用态读当前数组，点击回传位置 | 计数变化时选中位置和回调一致 |
| AboutPage 1 | 静态项目以标题标识 | 切换语言后逐项核对 title 和 desc，无旧译文残留 |
| AppCatalogPickerPage 2 | 分类名与包名标识，[行号由当前筛选结果派生](../evidence/2026-12-21-v2-settings.md#状态和列表身份) | 过滤使同包名换位，再清空筛选，核对 `catalog-app-${index}`、勾选和回调对应当前项 |
| NodesTab 5 | 网格行、单元、占位、列表成员与组；组按索引重新读状态，列表成员键含序列化内容 | [检查测速重排、同 ID 替换、列表网格切换与选中目标](../evidence/2026-12-21-v2-nodes.md#模拟器) |
| AppProxyPage 2 | 两个分支均按位置与包名标识 | 删除首项、搜索及恢复后核对名单 |

## 证据

指南与静态清点覆盖上述 27 处循环。各批次验证结论见[交付与验收](#交付与验收)。
