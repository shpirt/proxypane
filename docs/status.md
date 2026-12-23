# 项目状态

## 当前能力与限制

ProxyPane 支持 HarmonyOS 手机和平板。正式应用只使用 sing-box，固定版本与 ABI 见[内核清单](../config/cores.json)。[双内核隔离](decisions/0015-dual-core-process-isolation.md)仍处于实验阶段，正式应用不支持切换内核。

[安装与首次连接](../README.md#安装与首次连接) · [架构](architecture.md) · [路线图](roadmap.md)

## 尚未关闭的任务

### 进行中

| 任务 | 剩余范围 |
| --- | --- |
| [M2-002 会话](tasks/M2-002-session-coordinator.md#限制与下一步) | 保护调用阻塞时的断开与资源释放 |
| [M3-016 日志与诊断](tasks/M3-016-log-diagnostics.md#证据与限制) | 真实 VPN 重载、断链或高负载下的诊断导出 |

### 等待条件

| 任务 | 阻塞条件 |
| --- | --- |
| [M2-001 工程基线](tasks/M2-001-project-baseline.md#阻塞与下一步) | 缺少功耗计量设备 |
| [M3-001 订阅](tasks/M3-001-profile-subscription.md#阻塞与下一步) | 订阅修订验证缺少可控 HTTPS 响应，配置守卫验证缺少隔离故障构建 |
| [M3-006 质量](tasks/M3-006-quality-audit.md#阻塞与下一步) | 缺少服务端计数及可观测的代理和目的端 |
| [M4-001 隔离实验](tasks/M4-001-dual-core-feasibility.md#恢复条件) | 第二内核的离线校验仍有资源与状态副作用 |
