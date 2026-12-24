# ADR 0001：原生平台与内核分离

- 日期：2026-09-22
- 状态：平台分层继续 accepted；仅 Go/mihomo 的范围假设已由 [ADR 0003](0003-clash-family-compatibility.md) 替代。编译隔离要求由 [ADR 0015](0015-dual-core-process-isolation.md) 替代
- 初始范围：HarmonyOS 6+、sing-box/mihomo 兼容、编译期选择；[平台研究](../research/platform-feasibility.md)、[内核研究](../research/core-feasibility.md)

下文保留初期选择理由。正式应用的支持范围见[状态页](../status.md)。配置家族与实现的关系见 [ADR 0003](0003-clash-family-compatibility.md)，单包双内核的目标与进程约束见 [ADR 0015](0015-dual-core-process-isolation.md)。API 基线见 [ADR 0006](0006-baseline-and-m1-scope.md)。

选择原生 ArkTS/ArkUI 应用与 VPN Extension 承担系统授权、TUN 和生命周期，公共 CoreAdapter 隔离 Go 内核，Native 桥接只暴露受控接口。先实现 sing-box adapter，再用 mihomo adapter 验证抽象是否足够。

未选择以 Android VpnService/APK 作为运行基础。未把 Clash REST 控制 API 作为统一内部接口：它不能统一 fd、授权、出站 socket 保护与系统生命周期。未选择运行时双内核加载：会引入两个 Go runtime、资源竞争、体积与升级语义，并超出首版范围。

允许 provider 内有上游特有实现，禁止把差异分支散入 UI。平台掌握 VPN 资源，协调器掌握会话；桥接契约明确内存、线程、超时、fd 与回调释放责任。

成本是维护两个 adapter、原生 ABI 与版本固定。若 M1 无法证明 Go 在目标机可靠运行，记录失败证据，评估可维护的移植或上游支持；不得用桌面编译成功关闭该风险。当前结构见 [架构](../architecture.md)，本 ADR 保留选择理由。
