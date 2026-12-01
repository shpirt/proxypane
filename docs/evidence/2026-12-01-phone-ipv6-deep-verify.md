# M3-003/M2-002 手机端真机 IPv6 代理、保护失败注入与 20 轮切网验证记录

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 ID / 任务 ID | `2026-12-01-phone-ipv6-deep-verify` / [M3-003](../tasks/M3-003-routing-dns.md)、[M2-002](../tasks/M2-002-session-coordinator.md) |
| 操作人 / 时间 / 时区 | 会话与 UI 集成负责人 / 2026-12-01 20:20–21:04，Asia/Shanghai |
| 验证类型 | 真机 |
| 设备 | 手机 SGT-AL00（USB 连接；已脱敏，不含序列号） |
| 系统 | 商业 HarmonyOS `7.0.0.111(SP12C00E111R3P3)` / API 26 |
| 开发工具 | DevEco CLI，SDK 26.0.0 |
| 验证对象（源码） | `main` `7e7639e`（正式未签名 HAP `5d4a0aa5441d3a1e486736b293fe80183160cb1be8e889a08e180b91320e64ab`） |
| 应用产物 | 正常隔离签名调试副本 SHA-256 `2d4e227bcbf129ac6e54eb7b3a80c6daa550b019ce40924697a0e9299741dc12`；单文件故障注入隔离签名副本 SHA-256 `ccb7da5bf170f11b82e8ab9d23c02ff45574ddcf649b63e2481ae07d062881ef`（仅改动 `apps/harmony/vpn/HarmonyTunnel.ets` 的 `protect()`，差异归档于 `private-evidence/2026-12-01-phone-ipv6-deep/fault_ipv6_protect.diff`） |
| 内核构建 | sing-box / sing-box，`libppsingbox.so` SHA-256 `dc1260866895e215c68e9627bf85f458cbf539076227cd0db7739c91c6bdef42`（`v1.14.6`），ABI `pp-box-2` |
| 安装方式 | `hdc install -r` 覆盖安装，保留应用数据与 VPN 授权；故障注入后已重装回干净的正常签名包 `2d4e227b…` |
| 网络 | 蜂窝网络（`rmnet0` 激活，含全球 IPv6 与 `fe80::` 默认路由，已脱敏），关闭 WLAN；20 轮切网项在本地 Wi-Fi（仅 IPv4）与蜂窝网络之间交替切换 |
| 屏幕与前后台状态 | 亮屏前台；切网项含前后台返回 `EntryAbility` 验证 |
| 测试输入 | 全部临时合成配置（均已脱敏且不入库）：① `pp-v6-realproxy`（`223.5.5.5` UDP DNS + VLESS+Reality 节点 `proxy-node` + `direct-out` + `proxy-group(selector)` + `sniff`/`hijack-dns` + `example.com -> reject` + `www.baidu.com -> direct-out` + `final -> proxy-group`，真实节点地址与凭据已脱敏且测后删除）；② `pp-v6-fault`（AliDNS IPv6 UDP `2400:3200::1:53` + `direct-out` + `sniff`/`hijack-dns`）；③ `pp-v6-switch`（`223.5.5.5` UDP DNS + `direct-out` + `sniff`/`hijack-dns`） |
| 对照与外部观察 | `uitest dumpLayout`、`ifconfig`、`/proc/net/ipv6_route`、`ps -ef`、应用内 `#logs-text`、`hilog` |

原始脱敏汇总与故障注入补丁保存在本地 `private-evidence/2026-12-01-phone-ipv6-deep/`（不入库）。

## 场景与验收

### 1. 蜂窝 IPv6 下经真实代理节点（VLESS + Reality）转发流量（正常签名包 `2d4e227b…`）

注：此前曾尝试在外部测试服务器临时开启 Shadowsocks 高位入站端口进行对照，但因服务器云安全组未放行临时高位入站端口超时（服务端 0 入站记录，临时进程与目录已清理），改用产品负责人提供的可达 VLESS+Reality 节点完成本项端到端验证。

