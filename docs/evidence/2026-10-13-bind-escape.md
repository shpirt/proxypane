# 接口绑定的 socket 是否绕过 VPN

| 字段 | 内容 |
| --- | --- |
| 任务 | [M2-002](../tasks/M2-002-session-coordinator.md)（平台应用名单与 local DNS 切片的复核 B1、“接口绑定实验”） |
| 问题 | VPN Extension 内未经 `protect` 的 socket 绑定到物理接口（`SO_BINDTODEVICE`、`SO_BINDTOIFINDEX`）后，是走物理网络、进入 TUN，还是绑定被拒绝。sing-box 在桌面平台以接口绑定离开自身隧道，其 `bind_interface`、绑定地址与 `local` DNS 的 mDNS 传输都依赖这一点，此时不调用我们的保护入口 |
| 对象 | 探针 `spikes/harmony-vpn` native-only 模式，在本记录所在提交中新增 B/BI 两个尝试与 `tcpProbeBind`；签名 HAP `41292019…3df4`；端点校验临时允许 443 |
| 环境 | 平板 WEB-W00，商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)` / API 26，家庭 Wi-Fi（`wlan0`，仅 IPv4，无蜂窝）；运行前经产品负责人同意断开其正在使用的 ProxyPane VPN |
| 方法 | 探针 VPN 只把端点 `223.5.5.5/32` 与 `192.0.2.1/32` 路由进 TUN，TUN 中无应答方，读线程统计发往端口 443 的 SYN 及源端口。Extension 依次执行：B（未保护，`SO_BINDTODEVICE "wlan0"`）、BI（未保护，`SO_BINDTOIFINDEX` 对应 `wlan0` 的索引）、X（未保护，到保留地址）、U（未保护，到端点）、N/T（无效与非 socket 描述符的保护对照）、P（`protect` resolve 后连接）。连上端点即离开 VPN；源端口出现在 TUN 统计中即被 VPN 捕获 |

原始 hilog 与 HAP 保存在 `private-evidence/2026-10-13-bind-escape/`。

## 观察

| 尝试 | 绑定 | 连接 | TUN 中的 SYN | 判定 |
| --- | --- | --- | --- | --- |
| B：`SO_BINDTODEVICE` | `ok` | 连上 `223.5.5.5:443`（对端随后关闭，因其不回显标识） | 无（源端口不在统计中） | 绕过 VPN，`PASS` |
| BI：`SO_BINDTOIFINDEX` | `ok` | 连上 | 无 | 绕过 VPN，`PASS` |
| U：未保护、未绑定（对照） | — | 3 秒内未连上 | 有（其源端口在统计中） | 被 VPN 捕获，对照成立 |
| X：未保护，到保留地址（对照） | — | 未连上 | 有 | 对照成立 |
| P：`protect` 后连接（对照） | — | 连上 | 无 | 对照成立 |
| 清理 | — | — | 运行后无 `vpn-tun`；探针 Extension 空闲驻留，强制停止探针应用后无进程；无崩溃记录，无 netlink 路由错误 | `PASS` |

## 结论与限制

- 结论：在该平板与系统构建上，应用无需特权即可把 socket 绑定到物理接口，绑定后的连接经物理网络外发、不进入 TUN，效果与逐 socket `protect` 相同。因此 sing-box 在设置接口绑定时跳过保护入口，在本平台不会形成回环；其 `local` DNS 的 mDNS 传输按接口绑定，同样应走物理网络（未单独实测）。
- 本证据不证明：UDP 与组播（mDNS 的实际形式）；IPv6；绑定源地址而不绑定接口（`inet4_bind_address`/`inet6_bind_address`）；蜂窝接口与切网；绑定的接口不存在或网络切换后的行为；手机与其它系统构建；平台日后是否限制该能力。
- 设计影响（待决定，见 M2-002）：在验证上述缺口后，`bind_interface` 与 `local` DNS 可以考虑接受，而无需修补内核；绑定地址选项另需实验。在此之前保持拒绝。
