# Release 构建的 VPN 启动准入

2026-12-25，UTC+8。验证 [M4-007](../tasks/M4-007-core-runtime.md) 引入的[启动许可](../architecture.md#重启交接)。手机 SGT-AL00，HarmonyOS 7.0.0.130（SP6C00E130R3P3），API 26。亮屏前台，已有 VPN 授权，开始和结束时均断开。

## 复现与对照

- 0.1.6（1000008）商店分发包 FAIL。系统拉起扩展，应用记录 `Extension launch not admitted`，约 10 秒后连接失败。已授权重试同样失败。
- 用 `38ad2b5` 的隔离副本，改用测试包名，添加临时诊断，仅区分准入分支、标识格式和系统错误码。在同一手机、同一调试证书下比较两种构建模式。Release FAIL，标识匹配、扩展锁可取，但扩展调用 `kill(owner, 0)` 返回 `EACCES`（13），此时 UI 进程仍在运行。Debug PASS，同一检查成功，控制通道建立。
- 主机使用[受限测试环境](../../native/bridge/tests/session/restricted_handoff.cpp)模拟拒绝信号探测。旧实现 `d65f621` 在 UI 进程存活、子进程持正确标识时返回 `blocked`。修复后[跨进程测试](../../native/bridge/tests/session/handoff.cjs) PASS，包括旧许可、UI 竞争、PID 复用、存储故障和中断恢复。

## 修复复验

从 `357ab86` 导出隔离副本，仅替换测试包名和签名配置，无临时诊断。DevEco CLI 以 Release 模式构建 entry，使用 Debug 证书经 USB 覆盖测试包。校验版本 0.1.6（1000008）、debug=false、签名类型和设备授权，包内 sing-box 1.14.7（pp-box-7）与原发布包内核库摘要一致。HAP SHA-256 为 `ec9f88a38bc3e8503500b649d4b97890c1fa0b87bc74de495cc9157f351c1ad1`。

| 操作 | 观察 | 结果 |
| --- | --- | --- |
| 保留现有数据，启动后第一次连接 | 首页出现断开按钮，系统出现 vpn-tun | PASS |
| 断开后再次连接 | 接口消失后重新建立，扩展进程在运行 | PASS |
| 再次断开 | 首页恢复连接按钮，接口和扩展进程均消失 | PASS |

## 限制

修复后的商店签名包、全新授权、真实重启交接中的 getpgid 行为、外网可达性与平板复验均为 NOT RUN。主机测试只验证状态机和系统调用失败时的处理。普通连接不触发换核重启。
