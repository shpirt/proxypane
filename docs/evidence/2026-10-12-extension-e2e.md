# 正式 Extension 首次端到端 VPN 运行

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 ID / 任务 ID | `2026-10-12-extension-e2e` / [M2-002](../tasks/M2-002-session-coordinator.md)（Extension 组装切片）、[M2-003](../tasks/M2-003-config-storage.md)（正式应用接入、锁屏） |
| 操作人 / 时间 / 时区 | 会话与平台集成负责人 / 2026-10-12 22:09–22:23，Asia/Shanghai；产品负责人在运行前同意并停止了其它 VPN |
| 验证类型 | 真机 |
| 设备 | 平板 WEB-W00（Wi-Fi 调试连接）；按[设备类型规则](../workflow.md#记录格式)不在手机重复 |
| 系统 | 商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)` / API 26 |
| 开发工具 | DevEco CLI，SDK 26.0.0 |
| 验证对象（源码） | 运行 1：`e122dce`；运行 2：`e122dce` 加快照阶段修正（`ExtensionHost.snapshot` 在释放后报告 `ending`，已随本分支提交） |
| 应用产物 | `com.shpirt.proxypane` 1.0.0（1000000），调试签名副本：运行 1 `d32f1375…45ab`，运行 2 `4491f785…b889`。签名副本与正式工程只差签名配置和 `deviceTypes` 中加入 `tablet`（首版只面向手机，见[章程](../project-charter.md)） |
| 内核构建 | sing-box / sing-box，库 `337d9750…`（[注册表](../../config/cores.json)固定摘要），ABI `pp-box-1` |
| 安装方式 | `hdc install -r`；运行 2 覆盖安装保留了应用数据与 VPN 授权 |
| 网络 | 家庭 Wi-Fi，仅 IPv4；该网络直连 `1.1.1.1`/`1.0.0.1` 超时（见对照） |
| 屏幕与前后台状态 | 亮屏、应用前台；锁屏步骤中熄屏锁定 140 秒 |
| 进程与终止方式 | UI 与 Extension（`com.shpirt.proxypane:vpn`）为不同进程；两次会话各一个 Extension 进程，均经 UI 停止 |
| 测试配置 | 产品负责人现有的一个 VLESS（REALITY/Vision）出站 + `direct`；DNS 为受保护的 UDP `223.5.5.5`；运行 1：`1.0.0.1/32 → direct`、其余 `proxy`；运行 2：先 `sniff`，`www.cloudflare.com → direct`、其余 `proxy`。配置仅存私有目录 |
| 对照与外部观察 | UI 内 HTTP 探针请求 Cloudflare `/cdn-cgi/trace`，只比较返回的出口地址类别，不记录具体值；`hdc shell ifconfig`/`ps`、hilog（`ProxyPaneVpn`、`PPStatus`、netsys、appspawn）、`devecocli log --crash` |

原始 hilog、截图、探针结果、HAP 与配置保存在 `private-evidence/2026-10-12-extension-e2e/`。为经系统文件选择器导入，配置文件临时放入设备“下载”目录，导入后立即删除并核对（两次均为 0 个残留）。

## 场景与验收

| 步骤 | 操作 | 预期观察 | 实际观察 | 结果 |
| --- | --- | --- | --- | --- |
| 1 安装与启动 | 安装签名副本，启动 EntryAbility | 内核信息来自桥接 | `Core: sing-box (sing-box, ABI pp-box-1, linked true)`；VPN Extension 声明为独立进程 `:vpn` | `PASS` |
| 2 导入 | 页面“Import profile”→ 系统选择器选中文件 | 校验通过并成为选中配置 | `Profile: pp-e2e (r1, 1027 bytes, ok)`；运行 2 同样导入 `pp-e2e-2` | `PASS` |
| 3 首次授权与启动 | “Connect”：`startVpnExtensionAbility` → 弹窗点“允许” → 控制通道 `hello`、`start{op, profileRef}` | 授权后 Extension 只开端点；收到 start 才建 VPN | 端点打开约 0.46 s 后 UI 收到 `Starting`，再约 1.0 s 为 `Connected`；`vpn-tun` 地址 `172.19.0.1/30`、MTU 1400，已有其它应用流量经过 | `PASS` |
| 4 代理流量 | 探针 `https://1.1.1.1/cdn-cgi/trace`（`final: proxy`） | 200，出口为节点地址 | 两次运行均 `200`，出口与节点出口一致，与家庭出口不同 | `PASS` |
| 5 域名经 VPN DNS | 探针 `https://www.cloudflare.com/cdn-cgi/trace`（运行 1，`proxy`） | 名称经 VPN DNS 劫持解析后走代理 | `200`，出口为节点地址 | `PASS` |
| 6 直连流量（运行 1） | 探针 `https://1.0.0.1/…`、`http://1.0.0.1/…`（`direct`） | 200，出口为家庭地址 | 均约 5 s 后失败（Internal error）。对照：断开 VPN 后同一网络直连 `1.0.0.1` 与 `1.1.1.1` 都 8 s 超时，即该网络本身不可达，不能作为直连判据 | `NOT RUN`（目标不可达，改用步骤 7） |
| 7 直连流量（运行 2） | 探针 `https://www.cloudflare.com/…`，规则 `sniff` + 域名 `direct` | 200，出口为家庭地址 | `200`；出口与代理出口不同，且与断开 VPN 时同一请求的出口相同 | `PASS` |
| 8 锁屏 | 会话运行中按电源键锁屏 140 秒，每 20 秒采样；滑动解锁后再请求 | VPN 与两个进程保留，解锁后可用 | 每个采样点 `vpn-tun` 存在；UI 与 Extension PID 不变；解锁后代理与域名探针均 `200`，UI 仍为 `Connected` | `PASS`（限 140 秒、Wi-Fi） |
| 9 停止 | “Disconnect”：控制通道 `stop` | 终态快照后 Extension 结束、VPN 释放 | 运行 1：stop 后 222 ms 释放结算，`onDestroy`，进程以退出码 0 结束（stop 后共 260 ms）；运行 2：217 ms 结算，258 ms 退出。`vpn-tun` 消失。运行 1 的界面显示“状态未知”：回复快照仍为 `session Idle`；修正后运行 2 显示 `ended (last ending Idle)` | `PASS`（运行 1 的界面缺陷已修正并在运行 2 复验） |
| 10 一进程一会话 | 运行 2 再次连接 | 新会话在新 Extension 进程 | 新 PID 的 `:vpn` 进程；授权在覆盖安装后保留，无弹窗 | `PASS` |
| 11 停止后的再次停止 | 再点“Disconnect” | 不启动服务，只报告无端点 | `Service: not reachable (ended, or not started)`；无新进程 | `PASS` |
| 12 IPv6 路由 | 声明 IPv6 地址与 `::/0`（网关 `fe80::`） | 无路由下发错误 | hilog 无 `SendNetlinkMsgToKernel … -22`（[ADR 0008](../decisions/0008-ipv6-bypass.md) 中 `::` 网关的特征）；家庭 Wi-Fi 无 IPv6，IPv6 流量未测 | `NOT RUN`（流量）；路由下发无错误 |
| 13 崩溃记录 | `devecocli log --crash --bundle-name com.shpirt.proxypane` | 无 | 无崩溃记录 | `PASS` |

