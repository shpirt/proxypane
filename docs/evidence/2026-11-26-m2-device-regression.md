# M2-002 控制协议 v2 与平台/故障设备回归记录

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 ID / 任务 ID | `2026-11-26-m2-device-regression` / [M2-002](../tasks/M2-002-session-coordinator.md)、[M1 Go 条件 C1–C4、C6、C10](../reviews/2026-10-11-m1-go-review.md#进入-m2-的条件) |
| 操作人 / 时间 / 时区 | 会话与平台集成负责人 / 2026-11-26 23:46 至 2026-11-27 20:11，Asia/Shanghai |
| 验证类型 | 真机 |
| 设备 | 平板 WEB-W00（无线调试连接）；按[设备类型规则](../workflow.md#记录格式)在平板执行，不替代手机复测 |
| 系统 | 商业 HarmonyOS `7.0.0.111(SP12C00E111R5P4)` / API 26（较 M1/10-13 时 `7.0.0.109` 已系统更新） |
| 开发工具 | DevEco CLI，SDK 26.0.0 |
| 验证对象（源码） | 正式 Run 1：`main` `6a102f8`；正式 Run 2：`6a102f8` 加两项真机修正（`native/bridge/session/log_ring.cpp` 剥离 ANSI CSI 转义序列、`apps/harmony/entry/src/main/ets/pages/Index.ets` 先 `subscribe` 后 `start`）；故障构建分别在 Run 2 隔离副本上仅改动单个故障注入文件（差异已归档） |
| 应用产物 | `com.shpirt.proxypane` 1.0.0（1000000），隔离签名调试副本（仅加签名配置与 `deviceTypes` 中的 `tablet`）：Run 1 `9db2a105…252d`；Run 2 `19f45e96…d4d5`；Fault A（C4 拒绝保护）`4e93db8b…9557`；Fault B（C10 延迟保护）`488e5bcc…ce67`；Fault C（C2 `:vpn` SIGKILL）`dce2796f…31ac` |
| 内核构建 | sing-box / sing-box，库 `337d9750…`（[注册表](../../config/cores.json)固定摘要），ABI `pp-box-1` |
| 安装方式 | `hdc install -r` 覆盖安装，不卸载保留应用数据与 VPN 授权；实验结束后已重新安装干净的 Run 2 正式包 |
| 网络 | 家庭 Wi-Fi（`wlan0`），仅 IPv4，无蜂窝网卡、无全局 IPv6；该网络直连 `1.1.1.1` 超时，HTTP 探针改用可达域名 |
| 屏幕与前后台状态 | 亮屏、前台 UI；后台存活步骤按 Home 键退至后台 35 秒；另有 Fault B `:vpn` 进程跨夜存活 72,083 秒（约 20 小时）的连带观察 |
| 进程与终止方式 | `entry` 与 `:vpn` 为独立进程；包含常规 `Disconnect`、`aa force-stop` 连带终止、正式 Extension 空闲 10 秒自停、以及 Fault C `:vpn` 独立 `raise(SIGKILL)` |
| 测试配置 | 全部使用合成无凭据配置（不入库）：`pp-m2-refused`（含 `local` DNS）、`pp-m2-badcore`（含无效 cipher 与占位密码 `placeholder-not-a-secret`）、`pp-m2-direct`（direct + `223.5.5.5` UDP DNS + `sniff` + `cache_file.enabled`）、`pp-m2-exclude-self`（同上并设 `exclude_package: ["com.shpirt.proxypane"]`） |
| 对照与外部观察 | `devecocli ui layout`/`screenshot`、`hdc shell ps`/`ifconfig vpn-tun`、`hilog`（`PPStatus`、`ProxyPaneVpn`、`SendNetlinkMsgToKernel`）、`devecocli log --crash --bundle-name com.shpirt.proxypane`、系统浏览器（`com.huawei.hmos.browser`） |

原始产物（全部签名 HAP、单文件故障注入 `diff`、hilog 转储、截图与合成配置）保存在 `private-evidence/2026-11-26-m2-device-regression/`。为经系统文件选择器导入而临时写入设备“下载”目录的合成 `.json` 已全部删除并核对为 0 残留。

## 场景与验收

### 正式未修改产物回归（Run 1 & Run 2）

| 步骤 | 操作/命令 | 预期观察 | 实际观察 | 结果 |
| --- | --- | --- | --- | --- |
| 1 既有 v1 档案与拒收导入（Run 1） | 保留的旧档案 `pp-e2e-2` 点击 Connect；随后导入 `pp-m2-refused` | 旧格式档案拒绝启动且不建 TUN；含 `local` DNS 的配置在导入期被拒绝 | 旧档案启动 `:vpn` 后立即释放并退出，无 `vpn-tun`；`pp-m2-refused` 显示 `Import refused: unsupported:dns.servers[0].type`，原选中档案不变 | `PASS` |
| 2 内核启动失败清理（Run 1 & Run 2） | 导入 `pp-m2-badcore` 并点击 Connect | 不建或销毁 `vpn-tun`、`:vpn` 退出、不泄露密码或原始错误 | 均退出 `:vpn` 且无 `vpn-tun`，`hilog` 含占位密码计数为 `0`。Run 1 因先 `start` 后 `subscribe`，UI 显示 `Failed: server closed; state unknown`；Run 2 改为先 `subscribe` 后 `start`，UI 与 `PPStatus` 准确收到 `Service: ended (last ending Failed error=cleanup_failed reason=core_start_failed)` | `PASS`（Run 2 复验） |
| 3 控制协议 v2 状态事件、1 Hz 流量与 C1 路由（Run 1 & Run 2） | 导入 `pp-m2-direct` 并 Connect，读取 UI 与 `ifconfig`/`hilog` | 收到 `waiting Idle` → `Starting` → `Connected` 推送；`statistics.getIfaceRxBytes/TxBytes('vpn-tun')` 正常计数；`fe80::` IPv6 路由在 `7.0.0.111` 无 `-22` 错误 | `PPStatus` 依次收到实时推送；`vpn-tun` 为 `172.19.0.1/30`、MTU 1400；`traffic-text` 实测增长（`40B/212B` → `26497B/26650B` → `37545B/37794B`）；`SendNetlinkMsgToKernel` 为空（0 条错误） | `PASS`（C1 平台路由）；IPv6 流量 `NOT RUN` |
| 4 脱敏日志游标拉取（Run 1 & Run 2） | `Fetch`（`https://www.baidu.com`）后两次点击 `Pull logs` | 游标递增不重复、支持丢弃计数 | Run 1 拉取 `#1..#20` → `#4..#33`（不重复），但实机暴露 sing-box 彩色输出残余 `[36m`/`[0m`；Run 2 在 `SanitizeLogText` 剥离 ANSI CSI 后实机复验，输出干净的 `TRACE[0000]`/`INFO[0000]` | `PASS`（Run 2 复验） |
| 5 后台存活与断开/重连（Run 1，C6/C2） | 按 Home 后台 35 秒回前台 `Fetch`；`Disconnect` → 再 `Disconnect` → 再 `Connect` | 后台保持隧道与 `:vpn` PID；断开释放全部资源且幂等；二次连接启新 PID | 后台 15 s/35 s 时 `:vpn` 与 `vpn-tun` 保持，回前台 `Fetch` 返回 `200`（122 ms）；断开后显示 `ended (last ending Idle error=none)`、`Traffic: idle`、`Logs: none`、无 `vpn-tun`、`:vpn` 退出；二次断开不拉起进程；二次连接新建 `:vpn` PID | `PASS`（限 35 s、Wi-Fi） |
| 6 `entry` 强杀连带终止与正式空闲自停（Run 1） | 连接中 `aa force-stop` 主进程；另以 `aa start -a VpnAbility` 空闲拉起 | `entry` 死亡连带终止 VPN 与 `:vpn`；空转 10 秒后自停 | `force-stop` 2 秒内双进程消失、无 `vpn-tun`，重开显示 `Service: not connected`；空转 `:vpn` 于打开端点 10.001 秒后记录 `idle bound reached without start` → `ending extension: idle` → `onDestroy` 并退出 | `PASS` |
| 7 其它应用默认路由与 VPN DNS（Run 1，C3） | 导入 `pp-m2-exclude-self`（排除本应用）并 Connect，使用系统浏览器访问 `http://example.com` 与后台应用流量 | 未被排除的其它应用流量经 `vpn-tun` 默认路由与 `hijack-dns` 劫持 | 触发前 `vpn-tun` 为 `RX 0B / TX 544B`；触发后升至 `RX 16067B (183 pkts) / TX 13467B (192 pkts)`，`traffic-text` 显示实时速率；`Pull logs` 显示 `[dropped 20 earlier entries]` 及多条其它应用的 `hijack-dns` / `dns: exchange ...` 记录；断开后清理完成 | `PASS` |

### 隔离故障注入回归

| 实验 | 注入位置与行为 | 实际观察 | 结果 |
| --- | --- | --- | --- |
| Fault A（C4 平台保护错误与 UDP/UDP DNS 失败） | `HarmonyTunnel.protect()` 在调用 `connection.protect(fd)` 前抛出 `fault_inject_protect_rejected` | `ProxyPaneVpn` 多次记录 `fault-inject C4: reject protect fd=64`；`Fetch` 在 8023 ms 超时失败；`logs-text` 记录 `dial udp 223.5.5.5:53: platform protect failed: -6` 与 `listen udp4 :0: platform protect failed: -6`；`vpn-tun` `RX packets: 0`（无未保护回环）；`Disconnect` 正常释放 `vpn-tun` 与 `:vpn` | `PASS` |
| Fault B（C10 长期存活与阻塞断开） | `HarmonyTunnel.protect()` 延迟 3500 ms 后再调用 `connection.protect(fd)` | 连带观察到 `:vpn` 进程在 Wi-Fi 下持续存活 72,083 秒（约 20 小时，`rx=327.8 MB`、`tx=334.2 MB`），后续 `Disconnect` 正常释放。原计划的“保护延迟阻塞期间重叠点击断开”因脚本触发时序未落在 3.5 秒窗口内，未构成重叠验证 | 20 小时存活与断开 `PASS`；拨号阻塞重叠断开 `NOT RUN`（主机测试已覆盖） |
| Fault C（C2 `:vpn` 独立 `SIGKILL` 恢复） | `SessionOwner::RunStart()` 成功后 5 秒后台线程执行 `raise(SIGKILL)` | 会话 1 进入 `Connected`（`rx=75413B`），+5 秒 `:vpn` 被 SIGKILL（无 `onDestroy`）；`PPStatus` 立即进入 `Service: syncing (server closed); last session Connected error=none`，500 ms 后重连命中端点拒绝并转入 `Service: ended unexpectedly (last session Connected error=none)`、`Traffic: idle`、`vpn-tun` 消失；随后再次点击 `Connect` 成功以新 `:vpn` PID 恢复连接并正常 `Disconnect` | `PASS` |
| 崩溃日志核查 | 全程结束后检查 `devecocli log --crash --bundle-name com.shpirt.proxypane` | 无新增崩溃日志（`No crash logs found`） | `PASS` |

## 覆盖范围

- 已覆盖：控制协议 v2 状态/1 Hz 流量/脱敏日志游标/先订阅后启动、`:vpn` 独立 `SIGKILL` 恢复、`entry` 强杀连带终止、正式 Extension 10 秒空闲自停、C1 `7.0.0.111` `fe80::` 路由下发、C3 其它应用默认路由与 VPN DNS 劫持、C4 UDP/UDP DNS 平台保护失败不外发、C6 系统更新后 35 秒（及故障构建约 20 小时）存活、导入拒收与 `core_start_failed` 清理。
- 未覆盖项见下文。

## 结果与限制

- 总体结论：**`PASS`**（限上表已执行项；Fault B 阻塞重叠断开、IPv6 流量与蜂窝/切网项为 `NOT RUN`）。
- 失败或异常：Run 1 暴露的两处问题（sing-box 日志含 ANSI 颜色码、快速失败时后订阅丢终态事件）均已在代码修正后于 Run 2 复验通过；`pp-m2-badcore` 在 `core_start_failed` 时伴随 `error=cleanup_failed`，属 Go `sessionOwner.start()` 在 `create()`/`Start()` 前即置 `uncertain = true` 的预期行为（`core.stop()` 拒绝、`ResourceSessionDriver` 刻意跳过进程内 `tunnel.close()`，直接结束 Extension 由进程退出回收 `vpn-tun`）。
- 本证据不证明：
  - IPv6 实际流量承载、AAAA 解析与 IPv6 保护失败路径（当前测试网络无 IPv6）。
  - 蜂窝网络与 Wi-Fi/蜂窝切换（平板无蜂窝网卡）；飞行模式与无网恢复（无线调试连接下断网将中断调试通道，未执行）。
  - 正式应用首次授权弹窗与拒绝授权路径（平板已保留调试授权）、手机设备、`cache.db` 在沙箱私有目录中的实际文件落盘检查（仅观察到启用 `cache_file` 后正常启动）。
  - 拨号阻塞在平台保护期间的重叠断开与 C4 停止后会话门禁（真机窗口未命中，由主机测试覆盖；M1 [控制通道 v2 证据](2026-10-11-control-v2.md) 仅覆盖探针侧保护阻塞/超时与一次过期观察）。
  - 控制端点不同 uid 拒绝、100 次重连长稳、以及功耗/耗电基线。
- 尚未覆盖：手机真机回归（C1/C3/C6/C7）、蜂窝与 IPv6 网络环境下的 C1/C10 回归、功耗计量设备下的 M2-001 耗电基线。
- 清理结果：平板已重新安装干净的 Run 2 正式签名 HAP（`19f45e96…d4d5`），`vpn-tun` 不存在，无 `:vpn` 进程，下载目录 0 个临时文件，无崩溃记录。
- 后续动作：同步更新 [M2-002 任务记录](../tasks/M2-002-session-coordinator.md) 与[项目状态](../status.md)，记录 C2 客户端策略结论（保留 ArkTS `LocalSocket` + 超时丢弃重连），进入独立复核后合并。
