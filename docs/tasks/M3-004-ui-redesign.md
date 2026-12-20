# M3-004：HarmonyOS 7.0 消费者级 UI 改版与底层契约补齐

- 状态：done
- 负责人：客户端与应用开发负责人
- 依赖：[M3-002](M3-002-mobile-ui.md)、[M3-003](M3-003-routing-dns.md)、[M3-001](M3-001-profile-subscription.md) 已交付的订阅能力
- 关联：[UI 改版与代码补齐计划](../design/ui-redesign-plan.md)、[模块化原型](../design/prototype/index.html)、[单文件预览包](../design/ui-prototype.html)、[系统架构](../architecture.md)、[ADR 0006](../decisions/0006-baseline-and-m1-scope.md)、[ADR 0009](../decisions/0009-profile-storage-and-secrets.md)

## 目标与范围

依据 [UI 改版与代码补齐计划](../design/ui-redesign-plan.md)，按第 1 ~ 5 阶段将改版前 2,140 行的单体页面 `apps/harmony/entry/src/main/ets/pages/Index.ets` 重构为面向普通手机用户的 HarmonyOS 7.0 原生四标签界面，并补齐审计发现的底层能力与契约：

- 第 1 阶段：打通 `2203002 -> vpn_conflict` / `auth_denied` 映射；`SessionPreferences` 向后兼容持久化 UI 偏好与 `EntryAbility` 冷启动配色同步；`subscription-userinfo` 入口校验解析、`ProfileMeta` 摘要字段（经 `ProfileCheck` / `ProfileValidation` 零内核耦合透传）、`renameProfile` / `replaceLocalProfile`；`SingBoxProfile` / `CoreSelection` 离线策略组解析、串行分批测速与 `globalSelectorTag` 全局热切换派生。
- 第 2 ~ 5 阶段：按 `ThemeTokens`、`HomeTab`、`NodesTab`、`ProfilesTab`、`SettingsTab` / `LogsPage` / `AboutPage` 模块化拆分并逐阶段真机截屏核验。

非目标：第 6 阶段「活跃连接管理（`pp-box-5`）」、Clash 内核扩展与商店发布打包不在本任务首轮交付范围内。

## 验收

