# M4-001 C · 普通应用离线校验子进程

| 字段 | 内容 |
| --- | --- |
| 任务 | [M4-001](../tasks/M4-001-dual-core-feasibility.md) |
| 问题 | 手机和平板能否通过标准子进程接口在 UI 和 VPN Extension 外独立执行完整校验？ |
| 对象 | `1f6ce54` 叠加 [offline](../../spikes/dual-core/offline/) 工作区源码。该目录执行 `shasum -a 256 Index.ets check.cpp overlay.py \| shasum -a 256` 得到 `714cedcdb7bf36f6ca132bec5aa660044a23b9788c78d194e234ffa8fbf15c3d` |
| 产物 | 签名调试 HAP SHA-256 `dc5a66817c768066e9b2f2c1def1cf1b1023d4ec4c9c7998fd551560b891f3a6`。沿用 A 的两份固定库，签名包内无申请权限和 Extension 声明 |
| 环境 | [A 的两台 API 26 真机及 SDK 版本](2026-12-17-dual-core-load.md)，无线 HDC，独立调试签名包，未创建 VPN 或发起网络测试 |
| 方法 | [构建与复现](../../spikes/dual-core/README.md#c--离线校验子进程)。HDC 仅启动 UI 和观察，UI 调用 childProcessManager 查询能力并请求启动 Native 子进程。子进程以应用缓存目录为工作目录，使用内置常量，无外部配置输入 |

## 观察

| 验证项 | 观察 | 结果 |
| --- | --- | --- |
| 构建与包检查 | 两套库摘要和依赖符合 A 的约束。ArkTS 对 startNativeChildProcess 报告手机不可用警告 | PASS |
| 手机启动独立校验进程 | 安装后首次未取得日志。随后两次冷启动均为 native=false、ark=false。实际调用 startNativeChildProcess 两次均返回 801，无子进程 PID，UI 前后映射为 0 | FAIL |
| 平板启动和回收 | 两次 native=true、ark=true。UI 与子进程 PID 分别为 56245/56544、56540/57260。两次启动前后 UI 映射均为 0，子进程从 0 变为 1，仅加载 sing-box。两次后续进程检查均只剩 UI | PASS |
| 平板完整校验正反例 | 两个子进程分别调用同一 [PpBoxCheckConfig](https://github.com/shpirt/proxypane/blob/1f6ce540ff48cb01a65b06ae949847afd82c2215/spikes/sing-box/box_session.go.fixture) 三次。direct 出站返回 0，合法 JSON 但未知出站类型返回 -1，再次 direct 返回 0。执行路径包括构造与关闭，未启动转发 | PASS |
| 其余项 | 手机校验、未授权新安装、并发配额、真实在线会话交叉导入、mihomo 完整校验、网络和监听观测、私有引用与结果绑定、替换和迟到响应、超时清理、订阅回滚 | NOT RUN |

## 结论与限制

华为 [childProcessManager](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-app-ability-childprocessmanager) 的 startNativeChildProcess 设备差异说明列出 Tablet 和 PC/2in1，其他设备返回 801。此次通过 DevEco CLI 本地文档及 SDK 声明确认。手机错误发生在平台创建子进程阶段，尚未执行内核校验。手机的 Ark 子进程能力查询也返回 false，未实际调用 Ark 子进程启动接口。

按任务约定在首个可复现阻断处停止。标准子进程方案无法作为手机和平板共用的校验路径。保留当前产品的 sing-box 校验，暂缓正式迁移。该观察不能排除其他受支持的隔离方式。不得将仅通过语法检查的候选直接替换有效配置。若改为首次启动才完整校验，须先决策候选状态、失败回滚和现有在线会话的处理。

## 补测一 · 无需 VPN 授权的 Extension

评估标准为普通三方手机应用能在用户导入配置时自行触发、无需 VPN 授权、与 UI 和在线内核隔离、任务结束后可回收。通过 DevEco CLI 核对以下华为 API 26 文档。

| 候选 | 与目标的差距 |
| --- | --- |
| [ServiceExtensionAbility](https://developer.huawei.com/consumer/cn/doc/harmonyos-faqs/faqs-background-tasks-1) 和 [AppServiceExtensionAbility](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/app-service-extension-ability) | 前者不能由普通三方应用作为自有后台服务实现。后者限 2in1，且需企业应用 ACL |
| [ModularObjectExtensionAbility](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/modular-object-extension-development) | API 26 的模块化对象服务仅支持 PC/2in1 |
| [EmbeddedUIExtensionAbility](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/embeddeduiextensionability) 与[独立进程配置](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/isolation-process-development-guideline) | 嵌入式组件和静态、动态、模块独立进程配置的设备范围均不含手机。静态 process 字段也不适用于 VPN |
| [UIExtensionAbility](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-app-ability-uiextensionability) | 不允许直接继承，具体派生类依赖相应宿主和业务场景。分享入口无法覆盖本应用内导入及订阅刷新 |
| [WorkSchedulerExtensionAbility](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/work-scheduler) | 确有独立进程，适用于可延迟的任务。系统决定执行时机，无法保证前台导入即时返回。用于延迟刷新时的内核绑定与进程回收尚未验证 |

在上述公开接口中未找到符合全部条件的通用校验进程。受设备范围或专用业务约束的组件未做越界用途试验。

## 补测二 · 同包两个 VPN Extension

[进程模型概述](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/process-model-overview)说明同包同类型 Extension 共享一个扩展进程，所列进程例外不含 VPN。[连接 VPN](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/net-vpnextension)描述已有连接时再次启动受限。[VPN API](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-net-vpnextension) 的多 VPN 标识用于网络配置，不能证明不同组件会被分配到不同进程。分别检查组件创建、进程身份和隧道状态。

- 对象为 `1f6ce54` 加 [two-vpn](../../spikes/dual-core/two-vpn/) 工作区文件。该目录执行 `shasum -a 256 *.ets overlay.py | shasum -a 256` 得到 `795d923bb19cd383a32f66775a404aed497f7e89bed6e5bc1d9eb9d722058b63`。独立调试签名 HAP SHA-256 为 `4e04e393c9947e57dfe2472dde00f63a99350786b34eded99e9dcf504ba923b9`。
- 沿用本记录设备与工具链。两端覆盖安装成功，运行对照只在已授权且无活动 VPN 的手机执行。平板保留原连接。[复现步骤](../../spikes/dual-core/README.md#c--同包两个-vpn-extension)。
- 只用第一个组件创建测试 TUN，第二个组件只记录自身 PID 和生命周期。两者均不加载代理内核。每轮均等到探针 VPN Extension 进程退出并确认隧道不存在后再进行下一轮。

| 项目 | 观察 | 结果 |
| --- | --- | --- |
| 两个声明和第二组件单独启动 | 签名包包含两个不同名、未导出的 vpn 声明。单独启动 SecondVpnAbility 收到 onCreate，PID 11932，未建隧道 | PASS |
| 两个空闲组件获得不同进程 | 第一个和第二个组件的 onCreate 均在 PID 12237，第二个创建后第一个仍然存活 | FAIL |
| 已建 TUN 时启动第二组件 | 首组件 21:06:57.095 创建隧道，第二次启动 21:06:58.683 返回成功，21:06:58.700 第二组件收到 onCreate。调用前后采样 vpn-tun 均为 UP | PASS |
| 已建 TUN 时获得独立校验进程 | 两个组件的 onCreate 均在 PID 12589。首组件 21:07:03.990 完成 destroy，随后两组件分别自停。最终探针扩展进程和隧道均消失 | FAIL |
| 平板运行对照、第二条 TUN、转发连续性、未授权首次启动 | 未执行 | NOT RUN |

结论限于所测版本。第二个组件启动成功与系统允许两条 VPN 连接是不同问题。即使系统允许两个组件同时存活，进程内核绑定依然共享。禁止通过第二个组件在同一进程装载另一内核。