另见 hilog 中每次 VPN 创建时的系统日志：netsys `netlink read socket[...] failed, msgState=…` 与路由策略插件 `UpdateVpnRoutePolicy … failed to set up rgm vpn interface, ret = 1468`；两次运行均出现，流量未受影响。是否为系统常态未与其它 VPN 应用对比，只作记录。

## 结果与限制

- 总体结论：`PASS`（限上表）。存储中的配置经正式 UI 导入，由正式 Extension 读取、派生隧道计划与 sing-box 配置并建立 VPN；代理、VPN DNS 与直连流量按规则分流，锁屏 140 秒不影响会话，UI 停止后 Extension 进程结束且 VPN 释放。
- 失败或异常：运行 1 停止回复的快照阶段为 `session`，UI 无法确认服务已结束；已修正（`ending`），以主机测试与失败对照覆盖，运行 2 复验通过。
- 本证据不证明：IPv6 流量的承载或阻断（网络无 IPv6）；蜂窝与切网；拒绝授权；配置被拒绝、密钥不可用或内核启动失败时的设备行为（仅主机测试）；空闲自停在正式 Extension 上的行为（主机测试；设备证据为探针）；更长时间、未充电的锁屏；其它应用的流量去向（只观察到 `vpn-tun` 计数增长）；保护失败路径；手机与其它系统构建；系统界面上应用名仍为模板 `label`。
- 清理结果：两次会话均停止，`vpn-tun` 不存在；设备“下载”目录中的配置文件已删除；应用及其加密存储的测试配置留在平板上供后续回归；hilog 隐私开关未改动（该商业构建不支持切换）。
- 后续动作：IPv6、切网、拒绝授权与故障路径的设备回归仍在 M2-002 验收中；应用名与导入体验归 M3。
