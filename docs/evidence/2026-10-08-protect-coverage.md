# sing-box 出站保护覆盖与 `protectProcessNet` 对照证据

## 对象与范围

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `2026-10-08-protect-coverage` / [M1-002](../tasks/M1-002-native-core-spike.md)（内核自身出站的保护覆盖）、[M1-001](../tasks/M1-001-vpn-spike.md)（`protectProcessNet` 作用范围对照） |
| 时间 / 执行角色 | 2026-10-08，Asia/Shanghai；内核验证执行者 |
| 设备 / 系统 | 真机平板 WEB-W00（MatePad Pro），Wi-Fi 调试与出网；商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)`，API26 |
| 内核 | 与 [代理数据路径证据](2026-09-29-singbox-proxy.md) 相同的 `libppsingbox.so`（tags `with_clash_api,with_gvisor,with_utls`，SHA-256 `57ad86dd…5779e6`；HAP 内为打包剥离后的副本），包装未改 |
| 源码 | `d184494` 加本次覆盖开关改动（未提交）；已归档 |
| 构建 / 安装 | `build_probe.py --mode singbox`；私有签名副本 `clean` 后构建，HDC 覆盖安装 |
| 测试开关 | `probeCoverage=1`：sing-box 配置加入远程 rule-set（`download_detour: direct`，被路由规则引用，启动时必须下载成功）、`urltest` 组（`proxy`、`direct`，探测 URL 指向测试端点）与 DoH 服务器 `223.5.5.5`（设为 `final` 与 `default_domain_resolver`）。`probeProtectMode`：`socket`（逐 socket `protect`）、`process`（`create` 后调用一次 `protectProcessNet`，之后不逐 socket 保护）、`process-early`（`create` 前调用） |
| 回环判据 | VPN 另加测试端点与 `223.5.5.5` 的 `/32` 路由：未被保护的 sing-box socket 会回流进入 TUN；覆盖模式删去端点的放行规则，回流连接被 `0.0.0.0/0 reject` 拒绝并在 sing-box 日志中可见 |
| 代理节点 | 产品负责人配置中的 VLESS（服务器为 IP）与 Shadowsocks（服务器为域名，需 DNS 引导）出站，经启动参数本地注入，内容不入库 |
| 外部观察 | 公网测试服务器运行 [`coverage_endpoint.py`](../../spikes/harmony-vpn/tests/coverage_endpoint.py)（只提供 `/rs.json` 与 `/generate_204`，逐请求记录来源地址）；经产品负责人同意临时放行一个 TCP 端口，结束后删除并核对防火墙与原规则一致 |

| 对象 | 字节数 / SHA-256 |
| --- | --- |
| 可恢复源码 `source.tar` | `2a7fe84978188483319a3c9c8fd8082fd8dfc7dc4da92320fd553f45b041a12a` |
| 实际安装 `entry-default-signed.hap` | 43438115 / `b21633caf480672f4c65370042feb1fa2a05851e480996d41dcee4605acbc71f` |
| 对应 unsigned HAP | 43023274 / `348993381af43fb4e8fdefe4362520d0301a4549e613101742e3ab70b444d519` |

hilog、状态、端点日志与源码/HAP 保存在 `private-evidence/2026-10-08-protect-coverage/`。

## 实际观察

第一轮发现 libbox 在工作目录 `filesDir` 写入 `cache.db`，并在后续会话复用已下载的 rule-set，使首个会话之后不再下载；因此第二轮（定案轮，上表源码）每个会话前以 `bm clean -d` 清空应用数据。下表为第二轮；第一轮的补充观察列在表后。

| 会话 | 保护请求 | 端点记录（来源） | sing-box 观察 | 结果 |
| --- | --- | --- | --- | --- |
| A VLESS，`socket` | 5 次全部 resolve | `/rs.json` 与 `/generate_204`（家庭公网出口，direct）；`/generate_204`（经 VLESS 节点出口） | rule-set 下载、两条 urltest 各自先请求保护；应用 HTTP 经代理/直连均 `301`；TUN 入站只有应用的两个目的 | `PASS` |
| B Shadowsocks，`socket` | 6 次全部 resolve | `/rs.json`、`/generate_204`（家庭出口）；`/generate_204`（经 Shadowsocks 节点出口） | 节点域名经 DoH 解析，DoH 的 TCP 443 socket 先请求保护（`NOERROR`）；应用 HTTP 均 `301`；无到端点或 `223.5.5.5` 的 TUN 入站 | `PASS`：DoH 引导被覆盖 |
| C Shadowsocks，`socket` + 注入拒绝 | 1 次，`rejected` | 无 | `initialize rule-set … platform protect failed: -99`，sing-box 启动失败，Extension 清理并停止 | `PASS`：保护失败使启动失败，不外发 |
| D Shadowsocks，`process` | 1 次（不调用 `protect`） | 无 | `protectProcessNet` 1 ms resolve；rule-set 下载 5 秒 `i/o timeout`，启动失败 | 进程保护**未覆盖** |
| G Shadowsocks，`process-early` | 1 次（不调用 `protect`） | 无 | `protectProcessNet` 在 `create` 前 2 ms resolve；之后同 D | 进程保护**未覆盖** |
| F VLESS，`process` | 1 次（不调用 `protect`） | 无 | 同 D | 进程保护**未覆盖** |

第一轮补充（rule-set 来自缓存、sing-box 已启动）：

- `socket` 模式拒绝注入下 urltest 与 DoH 拨号均以 `platform protect failed: -99` 失败，应用 HTTP 被复位，端点无记录。
- `process` 模式（Shadowsocks 与 VLESS 各一次）下，sing-box 到端点与 `223.5.5.5` 的出站被自身 TUN 入站以 `0.0.0.0/0 reject` 拒绝（`connection refused`）；应用到 `1.0.0.1:80` 的直连则形成自回环：每个 direct 出站又作为新的 TUN 入站进入，15 秒内约 5000 次，直至会话停止。端点无记录。

所有会话均正常停止，结束后无 `vpn-tun`、无 Extension 进程，崩溃报告无新增。

## 结论与限制

- 总体结论：**`PASS`（逐 socket 模式）**——在 IPv4 TCP 下，sing-box 的远程 rule-set 下载、urltest 探测（direct 与经代理）、DoH 与 UDP（见 [DNS/UDP 证据](2026-09-30-dns-udp.md)）DNS 引导，都在 connect 前经同一保护回调，并实际经物理网络到达外部；保护失败时这些拨号不外发。远程资源下载失败时启动失败，不会以不完整配置运行。
- **`protectProcessNet` 不能作为出口保护策略**：在 `create` 前或后调用都 resolve 成功，但同进程 Go/Native 新建的 socket 仍走 VPN 路由，回流进入 TUN；Promise 成功不代表 socket 被保护。出口保护选定逐 socket 模式。官方 API 参考未说明该接口的作用对象（见[平台研究](../research/platform-feasibility.md)）；机制见下方源码核对。
- `cache.db` 写入 `filesDir` 并跨会话保留 rule-set：正式工程须明确该缓存的位置、所有者与清理，并纳入配置持久化与敏感数据边界。
- 本证据不证明：`protectProcessNet` 对 ArkTS 网络栈或 UI 进程 socket 的作用；IPv6；mDNS、独立 STUN/HTTP 等 libbox 辅助入口（本轮未启用）；DoT/DoQ 等其它 DNS 传输；切网后保护的有效性；平台 `protect` 自身返回错误；拨号进行中停止 sing-box。

## 源码核对（2026-10-13）

产品负责人询问是否用错接口（官方示例在另一 `VpnConnection` 上、创建隧道前调用）。依据 OpenHarmony `communication_netmanager_ext` `bd330aa` 与 `communication_netmanager_base` `3ef4aa1`（均为 2026-10-12）以及固定 Go 工具链源码核对，结论与上方实测一致：

| 环节 | 源码 | 作用 |
| --- | --- | --- |
| NAPI 入口 | `netmanager_ext` `frameworks/js/napi/vpnext/src/vpn_exec_ext.cpp` `ExecProtectProcessNet` | 直接调用 `NetConnClient::ProtectProcessNet()`，不使用调用它的 `VpnConnection`；示例中的另一连接对象不改变行为 |
| 客户端 | `netmanager_base` `frameworks/native/netconnclient/src/net_conn_client.cpp` `ProtectProcessNet` | 调用 `SetProtectFromVpn()` 后恒返回成功，因此 Promise 总在 1–2 ms 内 resolve |
| 生效位置 | `netmanager_base` `services/netmanagernative/fwmarkclient/src/netsys_sock_client.cpp` | `SetProtectFromVpn` 只置进程标志；标志仅在 libc `socket()` 的钩子 `HookSocket`（经 `ohos_socket_hook_socket`）中读取，对之后经 libc 创建的 IPv4/IPv6 socket 调用 `FwmarkClient::ProtectFromVpn(fd)` |
| Go 内核 | 固定工具链 `go/build/build.go`（`GOOS=openharmony` 满足 `linux` 构建约束）、`net/hook_unix.go`（`socketFunc = syscall.Socket`）、`syscall/zsyscall_linux_arm64.go`（`RawSyscall(SYS_SOCKET, …)`） | sing-box 的 socket 由直接系统调用创建，不经过 libc，钩子不运行 |

- 结论：`protectProcessNet` 保护的是调用之后经 libc `socket()` 创建的 socket，而非整个进程；Go 内核（sing-box，及同样以 Go 实现的 mihomo 等）的 socket 不在其内。用法与示例一致，差异只在连接对象，而源码表明该对象不被使用。
- 本核对不证明：ArkTS 网络栈或 C/C++ 经 libc 创建的 socket 在设备上确实受保护（未实测）；商业 HarmonyOS 构建与开源代码一致。
