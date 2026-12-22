# M3-016 · 系统日志出口与内核原文隔离

2026-12-23，业务代码 `bb25c9d`。检查范围见[任务](../tasks/M3-016-log-diagnostics.md)。以下命令从仓库根目录运行，工具链变量按[开发流程](../workflow.md#静态检查)设置。

| 检查 | 结果 | 观察 |
| --- | --- | --- |
| `PP_CI_STRICT=1 python3 scripts/ci.py` | PASS | 13/13。TypeScript lint 0 错误，15 条警告。模拟内核经真实适配器注入各级合成消息，主机 HiLog 替身拒绝除固定退出事件之外的调用。应用日志测试覆盖级别关闭、异常隔离、重复抑制、时钟回退和验证连接失败时保留原错误。 |
| `python3 -B scripts/ark_lint.py` | PASS | 0 错误。LogsPage 现有组件复用警告和缓存建议各一条。 |
| `python3 apps/harmony/build.py debug --core sing-box` | PASS | 未签名 HAP SHA-256 `548e12573b2beee3656590a2f01a0dfb6151c2d8b3c19149dc2c969781f46af6`。包内桥接保留 PPNative，没有旧内核镜像标签及实验标记。 |
| `python3 tests/ui/build.py --fixture pages` 后执行 `python3 tests/ui/run.py build/ui/packages/pages --target <PHONE_EMULATOR> --width sm --case L01Empty --case L01Long --case L02 --case L03` | PASS | API 26 手机模拟器，run-uquf8a8t。空列表、长列表、进程历史、筛选追加与前后首页守卫共 6 项。 |

## 平板合成标记

API 26 平板，独立包名及本机调试签名，HAP SHA-256 `d36ee22ea26f4143e9a137d851e6331e227dcbfbeb7743fdecdf1df8fc8c4190`。以 `5ff0933` 加首批工作区改动构建，早于最终节点及控制回调类型收紧，所测 HarmonyLog 与 Native 出口未变。仅在临时工程中执行以下注入。

1. 在注册 Native 会话接口时调用 LogFromCore，分别写入带唯一合成标记的 INFO、ERROR，读取前两条，向独立测试标签仅报告是否同时读到。
2. 在入口创建时用同一个固定事件连续发送八次 WARN，5.5 秒后再发一次。使用 debug 构建入口，安装前确认隔离包不存在。启动后按隔离包 PID 读取 HiLog。
3. PASS。内存环读到两条，HiLog 正向对照可见，内核原文及旧镜像标签均为 0 条。相同警告可见首条和窗口结束后的一条，后者报告省略 7 条。

## 限制

未连接真实 VPN。合成注入验证消息进入 Native 回调后的行为。非开发者模式、Release 设备、API 26 私有沙箱与真实网络性能 NOT RUN。主机替身不模拟系统隐私策略。内核等级、留存预算及导出范围未在首批改变。
