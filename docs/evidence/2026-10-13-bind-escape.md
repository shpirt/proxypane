# 接口绑定的 socket 是否绕过 VPN

| 字段 | 内容 |
| --- | --- |
| 任务 | [M2-002](../tasks/M2-002-session-coordinator.md)（平台应用名单与 local DNS 切片的复核 B1、“接口绑定实验”）；第二轮见文末 |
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

## 第二轮：UDP、组播、绑定地址与缺失接口（2026-10-13 19:56）

| 字段 | 内容 |
| --- | --- |
| 对象 | 探针新增 `udpBoundQuery`、`tcpProbeBind` 的 `address` 方法、TUN 观察的 UDP 计数（目的端口 53/5353 及源端口），启动参数 `probeBindExperiment=1` 另把 `224.0.0.251/32` 路由进 TUN 并跳过 X/N/T；签名 HAP `1f701cc8…7b68`；源码见本记录所在提交 |
| 环境 | 同第一轮的平板与网络；运行前无其它 VPN。重装后首次启动按已知行为以无参数 Want 进入空闲并自停（[授权证据](2026-10-09-authorization.md)），强制停止探针后重新启动 |
| 方法 | 端点 `223.5.5.5`（TCP 443、UDP 53）与组 `224.0.0.251:5353` 均只路由进 TUN；每次查询一个 A 记录（`example.com`，组播为 `pp-probe.local`），1.5 秒等待回复。是否进入 TUN 以观察到的源端口判定，是否离开 VPN 以回复（单播）或未进入 TUN（组播）判定 |

原始 hilog 与 HAP 保存在 `private-evidence/2026-10-13-bind-escape-udp/`。

| 尝试 | 绑定 | 结果 | TUN 中 | 判定 |
| --- | --- | --- | --- | --- |
| B / BI：TCP，按名称 / 索引绑定 `wlan0` | `ok` | 连上 | 无 | 绕过 VPN（与第一轮一致） |
| BA：TCP，只绑定 `wlan0` 的 IPv4 地址 | `ok` | 3 秒未连上 | 有（SYN） | **不绕过**，进入 TUN |
| BN：TCP，绑定不存在的接口 `ppnone0` | `errno=19`（ENODEV） | 未连接 | — | 绑定失败即拒绝，不外发 |
| UN：UDP DNS，未绑定（对照） | — | 无回复 | 有 | 被 VPN 捕获 |
| UD / UI：UDP DNS，按名称 / 索引绑定 | `ok` | 收到回复 | 无 | 绕过 VPN |
| UA：UDP DNS，只绑定地址 | `ok` | 无回复 | 有 | **不绕过** |
| MN：mDNS 组播，未绑定（对照） | — | 无回复 | 有 | 组播路由生效并被捕获 |
| MD：mDNS 组播，按名称绑定 | `ok`，已发出 | 无回复（局域网无设备应答该名称） | 无 | 未进入 TUN |
| U / P 对照 | — | 未连上 / 连上 | 有 / 无 | 对照成立 |
| 清理 | — | 无 `vpn-tun`，强制停止后无探针进程；无 netlink 路由错误，无新增崩溃记录 | — | `PASS` |

- 结论：按接口绑定（`SO_BINDTODEVICE`、`SO_BINDTOIFINDEX`）对 TCP、UDP 单播与组播都使 socket 离开 VPN；只绑定源地址不改变路由，socket 仍进入 TUN。绑定不存在的接口返回 `ENODEV`，内核拨号因此失败而不外发。
- 对 sing-box 的含义：`bind_interface` 与 `local` DNS 的 mDNS 传输（按接口索引绑定）在本平台不回环；`inet4_bind_address`/`inet6_bind_address` 会使内核的 socket 回流进入 TUN（固定内核此时也跳过保护入口），必须继续拒绝。
- 本轮不证明：组播报文实际到达局域网（无应答方，只证明未进入 TUN）；IPv6；蜂窝与切网；手机与其它系统构建。