| 步骤 | 操作/命令 | 预期观察 | 实际观察 | 结果 |
| --- | --- | --- | --- | --- |
| 1.1 前置与连接（`rule + ipv6_only`） | 关闭 WLAN，导入 `pp-v6-realproxy`（标签 `proxy-node`）并连接 | `rmnet0` 含 IPv6 路由，`wlan0` 无 IPv4；`vpn-tun` UP 且 `/proc/net/ipv6_route` 含 `fe80::` 默认路由 | `Service: session Connected error=none`，`vpn-tun` UP（MTU 1400），`fe80::` 默认路由就绪 | `PASS` |
| 1.2 `rule + ipv6_only` 经代理与分流探针 | 依次探测 `https://mirrors6.tuna.tsinghua.edu.cn`、`https://api6.ipify.org`、`https://www.baidu.com`、`https://example.com` 并拉取 `#logs-text` | 纯 IPv6 目标经 `proxy-node` 返回 200（`api6.ipify.org` 此前蜂窝直连超时，经代理应恢复 200）；`baidu.com` 走 `direct-out`；`example.com` 被 `reject`；日志不含节点 IP/UUID/密钥 | `mirrors6.tuna.tsinghua.edu.cn` 返回 `200 ... 21102 bytes 1864 ms`；`api6.ipify.org` 返回 `200 ... 36 bytes 3604 ms`（`A` 被 `strategy rejected`，`AAAA` 解析后经 `outbound/vless[proxy-node]` 转发）；`baidu.com` 返回 `200 ... 560 ms`（`outbound/direct[direct-out]`）；`example.com` 返回 `failed Internal error 151 ms`；`#logs-text` 与 `hilog` 节点凭据/IP 命中数为 `0` | `PASS` |
| 1.3 `global + ipv6_only` 与节点测速 | 切换 `#mode-global-btn` 后探测 `www.baidu.com`、`mirrors6.tuna.tsinghua.edu.cn`、`example.com`；随后在 `节点` 页签执行 `#probe-group-0` 测速 | `baidu.com` 与 `mirrors6.tuna.tsinghua.edu.cn` 均经 `proxy-node` 返回 200，`example.com` 仍被 `reject`；节点测速可用 | `baidu.com` 返回 `200 ... 1716 ms`（日志确认为 `outbound/vless[proxy-node]`）；`mirrors6.tuna.tsinghua.edu.cn` 返回 `200 ... 1520 ms`（`outbound/vless[proxy-node]`）；`example.com` 返回 `failed Internal error 295 ms`（`match[3] domain=example.com => reject`）；`节点` 页签测速 `2/2 可达`（`proxy-node` `778 ms`，`direct-out` `1035 ms`） | `PASS` |
| 1.4 断开与配置清理 | `#disconnect-btn` 断开并在 UI 删除 `pp-v6-realproxy` | `vpn-tun` 消失、`:vpn` 进程数为 `0`、`hilog` 无崩溃且临时配置无残留 | `Service: ended (last ending Idle error=none)`，`vpn-tun: No such device`，`:vpn` 为 `0`，`hilog` `cppcrash`/`jscrash`/`appfreeze` 为 `0`，UI 与下载目录无残留 | `PASS` |

### 2. IPv6 `protect` 失败注入（隔离故障签名包 `ccb7da5b…`）

| 步骤 | 操作/命令 | 预期观察 | 实际观察 | 结果 |
| --- | --- | --- | --- | --- |
| 2.1 连接 `pp-v6-fault`（`rule + ipv6_only`） | 蜂窝 IPv6 下导入并连接 `pp-v6-fault`（IPv6 UDP DNS `[2400:3200::1]:53` + `direct-out`） | 连接进入 `Connected`，记录基线 `vpn-tun` 包计数 | `Service: session Connected error=none`；`vpn-tun` 初始 `RX packets:80 / TX packets:92` | `PASS` |
| 2.2 IPv6 UDP DNS 与 IPv6 TCP `protect` 拒绝 | 探测 `https://mirrors6.tuna.tsinghua.edu.cn`（触发 IPv6 UDP DNS 保护）与 `https://[2402:f000:1:400::2]`（绕过 DNS 直接触发 IPv6 TCP 保护），拉取 `#logs-text` 与 `hilog` | 两次探测均因 `protect` 拒绝失败，核心日志记录 `platform protect failed: -6`，`hilog` 记录 `fault-inject IPv6-C4`，`vpn-tun` 无自回环洪泛 | `mirrors6.tuna.tsinghua.edu.cn` 返回 `failed Operation timeout 8033 ms`（`dial udp [2400:3200::1]:53: platform protect failed: -6`）；`[2402:f000:1:400::2]` 返回 `failed Internal error 11 ms`（`dial tcp [2402:f000:1:400::2]:443: platform protect failed: -6`）；`hilog` 记录多条 `ProxyPaneVpn: fault-inject IPv6-C4: reject protect fd=...`；结束前 `vpn-tun` 为 `RX packets:2344 / TX packets:2629`（`errors:0 dropped:0`，无回环洪泛） | `PASS`（本机保护拒绝与无回环） |
| 2.3 断开与恢复正常签名包 | `#disconnect-btn` 断开并重装正常签名包 `2d4e227b…`，删除故障构建目录 | `vpn-tun` 消失、`:vpn` 为 `0`、0 崩溃，正常包恢复就绪 | `vpn-tun: No such device`，`:vpn` 为 `0`，`hilog` 崩溃计数为 `0`，已重装 `2d4e227b…` 并删除 `build/signed-m3-fault-ipv6-protect`（`/data/log/faultlog/faultlogger/` 对 `shell` 权限受限，记 `NOT RUN`） | `PASS`（限 `hilog` 崩溃核查） |

