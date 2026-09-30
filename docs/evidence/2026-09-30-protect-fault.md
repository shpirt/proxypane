# sing-box 保护失败注入证据

## 对象与范围

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `2026-09-30-protect-fault` / [M1-002](../tasks/M1-002-native-core-spike.md)；验证 [direct 数据路径](2026-09-29-singbox-direct.md) 的保护失败语义 |
| 时间 / 执行角色 | 2026-09-30，Asia/Shanghai；内核验证执行者 |
| 设备 / 系统 | 真机手机 SGT-AL00（Mate 80 Pro），USB 调试，蜂窝数据出网；商业 HarmonyOS `7.0.0.109(SP6C00E105R3P3)`，API26 |
| 内核 | 与 [代理数据路径证据](2026-09-29-singbox-proxy.md) 相同的 `libppsingbox.so`（tags `with_clash_api,with_gvisor,with_utls`，SHA-256 `57ad86dd…5779e6`），包装未改 |
| 源码 | `60ff482` 加本次保护故障注入改动（未提交）；已归档 |
| 构建 / 安装 | `build_probe.py --mode singbox`；私有签名副本 `build/signed-probe/`，HDC 覆盖安装 |
| 故障注入 | 启动参数 `probeProtectFault`：`none`（对照，调用真实 `protect`）、`reject`（不调用 `protect`，立即回执失败码 -99）、`timeout`（不回执，由 Native 5 秒上限判失败，码 -4）、`late`（7 秒后回执成功，晚于上限）。注入位于 Extension 的 `onProtect`，Go 拨号 → Native 等待 → ArkTS 的其余路径为生产探针代码 |
| 流量与配置 | UI 进程的未保护 TCP 经 TUN 进入 sing-box system 栈，规则把公网测试端点的 TCP 39080 交给 `direct` 出站，其余拒绝；VPN 地址 `172.19.0.1/30`，路由含端点 `/32`、`192.0.2.1/32` 与 `172.19.0.0/30` |
| 外部观察 | 公网测试服务器网卡抓包 `tcp port 39080`（抓包位于防火墙之前，被丢弃的 SYN 也会记录）；本轮未改服务器防火墙，也不运行端点服务 |

| 对象 | 字节数 / SHA-256 |
| --- | --- |
| 可恢复源码 `source.tar` | `d26ab8beaa0965b25c1d3113fa965b5c35d0b92226f59b2f057b26617db6f5de` |
| 实际安装 `entry-default-signed.hap` | 43380658 / `2005390fbca73119246c48389331ee7f575e0e7f1adbcd1aeb6138ba0ad78fee` |
| 对应 unsigned HAP | 42965201 / `2aafbc1103408fa08d80579c72e62e217a3aa5fa6cc7c2845e66627695e68901` |

各模式 hilog、状态、服务器 pcap 与源码/HAP 保存在 `private-evidence/2026-09-30-protect-fault/`。首次尝试因手机被他人使用、探针转入后台而作废（未产生流量），随后在设备空闲时重跑。

## 实际观察

| 模式 | 保护请求与结果 | sing-box 拨号 | 服务器抓包（该时间窗） | 结果 |
| --- | --- | --- | --- | --- |
| `none` 对照 | 1 次，真实 `protect` resolve | 连接发出；服务器防火墙丢弃后 5 秒 `i/o timeout` | 同一连接的 SYN 共 5 个（重传） | 对照 `PASS`：观测链能看到受保护拨号 |
| `reject` | 1 次，`rejected=1` | `platform protect failed: -99`，3 ms 内失败；UI 连接被 sing-box 复位 | 0 | `PASS` |
| `timeout` | 1 次，`timeouts=1` | 5 秒后 `platform protect failed: -4` | 0 | `PASS` |
| `late` | 1 次，`timeouts=1`；7 秒后的成功回执 `consumed=false`、`late=1` | 5 秒后 `platform protect failed: -4` | 0 | `PASS` |

每个模式中 sing-box 只记录一个入站连接（UI 的源端口），没有来自其自身出站 socket 的第二个入站，说明失败的拨号没有以未保护状态进入 VPN 路由回环。抓包在全部时间窗内持续运行（15 分钟上限，所有模式结束后才停止）；四个模式合计只有对照窗内的 5 个 SYN。各会话均正常 `Close`，结束后无 `vpn-tun`、无探针进程，崩溃报告无新增。

## 结论与限制

- 总体结论：**`PASS`**——保护被拒绝、超时或晚到成功时，sing-box 出站拨号在 connect 前失败，无报文到达外部端点，也未回流进入 TUN；晚到的成功回执被丢弃，不会放行已失败的拨号。满足 M1 出口保护“失败不发送”的要求（限本实验的 IPv4 TCP direct 拨号）。
- 本证据不证明：真实平台 `protect` 自身返回错误的情形（仅注入）；拨号进行中停止 sing-box；UDP、DNS 与代理出站在保护失败下的行为；超时后平台保护仍在进行时该 fd 被复用的风险（回执晚到时对应 socket 已由 Go 关闭，数字可能复用；本轮只证明晚到回执不放行拨号）；`protectProcessNet`。
