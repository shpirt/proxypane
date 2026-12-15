# M3-009 应用国际化与文案解耦

- 状态：in_progress
- 负责人：应用维护者
- 依赖：[M3-008](M3-008-log-improvements.md)

## 目标与范围

支持简体中文、繁体中文和英语。应用默认跟随系统，允许手动选择并保存，未匹配时使用英语。诊断包使用英语，保留内核日志和用户数据原文。

## 验收

- [x] 主机验证语言选择、资源一致性、状态判断和诊断包。
- [x] 构建 HarmonyOS 应用。
- [x] [手机和平板验证](../evidence/2026-12-15-m3-009.md)覆盖应用语言切换、手机通知和连接状态、双端按钮布局。
- [ ] 复核前后台及表单编辑期间系统语言变化、平板连接中切换和冷启动矩阵。
- [ ] 独立复核接口及消费者。

## 证据

- `python3 scripts/ci.py --with-mutations` 严格主机检查 12/12，配置与会话突变 10/10、34/34 被拒绝，`PASS`。另在隔离副本把繁中通知占位符从第一个参数改为第三个，资源测试按预期拒绝。
- [资源与语言选择](../../tests/session/localization.test.cjs)、[错误刷新](../../tests/session/ui_controllers.test.cjs)、[通知去重](../../tests/session/notification.test.cjs)、[英文诊断包](../../tests/session/diagnostic_export.test.cjs)均纳入会话套件。
- 按[构建流程](../workflow.md#检查与证据)构建 sing-box HAP 并检查内核与 SPDX 清单，`PASS`。源码 `9359779` 的未签名 HAP SHA-256 为 `90e754d79c83caa103786947d1a51e3f635f94b3dbdc1430af5be1d61e2de852`。
