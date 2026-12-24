# ADR 0015：单包双内核，应用级选择与重启切换

- 日期：2026-12-17，2026-12-18 根据实验 D 修订
- 状态：accepted（应用级选择与进程边界）。具体装载方式、离线校验方案和第二实现的可行性待验证。
- 范围：取代 [ADR 0010](0010-sing-box-first-and-optional-clash.md) 中推迟 M4 和每包限一个内核的约束（含 [ADR 0006](0006-baseline-and-m1-scope.md) 第 3 项引用的旧排期），以及 [ADR 0001](0001-platform-and-core-boundary.md) 和 [ADR 0002](0002-config-compatibility.md) 中与之冲突的编译隔离要求。保留 [ADR 0003](0003-clash-family-compatibility.md) 的逐实现兼容性验证。现有 sing-box 版本可继续维护。

## 问题

用户需要在同一应用中管理不同家族的配置。现有工程在编译时绑定内核，公共桥还供 UI 查询内核信息和校验配置。如果直接把两套实现链接到公共桥，进程可能在选择配置前就载入两个运行时。

## 决定

1. 一个 HAP 内置固定版本的 sing-box 和一个经过验证的 Clash 实现。优先评估 mihomo。家族名不能替代具体实现 ID。禁止从订阅、配置路径或网络加载可执行库。
2. 内核按应用选择。运行期间不因导入、选择或刷新配置而切换实现。同一进程首次尝试装载前绑定一个实现，直到进程退出，包括装载失败的情况。UI 与 VPN Extension 若都加载内核，必须使用同一选择。公共入口不得提前载入两个运行时。
3. 换核需要重启应用。先结束现有会话并确认旧 VPN Extension 进程退出，再请求系统重启。新 UI 进程确认可安全装载后才启用目标实现。断链、Ability 销毁、固定延时和 IPC 代次变化均不能单独证明进程退出。无法确认时停止切换，保留可恢复的原选择和配置，准确呈现实际状态。
4. 允许 UI 进程按上述约束装载当前内核。优先验证导入和更新时的本地完整校验。仅通过语法检查的候选不得覆盖有效配置。内核校验能否安全用于正式应用，取决于副作用、资源占用和失败恢复证据。
5. 遵循[平台 VPN 服务生命周期](../architecture.md)，不额外保活。UI 重建时按 [ADR 0004](0004-ipc-and-platform-baseline.md) 核验已有会话。重建本身不授权启动 VPN。

## 取舍与证据

[A](../evidence/2026-12-17-dual-core-load.md)验证受控装载，[B](../evidence/2026-12-17-dual-core-exit.md)说明如何观察进程退出。[C](../evidence/2026-12-17-dual-core-offline.md)未找到双端通用的独立校验进程。[D](../evidence/2026-12-18-dual-core-restart.md)在两台设备上验证有序释放、应用重启和换核，修订了此前禁止 UI 装载内核的约束。

接受换核时应用重启和连接中断的代价，避免在同一进程中卸载或替换 Go 运行时。华为 [restartApp](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-inner-application-applicationcontext) 有获焦、主线程和限频约束，不能依赖 onDestroy 完成清理。正式应用还须验证失败、取消和异常终止的恢复行为。

配置列表的呈现、偏好与存储布局、切换后的连接策略、具体 IPC 和装载实现均留待后续评审。实验 D 未证明 mihomo 完整校验或真实转发可用。
