# ArkUI V2 状态与列表刷新

面向 HarmonyOS 7.0 / API 26，平台资料核验于 2026-12-21。改动前先写清谁持有状态、谁替换快照、界面读取哪个字段、事件最终操作哪个业务 ID。连接页的[真机对照](evidence/2026-12-21-connection-refresh.md)说明，计时、排序和行内容可以各自更新，看到其中一个变化不能证明另外两个正确。

## V2 选型与易错点

新增组件使用 `@ComponentV2`。按数据的生命周期和写入者选择状态。先看[官方装饰器总览](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/arkts-decorator-overview/)，以下为本项目使用约定。

| 场景 | 选择 | 常见错误与检查方法 |
| --- | --- | --- |
| 页面或行自己拥有的交互状态 | `@Local` | 只初始化一次的展开状态不会自动随业务 ID 重置。切换目标后检查上个目标的草稿是否泄漏 |
| 父级持续传入快照或选中值 | `@Param`，无合理默认值时配合 `@Require` | 默认空对象可能掩盖漏传。测试同 ID 新对象以及可选值从有到无 |
| 子组件请求父级修改状态 | `@Event` | 只传当前操作所需的 ID 或值。父级可能拒绝，失败后必须按确认状态恢复 |
| 只在创建时使用的输入 | `@Param @Once` | 禁止用在持续变化的连接、延迟、忙态或语言。编辑弹窗复用时需明确换目标的重置时机 |
| 多处读取同一个可变模型 | `@ObservedV2` 类与 `@Trace` 字段 | 类装饰器不自动覆盖所有属性。明确哪一层替换、哪一层原地修改，逐字段验证依赖 |
| 过滤、排序、计数、ID 索引 | `@Computed` 或直接读取 | 计算必须纯净。排序前复制输入，避免改动共享数组。普通时钟不会自己触发重算，显式传入采样时间 |
| 需要副作用的变化 | `@Monitor` | 指向确实变化的可观测属性。不能假定每次赋值都收到独立事件，也不能用它替代初始化或保证请求次序 |
| 跨多层的子树共享数据 | `@Provider` / `@Consumer` | 确认最近的同名提供者和缺失时行为。避免多个后代同时写同一会话状态，局部父子通信优先显式传参 |
| 进程内共享状态 | `AppStorageV2` | 约定唯一键、类型和创建者。不能据此推断 VPN 扩展已同步或冷启动后仍有数据。测试结束恢复初值 |
| 必须跨启动保留的展示偏好 | `PersistenceV2` 或项目已有的持久化服务 | 处理读写失败及非法枚举，验证非默认值重启后仍有效。不要持久化每轮连接快照或测试开关 |

### 双向绑定与监听时机