- [x] 第 1 阶段全部底层契约与适配能力通过宿主机单测与变异测试（`scripts/ci.py` 严格模式 `PASS`）。
- [x] 第 2 ~ 5 阶段 ArkUI 拆分完成，正式构建与签名 HAP 构建 `PASS`。
- [x] 复核已交付界面的浅深色、长名称、冷启动、热切换、安全粘贴及日志路径。原型替换后的覆盖边界见[收尾](#阻塞与下一步)。

“代码已写完”“脚本没有报错”不替代实际行为。

## 证据

| 验收项 | 命令或操作 | 结果 | 证据 |
| --- | --- | --- | --- |
| 设计定稿与文档校验 | `python3 scripts/check.py` | `PASS` | [UI 改版与代码补齐计划](../design/ui-redesign-plan.md) |
| 第 1 阶段宿主机严格 CI | `PP_CI_STRICT=1 python3 scripts/ci.py` | `PASS` | 10/10 宿主机检查通过，0 NOT RUN |
| 第 1 阶段会话变异测试 | `python3 tests/session/run_mutations.py` | `PASS` | 91/91 变异体被拦截 |
| 第 1 阶段配置变异测试 | `python3 tests/profile/run_mutations.py` | `PASS` | 17/17 变异体被拦截 |
| 第 1 阶段 HarmonyOS HAP 编译检查 | `devecocli build --modules entry --build-mode debug` | `PASS` | `BUILD SUCCESSFUL in 7 s 639 ms`（0 ArkTS 错误） |
| 第 2 阶段 HarmonyOS HAP 编译检查 | `devecocli build --modules entry --build-mode debug` | `PASS` | `BUILD SUCCESSFUL in 3 s 331 ms`（0 ArkTS 错误） |
| 第 2 阶段宿主机严格 CI | `PP_CI_STRICT=1 python3 scripts/ci.py` | `PASS` | 10/10 宿主机检查通过，0 NOT RUN |
| 第 2 阶段真机视觉、热切换与交互实测 | 首页布局、授权、零重启热切换与断连 | `PASS` | `:vpn` PID `65464` 在规则↔全局↔直连与全局切节点全程不变；0 崩溃 |
| 第 3 阶段 HarmonyOS HAP 编译检查 | `devecocli build --modules entry --build-mode debug` | `PASS` | `BUILD SUCCESSFUL in 2 s 650 ms`（0 ArkTS 错误） |
| 第 3 阶段宿主机严格 CI | `PP_CI_STRICT=1 python3 scripts/ci.py` | `PASS` | 10/10 宿主机检查通过，0 NOT RUN |
| 第 3 阶段真机视觉与交互实测 | 双列/单列切换、搜索、串行测速与离线预选 | `PASS` | 全部核心功能实测通过；`urltest` 自动标签在后续含 `urltest` 配置下补测，0 崩溃 |
| 第 4 阶段 HarmonyOS HAP 编译检查 | `devecocli build --modules entry --build-mode debug` | `PASS` | `BUILD SUCCESSFUL in 2 s 863 ms`（0 ArkTS 错误） |
| 第 4 阶段宿主机严格 CI | `PP_CI_STRICT=1 python3 scripts/ci.py` | `PASS` | 10/10 宿主机检查通过，0 NOT RUN |
| 第 4 阶段真机视觉与交互实测 | 配置页、`AddProfileSheet`/`EditProfileSheet` `PasteButton` 与断开确认 | `PASS` | `ProfilesTab`、`PasteButton`（`44vp` 无裁切）、ADR 0009 留空编辑、运行态断开确认与 clean disconnect `PASS`，0 崩溃 |
| 第 5 阶段 HarmonyOS HAP 编译检查 | `devecocli build --modules entry --build-mode debug` | `PASS` | `BUILD SUCCESSFUL in 2 s 288 ms`（0 ArkTS 错误） |
| 第 5 阶段宿主机严格 CI | `PP_CI_STRICT=1 python3 scripts/ci.py` | `PASS` | 10/10 宿主机检查通过，0 NOT RUN |
| 第 5 阶段真机全量验证（浅色/深色） | 设置页、半模态、日志/关于二级页、深色即时切换与冷启动、实时内核日志 | `PASS` | 浅/深色全屏、冷启动 `#000000` 持久化、测速地址校验、实时日志拉取与清理（`:vpn` = 0、`vpn-tun` 缺席）均 `PASS`，0 崩溃 |
| 大字号与 `urltest` 专项补测 | `1.2x` 系统大字号真机截屏、含 `urltest` 配置只读标签验证 | `NOT RUN` | 旧原型范围，见[收尾](#阻塞与下一步) |

审查：设计定稿与改版计划已经独立技术与 UX 复核（P1/P2/P3 全量修复）；提交 `9ae937c`（`origin/main..HEAD` 全量改动）已经独立技术复核 `PASS`（0 阻断项；2 项非阻断后续加固：1. `Index.ets` `applyPolicyChange` 在 `await validatePolicyChange` 前补充重入锁；2. `1.2x` 系统大字号与含 `urltest` 配置只读标签真机补测，均顺延至合入后的 UI 打磨轮统一处理）。

### 第 6 阶段连接管理增量

| 验收项 | 结果 | 观察 |
| --- | --- | --- |
| 固定版本内核与签名 HAP | PASS | 从缓存和干净源码构建的内核 SHA-256 相同，完整打包校验通过，手机和平板覆盖安装成功 |
| 宿主机验证与接口复核 | PASS | 严格 CI 10/10，独立复核后修复在途读取与断开操作交错时遗漏刷新的问题 |
| 平板按 ID 单断 | PASS | 浏览器建立两条独立 TCP 测试流，断开第一条后详情变为已关闭，第二条继续出现在活跃分类，服务端持续写入超过 30 秒 |
| 平板空列表轮询与详情排版 | PASS | 连续六次布局树采样均显示空态。移除嵌套滚动后，活跃详情按钮距弹层底部 20 vp，关闭后弹层随内容收短 |
| 全断与清空历史、手机交互回归 | NOT RUN | 本轮真机交互覆盖平板单断、列表、详情与空态 |

## 阻塞与下一步

- 阻塞：无。
- 不重做已被 [M3-005](M3-005-adaptive-ui.md) 替换的旧版逐页截图。[节点宽度对照](../evidence/2026-12-16-m3-005-nodes.md)使用注入字号，[V02](../evidence/2026-12-17-pre-release-audit.md#api-26-模拟器)使用模拟器。两者均不能替代真机系统字号。旧原型已退出交付范围，真机 1.2 倍字号和测速组标签截图仍为 NOT RUN。当前改版有[双端交互记录](../evidence/2026-12-20-q1-device.md)，改动节点布局或标签时再按差异选测。
- [双端连接样例](../evidence/2026-12-16-m3-005-settings.md#隔离样例复验)已覆盖详情状态变化和取消全断。实际全断与清空历史 NOT RUN，属于后续连接管理增量，不影响首轮界面验收。
