# sing-box 代理出站数据路径证据

## 对象与范围

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `2026-09-29-singbox-proxy` / [M1-002](../tasks/M1-002-native-core-spike.md)；延续 [direct 数据路径证据](2026-09-29-singbox-direct.md) |
| 时间 / 执行角色 | 2026-09-29，Asia/Shanghai；内核验证执行者 |
| 设备 / 系统 | 真机平板 WEB-W00；商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)`，API26；按[设备类型规则](../evidence-rules.md#记录格式)无需在手机重复 |
| 内核 | sing-box `v1.14.0-beta.17` / `c82b9b8…`，无源码补丁，`go.sum` 与固定提交一致；tags `with_clash_api,with_gvisor,with_utls`；包装同 `7fa8d80` 的 `box_session.go.fixture`（未改） |
| 源码 | `7fa8d80` 加 HTTP 探针、代理出站注入与 Extension 配置改动（未提交）；已归档 |
| 代理节点 | 产品负责人提供的现用配置中的一个 VLESS 出站（REALITY、`xtls-rprx-vision`、uTLS，服务器为 IP 字面量，无需 DNS）。节点可用性由产品负责人确认，本实验不单独验证节点本身。配置仅存私有目录，经 `aa start --ps probeOutbound <base64>` 本地注入；应用只记录接受/拒绝，不记录内容 |
| 注入校验 | 只接受一个 `vless`/`shadowsocks`、标签为 `proxy`、无 `detour`/绑定选项的出站，确保所有拨号经受保护的默认拨号器 |
| VPN 配置 | 地址 `172.19.0.1/30`；路由 `192.0.2.1/32`、`172.19.0.0/30`、`1.1.1.1/32`、`1.0.0.1/32`；仅实验包、MTU1400、仅 IPv4；无默认路由或 DNS |
| sing-box 配置 | system 栈 `tun` 入站；`direct` 与注入的 `proxy` 出站；`auto_detect_interface`；规则：`1.1.1.1:80/tcp → proxy`、`1.0.0.1:80/tcp → direct`，其余 IPv4 `reject`；`dns_mode: disabled` |
| 测试流量 | UI 进程未保护的 HTTP/1.1 `GET /cdn-cgi/trace`，按 IP 连接 Cloudflare `1.1.1.1` 与 `1.0.0.1`，5 秒上限；只返回状态行、字节数与可选 `ip=` 值 |

| 对象 | 字节数 / SHA-256 |
| --- | --- |
| 可恢复源码 `source-run5.tar` | `e539f285edc7dc7c10808c638e8983c358cf74e12591de6aec8b99a663ff637a` |
| `libppsingbox.so`（含 `with_utls`） | 57400960 / `57ad86dd0dbeba63185725246de257cd894ab3f1f584bfb0957bc866db5779e6` |
| 实际安装 `entry-default-signed.hap` | 43141561 / `548251f068b573284681288a6aaae77ad4ceec7148c6d14576990b119815d47c` |
| 对应 unsigned HAP | 42735507 / `fef7b5b4fd0dcc2f8cc6916a6e494c6db91b2ac4cced3017ebdfd9d82a8cbb26` |

私有目录 `private-evidence/2026-09-29-singbox-proxy/` 保存原始配置、注入值、hilog、UI 状态、崩溃基线、源码与 HAP。

## 实际观察

| 步骤 | 实际观察 | 结果 |
| --- | --- | --- |
| 注入与启动 | UI 与 Extension 均接受出站；sing-box 0.03 s 启动，TUN 副本打开 | `PASS` |
| 代理路径 | 日志依次为 `inbound connection to 1.1.1.1:80`、`match → route(proxy)`、`outbound/vless[proxy]: outbound connection to 1.1.1.1:80`；到节点的拨号触发保护请求1并 resolve；随后出现 XTLS Vision 填充/去填充记录；UI 收到 394 字节 `HTTP/1.1 301 Moved Permanently` | `PASS`：请求经 VLESS REALITY/Vision 会话往返 |
| direct 路径 | `1.0.0.1:80 → route(direct)`，保护请求2并 resolve；UI 同样收到 `301` | `PASS` |
| 停止与清理 | 45 秒上限：`closed:true`，保护请求/resolve 各2，无拒绝、超时或迟到；destroy 后原 fd 两项查询 `EBADF`；无 `vpn-tun`；强停后无探针进程；崩溃报告无新增 | `PASS` |

Cloudflare 对按 IP 访问的明文 HTTP 返回 `301` 重定向，因此响应中没有 `ip=` 行，本轮未比较出口地址；代理路径依据 sing-box 自身的路由、出站与协议日志判断。

## 结论与限制

- 总体结论：**`PASS`**——在该平板上，sing-box 在 VPN Extension 内把应用 TCP 经 TUN 交给 VLESS REALITY/Vision 出站，到节点的连接在 connect 前经平台 `protect` 放行，请求与响应完整往返；同一会话中 direct 出站也正常，随后正常关闭并释放。
- 已确认条件：REALITY/uTLS 出站需要 `with_utls`；其余条件同 direct 证据（`with_clash_api`、TUN 子网路由、system 栈）。
- 本证据不证明：出口地址（未取得）、节点本身的可用性评估、Shadowsocks/obfs 与需要 DNS 解析的节点、UDP、DNS、IPv6、TLS 上层流量、并发与长时间运行、吞吐/内存基线、保护失败或超时时的行为、切网与进程终止。
