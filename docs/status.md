# 项目状态

更新日期：2026-09-26。当前阶段：**M0 立项完成，M1 平台验证进行中**。立项结论及边界见[立项验收](reviews/2026-09-22-inception-audit.md)。产品范围以[章程](project-charter.md)为准；开发基线与 IPC 方案见 [ADR 0004](decisions/0004-ipc-and-platform-baseline.md)，阶段出口见[路线图](roadmap.md)。

## 已验证与待验证

- 固定 OHOS Go 1.26.7 工具链、最小 `c-shared`、API26 Native 宿主及标量调用已通过构建与真机验证。版本和来源边界见[内核研究](research/core-feasibility.md)，过程与产物见 [M1-002](tasks/M1-002-native-core-spike.md)。
- Go 已取得真实 Go→C 反向回调、独立 Native→ArkTS 跨线程交付、短会话取消/停止/再次启动及少量分配/GC 证据。20轮历史实验见[异步会话证据](evidence/2026-09-22-go-sessions.md)，最终组合包的10轮回归见[组合设备证据](evidence/2026-09-26-session-probes.md)。长期压力、真机队列满、启动失败、多环境与环境退出仍待验证。
- VPN 已授权路径的20次 TUN 创建/停止、2次立即取消及页面退出清理通过；停止后 fd 查询及外部接口均支持清理结论。同 HAP 的 Want/私有文件通道与独立 Extension 进程有实测，详见 [M1-001](tasks/M1-001-vpn-spike.md) 和组合设备证据。
- 首次授权的一次缺少有效 Extension 快照问题尚未定位。首次拒绝、弹窗取消/迟到同意、设置撤销、通知、TUN 读写/副本、出口保护、真实代理流量及非对称进程终止尚未通过；sing-box 未集成。
- 现有文件租约通道仅用于实验，正式控制 IPC 的传输、鉴权、快照/事件同步与断连恢复仍由 [M1-004](tasks/M1-004-ipc-spike.md) 验证。
- Go 与 Native-only 两种构建及包内容检查通过；签名仅在私有副本注入。最终测试应用已停止，设备无测试 TUN，安装保留。此状态不代表公开发行就绪。
- 正式包名、项目许可证和公开渠道资格尚未确定；CI 仅有定义，尚无服务运行结果。

## 当前任务与交接

| ID | 状态 | 下一步 |
| --- | --- | --- |
| [M1-001](tasks/M1-001-vpn-spike.md) | in_progress，已授权 VPN/TUN 小闭环通过 | 复现首次授权问题，补拒绝/撤销及失败清理；验证 TUN 读写、所有权和受控出口保护 |
| [M1-002](tasks/M1-002-native-core-spike.md) | in_progress，Go 异步短会话通过 | 补拥塞/失败/环境退出和长期资源观察，再接入固定 sing-box 候选 |
| M1-003 | todo | 按路线图建立任务，核验公开渠道、VPN 资格与许可方案 |
| [M1-004](tasks/M1-004-ipc-spike.md) | ready，已有基础进程/共享目录证据 | 验证实际 IPC 传输与身份、同步及故障恢复，不能将文件探针当作正式协议 |

两条探针已有独立启停证据，尚未连接 Go 内核与系统 TUN。下一轮继续补齐各自失败边界，并在受控网络条件下取得 fd/protect 运行契约；M1 整体 Go 结论仍未通过。M2–M5 的任务与依赖由路线图维护。