- [系统组件双向绑定](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/arkts-new-binding/)用可写状态，例如 `.bindSheet(this.showDetail!!, ...)`。在 API 26 的[技术信息弹窗复验](evidence/2026-12-21-v2-monitoring.md#失败对照)中，系统返回后再次打开失败。这些弹窗保留单向显示参数。按钮关闭与系统返回、下滑等交互统一把显示状态设为 false。在 `onWillDismiss` 中不再追加 `action.dismiss()`，避免对重开的弹层再发关闭请求。见[对照实验](evidence/2026-12-28-sheet-reopen.md)。
- 对直接确认关闭的半模态，设置 `onWillSpringBackWhenDismiss: skipSheetSpringBack`，避免下滑松手后先回弹再退场。需要拦截关闭的弹层应单独处理取消时的归位。
- [监听时序](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/arkts-new-syncmonitor/)会影响滚动和焦点。`@Monitor` 异步执行，同一轮多次修改可能合并。如果后续语句必须立即读到结果，优先在写入处显式处理，确需同步监听时评估 `@SyncMonitor`。同步回调也不能证明布局已完成，依赖几何位置的动作要等组件就绪。

### 弹层退场期间的再次打开

[半模态转场](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/arkts-sheet-page/)的显示开关、底层能收到点击、旧弹层完成清理是三个不同的时点。用户可能已能点击原入口，此时旧弹层的 `onDisappear` 还没执行。

- 显示期间忽略重复打开。退场中收到新请求，先校验页面、目标和操作权限。有效时直接更新内容和显示状态，不排队，不用固定延时。配置按 ID 重新查找，连接详情用最新记录核对分类与搜索条件，手动包名检查名单模式和忙碌状态。
- 接受重开后，配置表单清空旧输入并使旧草稿修订失效，测速地址从已保存值初始化，手动包名换用空行和新输入控制器。连续编辑保留草稿占用，避免挂起的语言切换重建界面。
- 旧 `onDisappear` 不能清理已重开的内容或抢回焦点。最终关闭时释放草稿占用、恢复焦点，连接列表按最新顺序查找目标行。配置组件卸载时解绑重开前的校验与清理回调。
- 业务代码不在 `onWillDisappear` 改写显示状态。[页面测试](../tests/ui/README.md)在该时点安排重开，检查同步接受请求和最终展示的内容。见[对照实验](evidence/2026-12-28-sheet-reopen.md)。

### 共享与持久化

[`AppStorageV2.connect`](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-References/js-apis-statemanagement/) 按类型和键获取共享对象。用有类型的类实例承载字符串和布尔字段，先约定唯一创建者。[`PersistenceV2.globalConnect`](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/arkts-new-persistencev2/) 还支持指定集合和 Date 等类型，按所选接口核对类型与存储范围。

两者都可能返回 `undefined`。用接口的 `defaultCreator` 创建首次使用的对象，连接失败应显式报告，不能用 `?? new Model()` 冒充已连接的共享实例。测试进程的控件引用随页面销毁释放，禁止写入持久化偏好。

从旧版升级时，按照[应用级迁移指南](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/arkts-v1-v2-migration-application/)导入原值。[展示偏好](../apps/harmony/entry/src/main/ets/control/DisplayPreferences.ets)只在未导入时读取两个旧键，校验后将语言、连接筛选与标记一起保存。后续读写只走 V2。普通对象由保存函数显式调用 `save`，页面在成功后更新 `@Local`。验证时先用旧包选择非默认值，覆盖安装后修改，再冷启动，防止每次启动都从旧值覆盖新选择。

`scripts/check.py` 扫描 `apps/harmony` 的 ArkTS、TS 和 `tests/ui` 的 ArkTS、TS、Python，拒绝 V1 状态装饰器、旧存储标记与 `$$this`。唯一例外是上面模块内固定的旧值读取函数。检查按源码文本匹配，包含注释和注入字符串，不能识别运行时拼接。历史探针不在范围内。

### 列表选型与传参

| 使用场景 | 选择及验证 |
| --- | --- |
| 少量固定选项 | `ForEach` 只用稳定的选项 ID 作键。固定顺序的[分段按钮](../apps/harmony/entry/src/main/ets/components/SegmentedControl.ets)按当前位置读取最新文案、无障碍文本和禁用状态，计数变化时保留按钮节点 |
| 要保留行身份的动态数组 | [`Repeat` 全量加载](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/arkts-new-rendering-control-repeat/)。按当前 ID 读取最新值，验证同键换对象 |
| 长列表首屏创建或内存开销明显 | 在支持的滚动容器中评估 `.virtualScroll()`。对比首屏、内存、滚动和复用后的局部状态，验证离屏回到屏内时没有沿用上一行的状态 |
| 已有按需取数和增量通知的数据源 | `LazyForEach`。验证监听释放、裁剪和重载，参见下方日志检查 |

依赖 `RepeatItem` 变化的 `@Builder` 或子组件应接收完整行对象，例如 `this.rowCard(row)`。拆成 `row.item` 和 `row.index` 按值传递会丢失更新依赖。在构建函数内读取所需属性以建立依赖。全量模式保留同键节点时可能只更新索引，仍需另读当前快照。

### 例子 · 连接快照如何刷新

```ts
@ObservedV2
class ConnectionRows {
  @Trace records: ConnectionRecord[] = [];

  @Computed
  get byId(): Map<string, ConnectionRecord> {
    const rows = new Map<string, ConnectionRecord>();
    this.records.forEach((record: ConnectionRecord) => {
      rows.set(record.id, record);
    });
    return rows;
  }
}
```

这个示例采用整批替换。控制器发布新数组，页面按 ID 读取 `byId`，行通过 `@Param` 接收记录，通过 `@Event` 发出断开请求。不要把 `byId` 再复制到第二份可写状态，或在普通记录对象上只修改 `downloadRate`。如果目标已不存在，撤销操作；如果目标仍活跃，普通上传和下载不影响断开资格。

**V2 仍需单独验证列表复用。** 状态依赖决定哪些表达式会更新，循环键决定哪些节点保留。迁移装饰器之后仍要复跑同键替换、重排和左滑用例。

## 从 React 经验迁移时容易遗漏的差异

| 容易带入的假设 | ArkUI 处理方法 | 验证动作 |
| --- | --- | --- |
| 父组件更新会重新执行所有子树 | 明确每个可变值的观测来源，在需要更新的节点读取它。普通字段和闭包不能替代依赖 | 只替换记录，保持时间不变，再单独推进时间 |
| 同 key 一定会收到新 props | 全量 Repeat 常规同键路径保留原 item。ForEach 生成函数也不能用来保证同 ID 的对象替换。用稳定 ID 读取当前可观测索引，或传递持续观测的模型 | 新对象同 ID 同位置，再用同 ID 换位，逐项比对文本、颜色和动作 |
| 可以把整个对象序列化为 key 强制更新 | 高频字段进入 key 会丢失滑动、焦点和局部状态。只有确需重置子树时才主动更换身份 | 左滑或输入期间推送多帧，检查焦点及操作目标 |
| 排序前的下标一直代表同一个对象 | 用 ID 定位记录。展示下标仅用于当前顺序。筛选数组的下标不能直接索引原数组 | 重排、删除前序项、删除目标，核实回调捕获的 ID |
| 在初始状态中复制输入后会一直同步 | V2 持续输入用 @Param，本地交互用 @Local，向上请求用 @Event。@Once 适合明确只取一次的值 | 父级替换值，取消编辑，重新打开并核对 |
| @Param 的只读限制能保护整个对象 | 传入对象可共享引用。编辑时创建独立草稿，保存后由所有者发布。不要靠修改嵌套字段通知父级 | 修改草稿后取消，核对父级和其他页面 |
| @ObservedV2 能自动观测任意深度 | 可变模型按字段使用 @Trace，普通 DTO 按整体替换。引用与内部字段是不同依赖 | 分别测对象替换、集合增删和元素属性变化 |
| @Monitor 相当于组件挂载和每轮 render 后的 effect | 初始加载显式初始化。派生值优先读取原状态或用 @Computed。监听只做需要副作用的同步，明确取消者 | 首次入页、快速切换、返回、迟到结果、循环写入 |
| 异步回调仍对应点击时的列表 | 执行前核对当前会话、ID 和可用态。用业务 ID 绑定目标，区分流量活动与管理操作互斥 | 连接自然关闭、移出快照、断开失败重试 |
| LazyForEach 会自动发现源数组变化 | 数据源维护监听注册和解除，区分追加、裁剪、重载，同一次 onDatasetChange 批量通知按变更前索引描述 | 同序号替换内容，裁剪前缀，追加时保持阅读位置 |

## 连接页示例

同一 ID 从 200 B 增至 600 B。排序读新数组，行若只读首次捕获的 `row.item` 仍可能显示 200 B。每个快照建立一次 ID 索引，行读取最新记录，详情和断开回调也核对 ID。左滑时暂缓已有行的重排，继续更新数据，关闭或消失时撤销操作。收起后恢复最新顺序。前序行删除仍可引起位置变化。

检查列表时同时覆盖同位置更新、换位、状态切换和删除。测试按目标可见状态推进，保留旧实现能触发的失败断言。不要用滚动离屏、切换页面或重新创建列表掩盖同一行的刷新问题。

## 提交前检查

- 列清输入、事件、可变对象、派生值、存储键和监听副作用。父子组件共享对象时，同批检查根页持有字段和所有消费者。历史迁移和验证范围见[迁移记录](tasks/M3-014-state-audit.md#迁移边界)。
- 检查普通包升级、首次读取和重启。测试注入可能绕过持久化，模拟器测试包无法单独证明旧数据可读。
- 保持领域控制器和 UI 的职责边界。测试替身只替换外部端口，检查注入锚点与正式包隔离。
- 以目标 API 的官方指南、SDK 声明和运行结果核对平台行为，区分静态审查与设备验证。
