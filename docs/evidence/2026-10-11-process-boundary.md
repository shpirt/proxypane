# Extension 进程与 ArkTS 环境边界实验记录

| 字段 | 内容 |
| --- | --- |
| 任务 | [M2-002](../tasks/M2-002-session-coordinator.md)；[环境退出与在途保护的契约缺口](../research/platform-feasibility.md#m2-环境退出与在途保护的契约缺口) |
| 问题 | 停止 VPN 会话后立即再启动时，新 Extension 是新进程、旧进程中的新 ArkTS 环境，还是旧环境；停止时仍未结算的保护副本归谁；Native 环境退出清理钩子是否运行 |
| 对象 | 源码 `9a262a9`（探针在模块注册、环境清理钩子、Extension onCreate/onDestroy 记录 pid、环境序号与桥接快照）；签名 HAP `e20ef488…6ce6f1`；`libppsingbox.so` 为[可复现构建](2026-10-11-box-ownership.md#固定产物可复现性) `337d9750…` |
| 环境 | 手机 SGT-AL00，商业 HarmonyOS `7.0.0.109(SP6C00E105R3P3)` / API 26，Wi-Fi（IPv4），USB 连接；运行前确认无其它 VPN 接口 |
| 方法 | 套接字驱动 sing-box 会话（代理 + direct 出站，节点本地注入）。每种模式：启动 → HTTP 追踪 → UI 停止（控制通道 `stop` 后 `stopVpnExtensionAbility`）→ 3–4 秒内再次启动 → 追踪 → 停止。保护故障 `timeout`：ArkTS 不结算保护请求，停止时留下已交出的副本；`none` 为对照。hilog 按 pid 区分进程，`ps` 外部观察，系统 `appspawn` 日志给出进程退出码 |

原始日志、脚本、源码差异与 HAP 保存在 `private-evidence/2026-10-11-process-boundary/`。

## 观察

| 步骤 | 实际观察 | 结果 |
| --- | --- | --- |
| 快速再启动 | 两种模式共 4 个 Extension 实例，各为新 pid，模块注册序号均为 1，与上一实例间隔 3–4 秒；未出现进程或环境复用 | `PASS` |
| 停止后的进程 | 4/4：`onDestroy` 返回后 18–25 ms，系统记录 Extension 进程以退出码 0 结束；停止返回后的首次 `ps` 已无 Extension 进程 | `PASS` |
| 环境清理钩子 | 4 个 Extension 与 2 个 UI 进程的日志中均无清理钩子记录；UI 进程由 `aa force-stop` 结束 | 已观察：未见运行 |
| 未结算副本 | `timeout`：每个会话停止时桥接快照 `timeouts=2`、`dupsOpen=2`，代理与直连追踪失败（拨号未获保护即不外发）；随后进程结束。`none`：2 个保护请求 resolve，代理与直连 `200`，`dupsOpen=0` | `PASS` |
| 崩溃记录 | 运行前后应用 faultlog 无新增 | `PASS` |

## 结论与限制

- 结论：在本设备与本构建上，UI 发起的停止会结束 Extension 进程，ArkTS 环境随进程结束；立即再启动得到新进程与新环境。未结算的保护副本不在同一存活进程中被复用，而是随进程退出由系统回收。未观察到 Native 环境清理钩子运行，因此不能依赖该钩子关闭副本、join 线程或释放回调。
- 本证据不证明：系统界面或设置中关闭 VPN、另一 VPN 抢占、低内存回收、Extension 崩溃等其它结束途径；平板与其它系统构建；更短的再启动间隔与并发启停；进程退出前平台 `protect` 恰在途时的行为；清理钩子在其它退出途径中是否运行；Extension 自停后的退出时延（[控制通道 v2 实验](2026-10-11-control-v2.md)只以 5 秒间隔采样）。
- 设计影响：建议 M2-002 以“每个 Extension 进程最多承载一次会话”为边界。会话到达终态后 Extension 自行结束，不在同一进程内重启。Native 环境退出路径只做不依赖平台结算的处理：不关闭已交出的副本，并标记进程不可再启动会话。架构变更随该切片的独立复核一起落实。其余结束途径列入 M2-002 设备回归。见[契约缺口](../research/platform-feasibility.md#m2-环境退出与在途保护的契约缺口)。
