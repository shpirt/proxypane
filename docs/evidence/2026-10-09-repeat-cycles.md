# 重复启停与平台 `protect` 返回证据

## 对象与范围

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `2026-10-09-repeat-cycles` / [M1-001](../tasks/M1-001-vpn-spike.md)（重复启停无残留、平台 `protect` 自身返回）、[M1-004](../tasks/M1-004-ipc-spike.md)（控制客户端资源释放） |
| 时间 / 执行角色 | 2026-10-09，Asia/Shanghai；平台验证执行者 |
| 设备 / 系统 | 真机平板 WEB-W00，商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)`，API26，Wi-Fi 调试与出网 |
| 内核 | `libppsingbox.so` 可复现定版 `d128cca5…e8c66b`（[可复现构建](2026-10-08-repro-build.md)） |
| 源码 | `16f8703` 加 `processStats`、`VpnCycle` 日志、T/D 保护用例与控制客户端释放修复（未提交）；最终源码已归档。100 次轮次所用构建不含控制客户端修复，其 HAP 未单独归档 |
| 会话形态 | 控制模式（Native 控制通道）+ sing-box + 注入的 VLESS 出站：UI 启动 → 控制通道连接 → 每 10 轮一次经代理/直连的 HTTP → 经控制通道停止。每轮间隔约 18 秒，测试前清空应用数据 |
| 观察 | UI 状态行携带 UI 进程 `/proc/self` 的 fd 与线程数；Extension 在 sing-box 启动完成与清理结束时以 `VpnCycle` 记录本进程读数；外部 `ifconfig vpn-tun` 与进程列表；崩溃日志前后对比 |

| 对象 | 字节数 / SHA-256 |
| --- | --- |
| 可恢复源码 `source.tar`（最终） | 856576 / `771cf31acc53e6acef36eb6ad85bc2445e68da04e8b893da1d1147501adc1e66` |
| T/D 用例安装 `native-only-signed.hap` | 2206867 / `9733d02e3ff50c78110298d75c699dfabea6c05c1cc7a04e0c398af8400efd54` |

原始轮次记录、hilog 与崩溃日志保存在 `private-evidence/2026-10-09-repeat-cycles/`。

## 实际观察

### 重复启停

| 轮次 | 实际观察 | 结果 |
| --- | --- | --- |
| 91 轮（修复前构建） | 91/91 轮 UI 观察为 `stopped`，Extension 清理记录 91 次 `phase=stopped`；每轮停止后无 `vpn-tun`、无残留 Extension 进程（每轮为新 Extension 进程）；10 次 HTTP 经代理均 `301`；崩溃日志无新增。第 92 轮因自动化点击未找到按钮而中止（按钮随状态文本重排位移，手动点击可用），不是设备故障 | `PASS`：系统 VPN、TUN 与 Extension 无累积残留 |
| Extension 资源 | 每个新 Extension 进程运行时 fd 54–55、清理后 54–56，线程 27–32，轮次间无增长 | `PASS` |
| UI 进程 fd（修复前） | 每轮 +1（63 → 92），随后回落（30 轮后 67），再按每轮 +1 增长；呈“每次连接遗留一个描述符、待 GC 回收”的形态 | 发现缺陷 |
| 原因与修复 | 控制客户端在服务端关闭连接时只丢弃 `LocalSocket` 引用，未调用 `close()` 或解除监听；连接失败路径同样未关闭新实例。改为所有丢弃路径都解除监听并关闭实例 | 已修复 |
| 16 轮（修复后构建） | UI 进程 fd 全程 62；16/16 轮 `stopped`，无残留；崩溃日志无新增。第 17 轮同样因自动化点击中止 | `PASS`：描述符不再随连接累积 |

### 平台 `protect` 返回（两次独立会话结果一致）

| 用例 | 平台返回 |
| --- | --- |
| N：`protect(-1)`、未打开的描述符号 | `2203004` |
| T：本 Extension 的 TUN fd（有效描述符，但不是 socket） | resolve |
| D：同一 connection `destroy()` 之后，对新建 TCP socket 调用 `protect` | resolve（socket 按测试约定结算为拒绝，未连接） |
| P：VPN 运行中保护新 socket（对照） | resolve，随后连接（端点端口未开放，按预期超时） |

## 结论与限制

- 重复启停：**`PASS`**——91 轮控制模式 sing-box 会话（另加修复后 16 轮）均正常停止，系统 VPN、TUN 与 Extension 进程无累积残留，无崩溃。满足 M1-001“重复 20 次启停无残留”；M1-002/M1-004 的 100 次目标按单轮次连续计数为 91，未单独跑满 100。
- 发现并修复控制客户端 `LocalSocket` 释放缺陷：服务端关闭或连接失败时须显式关闭实例，不能依赖 GC。
- 平台 `protect`：仅对无效描述符号返回 `2203004`；对非 socket 描述符和已销毁的 connection 仍 resolve。**resolve 不证明描述符是 socket，也不证明会话仍有效**。停止期间放行拨号的唯一依据须是本方会话门禁（停止开始即拒绝新的保护请求、释放等待中的请求），不能依赖平台返回错误。
- 本证据不证明：不同轮次间隔更短或并发启停时的行为；长时间运行；UI 进程被系统回收；切网；`destroy` 后 resolve 是否实际改变该 socket 的路由（VPN 已不存在，本轮无法观察）。
