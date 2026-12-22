# ProxyPane 日志开发指南

## 先选记录位置

| 需要回答的问题 | 写入位置 | 边界 |
| --- | --- | --- |
| 应用运行到了哪一步，哪个操作失败 | HiLog | 固定事件、枚举状态、数值错误码和聚合计数 |
| 上次会话怎样开始和结束 | [进程历史](architecture.md#进程日志) | 现有分组、轮转和清理规则，独立于系统日志开关 |
| 内核对某个请求做了什么 | [运行日志](architecture.md#诊断包) | 有界内存，原文敏感，复制或导出须经用户确认 |

所有构建均禁止向 HiLog、控制台及进程历史转发内核原文。不要依赖 private 标记消除泄露风险。应用不得记录配置、访问地址、节点、凭据、设备标识、用户输入、完整异常对象或任意外部错误字符串。网络和配置错误在入口转成已知错误码。内核输出路径由应用控制，保持忽略配置中的 log.output。参见 [ADR 0012](decisions/0012-kernel-logs.md)。

## 系统日志

| Domain | Tag | 范围 |
| --- | --- | --- |
| 0xD401 | PPApp | 应用、偏好与导出 |
| 0xD402 | PPControl | 控制通道、会话同步 |
| 0xD403 | PPProfile | 配置与节点 |
| 0xD404 | PPVpn | 扩展、隧道与网络变化 |
| 0xD405 | PPNative | Native 进程与资源异常 |

INFO 用于关键状态变化，WARN 用于可恢复的异常，ERROR 用于操作失败，DEBUG 仅用于必要的开发细节。不要逐包、逐连接或逐轮采样输出。相同异常短时间重复时按固定事件限频，不以错误文本作为键。级别检查仅控制 HiLog 分支。写日志失败不能改变业务返回值、延误停止或触发递归日志。

ArkTS 调用集中在[应用与 VPN 日志](../apps/harmony/vpn/HarmonyLog.ets)。配置存储 HAR 不依赖 VPN，通过[存储日志](../modules/profile-store/harmony/StoreLog.ets)在同一 PPProfile 域记录四类固定警告，每个事件独立限频。检查日志等级和写入日志都可能失败，不能中断临时文件删除、密钥会话清理或原始错误分类。

`python3 scripts/check.py` 扫描 `apps/harmony/` 和 `modules/` 下的 TS、ArkTS 源文件，在上述两个适配器之外拒绝常见的直接 HiLog 调用、旧模块引用和具名导入或转出。按源码文本检查，无法证明所有动态访问都被拦截。独立探针不在检查范围内。

新增调用时核对消息来源和频率。用合成敏感标记验证原文仅存在于授权路径。不要用缺少 ERROR 推断网络正常，也不要从进程回调单独推断崩溃原因。

2026-12-23 按 HarmonyOS 7.0 / API 26 核对华为[日志打印规范](https://developer.huawei.com/consumer/cn/doc/best-practices/bpta-stability-log-standard-hilog)、[HiLog 级别与沙箱](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-references/js-apis-hilog/)和 [Native 日志接口](https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/hilog-guidelines-ndk/)。[源码与实测对照](evidence/2026-12-23-hilog-sandbox.md#sdk-与开源实现对照)说明开发者模式、可调试属性和系统策略的影响。不要用签名种类或 Release 编译单独推断输出结果。OPEN 不能保证过滤 DEBUG，输出域不能承担隐私隔离，flush 返回也不保证异步队列已写完。

正式应用继续使用结构化进程历史和内核内存环。HiLog 仅辅助开发排查。不主动调低系统输出门槛，不接入私有沙箱、全进程回调或另一套常驻文件。即使没有一条系统日志，用户依然可以在应用内查看和导出。

## 内核日志等级

sing-box 1.14.7 的 `log/observable.go` 有单独的平台输出路径。上游可能已完成格式化，适配器在分配 C 字符串前按会话过滤。未指定等级用 INFO，显式值沿用上游解析，错误不降级。修改等级需重新创建会话。`log.disabled` 由上游空工厂处理。不得通过移除平台 Writer 来关闭日志，`box.New` 还用其决定是否启用连接统计、模式等能力。内存环和视图上限见[架构](architecture.md#诊断包)。
