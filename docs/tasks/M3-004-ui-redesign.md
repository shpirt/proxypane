# M3-004：HarmonyOS 7.0 消费者级 UI 改版与底层契约补齐

- 状态：in_progress（设计定稿与计划完成，进入第 1 阶段底层打底）
- 负责人：客户端与应用开发负责人
- 依赖：`M3-002`（done）、`M3-003`（done）、`M3-001`（in_progress）
- 关联：[UI 改版与代码补齐计划](../design/ui-redesign-plan.md)、[模块化原型](../design/prototype/index.html)、[单文件预览包](../design/ui-prototype.html)、[系统架构](../architecture.md)、[ADR 0006](../decisions/0006-baseline-and-m1-scope.md)、[ADR 0009](../decisions/0009-profile-storage-and-secrets.md)

## 目标与范围

依据 [UI 改版与代码补齐计划](../design/ui-redesign-plan.md)，按第 1 ~ 5 阶段将当前 2,140 行的单体页面 `apps/harmony/entry/src/main/ets/pages/Index.ets` 重构为面向普通手机用户的 HarmonyOS 7.0 原生四标签界面，并补齐审计发现的底层能力与契约：

- 第 1 阶段：打通 `2203002 -> vpn_conflict` / `auth_denied` 映射；`SessionPreferences` 向后兼容持久化 UI 偏好与 `EntryAbility` 冷启动配色同步；`subscription-userinfo` 入口校验解析、`ProfileMeta` 摘要字段（经 `ProfileCheck` / `ProfileValidation` 零内核耦合透传）、`renameProfile` / `replaceLocalProfile`；`SingBoxProfile` / `CoreSelection` 离线策略组解析、串行分批测速与 `globalSelectorTag` 全局热切换派生。
- 第 2 ~ 5 阶段：按 `ThemeTokens`、`HomeTab`、`NodesTab`、`ProfilesTab`、`SettingsTab` / `LogsPage` / `AboutPage` 模块化拆分并逐阶段真机截屏核验。

非目标：第 6 阶段「活跃连接管理（`pp-box-5`）」、Clash 内核扩展与商店发布打包不在本任务首轮交付范围内。

## 验收

- [ ] 第 1 阶段全部底层契约与适配能力通过宿主机单测与变异测试（`scripts/ci.py` 严格模式 `PASS`）。
- [ ] 第 2 ~ 5 阶段 ArkUI 拆分完成，正式构建与签名 HAP 构建 `PASS`。
- [ ] 逐阶段真机截屏对照定稿原型（浅色 / 深色 / `1.2x` 大字号 / 长名称）与关键路径实测 `PASS`。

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
| 第 4 ~ 5 阶段真机视觉与交互实测 | 逐阶段真机截屏与操作验证 | `NOT RUN` | 待第 4 阶段真机签包安装后实测 |

审查：设计定稿与改版计划已经独立技术与 UX 复核（P1/P2/P3 全量修复）；后续公共接口与生命周期改动按开发流程执行独立复核。

## 阻塞与下一步

- 阻塞：无。
- 下一步第一项动作：对第 4 阶段 `ProfilesTab` 与配置半模态进行真机视觉与交互实测（列表/配额条、`AddProfileSheet`/`EditProfileSheet` `PasteButton`、运行态断开确认）。