### 3. Wi-Fi ↔ 蜂窝 20 轮连续切网（正常签名包 `2d4e227b…`）

| 步骤 | 操作/命令 | 预期观察 | 实际观察 | 结果 |
| --- | --- | --- | --- | --- |
| 3.1 基线建立 | 导入并连接 `pp-v6-switch`（`rule + prefer_ipv6`），记录 `:vpn` PID 与蜂窝基线探针 | `:vpn` 运行中，`www.baidu.com` 与 `mirrors6.tuna.tsinghua.edu.cn` 均为 200 | 基线 `:vpn` PID `26396`，`www.baidu.com` `200 ... 472 ms`，`mirrors6.tuna.tsinghua.edu.cn` `200 ... 590 ms` | `PASS` |
| 3.2 20 轮连续交替切网 | 第 1–20 轮交替开关系统 WLAN（奇数轮 Wi-Fi 且核验 `wlan0` 获 IPv4，偶数轮蜂窝且核验 `wlan0` 无 IPv4），每轮回切前台核验 `:vpn` PID、`vpn-tun` 及 `https://www.baidu.com`；并在蜂窝第 2/10/20 轮额外探测 `https://mirrors6.tuna.tsinghua.edu.cn` | `:vpn` PID 全程不重启，`vpn-tun` 保持 UP，切网后探针恢复 200，纯 IPv6 端点在切回蜂窝后恢复 200 | **20/20 轮全部首跳 `Probe: 200`**（0 次重试），`:vpn` PID 全程保持 `26396`、`vpn-tun` 持续 UP；`www.baidu.com` 耗时 Wi-Fi `104–233 ms`、蜂窝 `175–315 ms`；蜂窝第 2/10/20 轮 `mirrors6.tuna.tsinghua.edu.cn` 分别返回 `200`（`454 ms` / `311 ms` / `371 ms`） | `PASS` |
| 3.3 切网收尾与清理 | 第 20 轮结束保持纯蜂窝后点击 `#disconnect-btn` | `wlan0` 无 IPv4，`vpn-tun` 消失、`:vpn` 为 `0`、0 崩溃 | `wlan0` 无 `inet addr`，`vpn-tun: No such device`，`:vpn` 为 `0`，`hilog` `cppcrash`/`jscrash`/`appfreeze` 为 `0` | `PASS` |

## 覆盖范围与限制

- 总体结论：**`PASS`**（涵盖手机端蜂窝 IPv6 经真实 VLESS+Reality 节点转发与测速、IPv6 UDP DNS / IPv6 TCP `protect` 失败注入不外发、以及 Wi-Fi ↔ 蜂窝 20 轮连续切网恢复）。
- 本证据不证明（均记为 **`NOT RUN`**）：
  - 故障注入实验下的远端外部观察端抓包对照（因此前测试服务器云安全组未放行临时高位入站端口）。
  - `/data/log/faultlog/faultlogger/` 目录直接读取（`shell` 权限受限）。
  - 熄屏 30 分钟、飞行模式/无网恢复、连续启停 100 次及耗电基线。
- 清理结果：手机端已重装干净的正常签名包 `2d4e227b…`，故障构建目录 `build/signed-m3-fault-ipv6-protect` 已删除，下载目录与 `/data/local/tmp/` 临时文件及 UI 测试配置已全部删除并核对为 0 残留，`wlan0` 保持关闭（纯蜂窝状态），`vpn-tun` 不存在，`:vpn` 进程数为 `0`。
