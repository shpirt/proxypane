# 项目状态

更新日期：2026-09-22。当前阶段：**M0 立项完成，M1 平台验证进行中**。已建立章程、架构、路线图、研究依据、开发流程、首批任务及文档检查。M0 的结论和验证边界见 [立项验收](reviews/2026-09-22-inception-audit.md)。

产品范围以 [章程](project-charter.md) 为准；开发基线与 IPC 方案见 [ADR 0004](decisions/0004-ipc-and-platform-baseline.md)，阶段出口见 [路线图](roadmap.md)。

## 已验证与待验证

- 文档与 JSON 检查通过，立项需求、任务承接和失败出口已复核。命令与结果见立项验收。
- 官方资料与 SDK 声明已核验，适用版本、日期和限制见 [平台研究](research/platform-feasibility.md) 与 [内核研究](research/core-feasibility.md)。
- M1-001 最小 ArkTS/Node-API/C++ 工程已通过 API26 SDK 编译、调试签名及真机安装；正常调用、NaN/溢出拒绝和拒绝后恢复通过。通知及 VPN 声明和实验矩阵已整理，详见[任务记录](tasks/M1-001-vpn-spike.md)与[设备证据](evidence/2026-09-22-native-probes.md)。
- M1-002 固定 OHOS Go 1.26.7 候选已完成宿主 bootstrap、`openharmony/arm64` 最小 `c-shared` 编译和 Native 宿主接入；真机两轮标量/边界检查通过，见[任务记录](tasks/M1-002-native-core-spike.md)与设备证据。版本约束与来源边界见[内核研究](research/core-feasibility.md#ohos-go-来源与版本约束)。
- Go 库包内容与模式切换检查通过，打包漏库和 ELF 输入边界问题均已修正并独立复核。VPN Extension、TUN、sing-box 内核和真实代理流量未实现；线程/GC压力、回调、会话释放及网络实验仍为 `NOT RUN`。
- 已在 API26 / HarmonyOS 7.0.0 实体手机完成 Native 基准；系统完整版本与 ABI 见设备证据。调试签名配置与设备标识未写入仓库，后续开发环境须自行配置签名。
- IPC 传输/引导/鉴权、保护策略作用范围与有效期、进程终止及资源释放仍待真机验证。LocalSocket 和进程级保护是候选方案。
- 正式包名、项目许可证和公开渠道资格尚未确定；CI 仅有定义，尚无服务运行结果。后续实现与发布不得视为已通过。

## 当前任务与交接

M1-001 已取得基础签名装机与 Native 调用证据，M1-002 已取得 Go 库加载与标量调用证据。完整运行时和受控网络条件仍待验证，两个任务均未达到整体验收条件。设备上的探针进程已停止，安装保留。

| ID | 状态 | 下一步 |
| --- | --- | --- |
| [M1-001](tasks/M1-001-vpn-spike.md) | in_progress，Native 真机基准通过 | 加入 Extension、通知及 VPN 平台实验，取得 fd/protect 与生命周期证据 |
| [M1-002](tasks/M1-002-native-core-spike.md) | in_progress，Go 真机标量调用通过 | 验证线程/GC压力、回调及会话启停，再接入 sing-box |
| M1-003 | todo | 按路线图建立任务，核验公开渠道、VPN 资格与许可方案 |
| [M1-004](tasks/M1-004-ipc-spike.md) | ready，真机部分依赖 M1-001 | 研究控制协议并验证实际 IPC、鉴权、同步与失败恢复 |

下一步并行推进 M1-001 的 Extension/VPN 平台探针与 M1-002 的 Go 回调、线程/GC压力及会话释放；M1-004 协议研究也可独立推进，网络实验前准备受控端点。完整 Go 运行时约束与 VPN 数据路径未验证，M1 整体 Go 结论仍未通过。M2–M5 的任务与依赖统一由路线图维护。
