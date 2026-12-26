# 平板综合真机验收记录

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 ID / 任务 ID | `2026-12-25-tablet-acceptance` / [M3-001](../tasks/M3-001-profile-subscription.md)、[M2-002](../tasks/M2-002-session-coordinator.md)、[M3-016](../tasks/M3-016-log-diagnostics.md)、[M3-006](../tasks/M3-006-quality-audit.md)（[M2-001](../tasks/M2-001-project-baseline.md) 为 `NOT RUN`） |
| 操作人 / 时间 / 时区 | 项目维护者与自动化执行器 / 2026-12-25 / UTC+8 |
| 验证类型 | 真机（无模拟器替代） |
| 设备 | `WEB-W00` 平板（不含序列号） |
| 系统 | 商业 HarmonyOS `7.0.0.111(SP12C00E111R5P4)`，API 26 |
| 开发工具 | DevEco Studio SDK/API 26、`devecocli`、`hdc` |
| 验证对象（源码） | `f3bdb995d953502788b6f49e949de80ee1708af0`（仅 B1 异常终止使用隔离副本临时注入退出定时器，测后已删除并恢复干净包） |
| 应用产物 | `com.shpirt.proxypane` `0.1.7`（`1000009`）：未签名 Release 候选 HAP `93389d83153220756c62a637935f4930a8bbd8caa626b571a29d7f79ada207a5`（SPDX `845912c04656f96bd3996457189a9e0ed4ae4b925a68bdd02c9c8c1855cee17c`，76 包）；调试证书签名 Release HAP（`app.debug: false`）`1268a61c65e142df51cfc4ad6828cf06e5affc2b6efca5300b2f08d6407724b3`；同源调试证书签名 Debug HAP（`app.debug: true`）`e725374350051510cb922295bbc7b73033d0fc182174bdd94904aa69f2710cd3`；B1 单次故障注入 Debug HAP `a756013b461ba6defc3d379ff7c231125734d746b2f6042ef5f37e2b62003a5d`、3-shot 故障注入 Debug HAP `b2e6872d2c56386f621ea946219242141d2741b40364fafc68938d482e07541b`（均已测后删除）；临时单进程测试应用 `com.example.proxypane.lanclient` Debug HAP `484469e830e710fc9831bea7751b73d111aa00a6ab4d67e865c05f199c45f9be`（已卸载删除） |
| 内核构建 | `sing-box` `v1.14.7`（`36c518d82febfc36a2ce65ab5557ab14948e9afa`，`pp-box-7`）；固定库摘要 `ddc513112bdcbb62909534127ad8ce99beb4c2a26a979dc1bccbfbc3f0947a98`；上述 Release 与 Debug 签名包内 stripped `libppsingbox.so` 摘要均为 `4ad2597ef2877e5d14b3f4a3472ad3174a9fc41dc62bf4b48bba7d0affbabe8b` |
| 安装方式 | `hdc install -r`（Release 控制套接字对照另含卸载后全新安装与重新授权） |
| 网络 | Wi-Fi IPv4 家庭网络与受源 IP 临时白名单保护的远端隔离测试节点 |
| 屏幕与前后台状态 | 亮屏前台 |
| 进程与终止方式 | 常规 UI 断开、`aa force-stop` 浏览器/主应用冷重启，以及 B1 / 日志断链场景仅在 `:vpn` 内通过 `ProcessManager.exit(137)` 异常退出 |
| 测试配置 | 临时合成 HTTPS 订阅、本地直连配置与 Shadowsocks（`2022-blake3-aes-128-gcm`，临时随机密钥，`route.final: "block"`），测后均已删除 |
| 对照与外部观察 | [subscription_https.py](../../tests/device-fixtures/subscription_https.py)、[route_observer.py](../../tests/device-fixtures/route_observer.py)、隔离 `sing-box` 入站日志、脱敏导出 ZIP 审计、HiLog；私有原件归档 ID 为 `2026-12-25-tablet-acceptance` |

## 场景与验收

### 1. 可控 HTTPS 订阅修订闭环与服务端计数（M3-001、M3-006，Release 包）

在受信任证书的临时 HTTPS 端点上运行三个有界 `subscription_https.py` 实例（仅放行测试网络源 IP），记录逐次请求计数。

| 步骤 | 操作 | 实际观察 | 结果 |
| --- | --- | --- | --- |
| 单订阅修订闭环（`s1`） | 依次返回 `r1 → r2 → bad → r2`，在 `bad` 失败后执行 `aa force-stop` 冷重启再重试 | `s1` 共记录 5 次请求（`r1 → r2 → bad → r2 → r2`）；失败时保留 `r2`，冷重启后仍为 `r2` 且无手动回滚入口；恢复 `r2` 后清除错误 | `PASS` |
| 混合「全部更新」 | `s1` 升 `r2`、`s2` 返回 `bad`、`s3` 保持 `r1` | 服务端计数：`s1: +1 (r2)`、`s2: +1 (bad)`、`s3: +1 (r1)`；仅 `sub-2` 显示失败 | `PASS` |
| 针对性重试失败项 | 恢复 `s2` 返回 `r2` 后仅刷新 `sub-2` | 服务端计数：`s2: +1 (r2)`、`s1: +0`、`s3: +0`；错误清除，无重复拉取；0 新崩溃 | `PASS` |

### 2. Release 与 Debug 控制套接字建立对照

对比同源同内核（stripped `libppsingbox.so` 摘要完全一致）且均使用调试证书签名的 Release 与 Debug 包。

| 构建模式 | 安装方式 | 实际观察 | 结果 |
| --- | --- | --- | --- |
| Release（`app.debug: false`，调试证书） | 覆盖安装（`install -r`）与卸载后全新安装（新 UID `20020222`，重新点允许授权） | `:vpn` 均稳定报 `bind/listen control socket errno=13`（`EACCES`），无法建立控制通道 | `FAIL` |
| Debug（`app.debug: true`，调试证书） | 覆盖安装 | 控制端点正常打开，`Control status connected`，`vpn-tun` 正常建立 | `PASS` |

对照[手机 Release 启动准入证据](2026-12-25-release-vpn-admission.md)：手机 `SGT-AL00`（`7.0.0.130`）上 `release + 调试证书` 已通过；本平板 `WEB-W00`（`7.0.0.111`）上同组合报 `errno=13`，且全新安装仍复现。本记录不臆测未证实的系统策略或 SELinux 根因。因上述限制，后续场景 3–6 在同源同内核的干净 Debug 包上完成。

### 3. 隔离分应用路由归因：华为浏览器与独立单进程应用对照（M3-006，Debug 包）

使用单个远端隔离 `sing-box`（仅将目标路由至回环 `route_observer.py`，`route.final: "block"`），先用 `com.huawei.hmos.browser` 执行双端归因与字面 IP 镜像对照，再新建独立单进程测试应用 `com.example.proxypane.lanclient`（`allowMultiProcess: false`、`uid: 20020223`，每次请求期间 `ps -ef` 均确认单进程，使用 `@kit.NetworkKit` `http.createHttp()`）执行同等对照。

#### 3a. 华为浏览器（`com.huawei.hmos.browser`）

| 用例 | 配置 / 应用分流模式 | DNS `answer` | 代理 UDP `15353` | 代理 TCP `18080` | 目的端 `arrival` | 结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 正对照 1（`m1`） | `allow` / `跟随配置`（`all`） | `+1` (A) | `+1` | `+1` | `+1` | `PASS` |
| 名单内 1（`m2`） | `allow` / `仅代理指定: [browser]` | `+1` (A) | `+1` | `+0` | `+0` | `FAIL` |
| 名单内 2（`m2b`，强停浏览器后） | `allow` / `仅代理指定: [browser]` | `+1` (A) | 复用（`+0` 新建） | `+0` | `+0` | `FAIL` |
| 名单外（`m3`，强停浏览器后） | `allow` / `仅代理指定: [clock]` | `+0` | `+0` | `+0` | `+0` | `PASS` |
| 负对照（`m4`，强停浏览器后） | `block` / `跟随配置`（`all`） | `+1` (A) | `+1` | `+0` | `+0` | `PASS` |
| 正对照 2（`m5`，强停浏览器后） | `allow` / `跟随配置`（`all`） | `+1` (A) | `+1` | `+1` | `+1` | `PASS` |

`m2b` 期间 ProxyPane 连接页显示 `活跃 0 / 已关闭 20`（全部为 `UDP · block · 0s`）。字面 IP 镜像对照（跳过目标 DNS 查询）：

| 用例 | `VpnConfig` 字段 | 目标 URL | 代理 UDP `15353` | 代理 TCP `18080` | 目的端 `127.0.0.1:18080` |
| --- | --- | --- | --- | --- | --- |
| T1 | `trustedApplications: [browser]` | `http://10.255.255.1:18080/marker/diag-t1` | `42` 包（被 `block`） | `0` | `0` |
| T2 | `trustedApplications: [browser]` | `http://198.51.100.1:18080/marker/diag-t2` | 持续 | `0` | `0` |
| T3 | `blockedApplications: [browser]` | `http://10.255.255.1:18080/marker/diag-t3`（含 T2 恢复页 `198.51.100.1`） | 持续 | `+2`（两者均命中） | 到达（路径非预设 `/marker/00000001`，记 `incomplete`/`ignored`） |

`bm dump` 与 `ps -ef` 观察到：`com.huawei.hmos.browser` 主进程（父 `appspawn`）运行于 UID `20020054`，而 `nwebspawn` 派生的 `:gpu` 与 `:render` 子进程运行于动态隔离 UID（观察到 `20100171`–`20100261`）。

#### 3b. 独立单进程应用（`com.example.proxypane.lanclient`，UID `20020223`）

| 用例 | 模式（`VpnConfig` 字段） | 目标 URL | DNS `answer` Δ | 目的端 `arrival` Δ | 代理 UDP `15353` Δ | 代理 TCP `18080` Δ | 客户端结果 | 结果 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | `all`（均不设） | `http://<m1>.route.test:18080/marker/<m1>` | `+1` (A) | `+1` | `+1`（`0→1`） | `+1`（`0→1`） | HTTP `204` | `PASS` |
| S2 | `only: [lanclient]`（`trustedApplications`） | `http://<m2>.route.test:18080/marker/<m2>` | `+1` (A) | `+0` | `+1`（`3→4`） | `+0`（`1→1`） | `err=2300028`（超时） | `FAIL` |
| S2b | `only: [lanclient]`（`trustedApplications`） | `http://10.255.255.1:18080/marker/<m2>` | `0`（字面 IP） | `+0` | `0`（`4→4`） | `+0`（`1→1`） | `err=2300028`（超时） | `FAIL` |
| S3 | `only: [clock]`（`trustedApplications`） | `http://<m3>.route.test:18080/marker/<m3>` | `+0` | `+0` | `+0`（`4→4`） | `+0`（`1→1`） | `err=2300006` | `PASS` |
| S4 | `except: [lanclient]`（`blockedApplications`） | `http://<m4>.route.test:18080/marker/<m4>` | `+0`（`1 ignored`） | `+0` | `+1`（其他应用后台查询） | `+0`（`1→1`） | `err=2300006` | `PASS` |
| S4b | `except: [lanclient]`（`blockedApplications`） | `http://10.255.255.1:18080/marker/<m4>` | `+0` | `+0` | `+1`（其他应用后台查询） | `+0`（`1→1`） | `err=2300028`（超时） | `PASS` |

- **对照结论（修正早期过强归因）**：
  - 静态核对 `apps/harmony/vpn/HarmonyVpnConfig.ets` 确认 `only` 直接映射 `trustedApplications`、`except` 直接映射 `blockedApplications`，无反向映射。
  - **在单进程单 UID 应用上**，`all`（S1）、`only` 名单外（S3）与 `except` 名单内（S4/S4b）均符合预期，**但 `only: [lanclient]`（`trustedApplications`）仍复现 `DNS +1 / TCP +0`（域名 S2 与字面 IP S2b 均为 `FAIL`）**。
  - 这表明 `trustedApplications` 下 TCP 未进入 VPN **并非仅由**多进程 / `nwebspawn` 隔离 UID 引起；而 `except`（`blockedApplications`）在单进程应用上可正确排除 DNS 与 TCP（S4/S4b），但在多进程华为浏览器上仍观察到 TCP 进入 VPN（T3），**两者可能涉及平台侧不同的选路/UID 匹配行为**。
  - 设备无 `ip` 命令且不可读 `/proc/<pid>/fd`，因此不直接断言 TCP 套接字的实际 UID 或平台内部规则，也不完全排除应用侧/配置侧其他尚未观察到的因素。上述现象同时解释了[2026-12-12 在线验收](2026-12-12-m3-006-online.md#分应用与实际请求)的同类失败。

### 4. 持续新拨号并发断开与 `cache.db` / 工作目录清理核查（M2-002，Debug 包）

平板 shell 无 `curl`/`nc`/`python3`，改用 4 线程持续通过 `aa start -A ohos.want.action.viewData -U http://<unique>.load.test:18081/ping` 发起新建 TCP/UDP/DNS 拨号，期间触发正常 UI 断开。

| 轮次 | 断开前 `:vpn` PID | 并发入站（期间 / 增量） | DNS / HTTP 增量 | 停止耗时 (s) | 断开后 `:vpn` 与 `vpn-tun` | 结果 |
| ---: | ---: | --- | --- | ---: | --- | --- |
| 1 | `42329` | `38 / 39` | `11 / 3` | `0.63` | 已退出 / 已消失 | `PASS` |
| 2 | `42915` | `43 / 47` | `10 / 4` | `0.62` | 已退出 / 已消失 | `PASS` |
| 3 | `43252` | `39 / 41` | `10 / 4` | `0.63` | 已退出 / 已消失 | `PASS` |
| 4 | `43627` | `36 / 39` | `9 / 4` | `0.61` | 已退出 / 已消失（UI 采样位于 `断开中` 过渡帧，第 5 轮立即可连接） | `PASS` |
| 5 | `44047` | `48 / 51` | `8 / 4` | `0.59` | 已退出 / 已消失 | `PASS` |
| 6 | `44544` | `51 / 51` | `5 / 5` | `0.61` | 已退出 / 已消失 | `PASS` |

- 第 6 轮后重连正对照 `PASS`（`:vpn` PID `45026`，`vpn-tun` 建立，入站增量 `28`，DNS `2`、HTTP `2`）。
- `cache.db` 落盘与删除清理核查 `PASS`：
  - 连接期在应用沙箱 `profile-store/cores/sing-box/<profile-id>/cache.db` 确认活跃文件（`32768` 字节）。
  - 补测（直连配置 `m2-dir-check.json`，`:vpn` PID `4536`）：连接期确认 `profile-store/cores/sing-box/6dba478f-845e-4efa-a1fd-b3bb889c98e0/cache.db`（`32768` 字节）；断开并在 UI 删除配置 1.5 秒后复查沙箱，`profile-store/cores/sing-box/` 与 `profile-store/profiles/` 均完全为空。
- 0 新崩溃（最新崩溃记录仍为 `2026-12-12` 的 `0.1.3 / 1000003`）。

### 5. 在线热切、并发 `reload()`、日志导出脱敏审计与断链缓存（M3-016，Debug 包）

| 步骤 | 实际观察 | 结果 |
| --- | --- | --- |
| 在线模式热切（`规则 → 全局 → 规则`）与节点热切（`proxy-a → proxy-b → proxy-a`） | `:vpn` 保持同一 PID `45026`，`vpn-tun` 保持建立，无断开或崩溃 | `PASS` |
| 取消与确认诊断导出（顺序脱敏审计） | 取消后下载目录留存 `0` 个 ZIP；确认保存 `8268` B ZIP，沙箱 `temp/` 与 `cache/` 无残留 `.zip`；`summary.txt`（`585` B，`Kernel coverage: complete`，内核 `458` 条、进程 `188` 条）、`kernel.log`（`58730` B）、`process.log`（`10244` B）均 `key_hits=0`、`server_ip_hits=0` | `PASS` |
| 离线只读缓存与清空显示 | 断开后进入运行日志显示 `连接已结束 · 只读` 及缓存条目；点击「清空当前显示」后清空并提示 `已清空当前显示` | `PASS` |
| 并发造流下真实配置 `reload()` 与同步导出（补测） | 4 线程 `ping` 造流（40 次 `.load.test`，不抢前台焦点）期间切换 `m316-a → m316-b → m316-a`：`:vpn` 保持同一 PID `6147`，`vpn-tun` 持续建立（RX `716` / TX `727`）；`process.log` 记录两次 `Profile reload requested → Profile reloaded`，`kernel.log` 记录两次原地 `sing-box started`（`0.07s`/`0.06s`）。并发造流且 `auto-logs-toggle` 开启时导出 ZIP（`13165` B，`summary.txt` `586` B、`Kernel coverage: complete`、`kernel.log` `106072` B / `801` 行含 `180` 条 `.load.test`、`process.log` `10202` B / `199` 行含 `4` 条 reload 事件），沙箱 `temp/` 与 `cache/` 残留 `.zip` 为 `0` | `PASS` |
| 日志浏览与导出弹窗期间真实异常断链（补测，3-shot 故障包 Shot 3） | `:vpn`（PID `12548`）在导出确认弹窗打开期间 `exit(137)`（`0` 行 `onDestroy\|released\|release_done`），UI（PID `11571`）无崩溃并平滑切换至 `连接已结束 · 只读`（保留缓存日志）；确认离线导出生成有效 ZIP（`2353` B，`summary.txt` `590` B、`Kernel coverage: cache only`、`kernel.log` `240` B / `3` 行、`process.log` `10930` B / `212` 行），沙箱 `0` 残留 `.zip` | `PASS` |

0 新崩溃。

### 6. 仅 `:vpn` 异常终止恢复与原进程直接重连（M3-001 B1，隔离故障注入 Debug 包）

在隔离副本 `VpnAbility.onCreate()` 末尾临时注入 `ProcessManager.exit(137)`（先以单次包验证 Shot 1 异常退出与无锁删配置，再以 3-shot 计数包 `b2e6872d...` 在**同一存活 UI 进程**上完成 Shot 1 异常退出 → 删配置 → Shot 2 直接重连），不修改主仓库或干净包：

| 条件 | 实际观察 | 结果 |
| --- | --- | --- |
| 1. 仅 `:vpn` 异常终止（无正常停止清理） | Shot 1：`VPN_PID_1 = 11880` 在 `6s` 后以 `code:137` 退出，`vpn-tun` 消失；过滤 HiLog 查 `onDestroy\|released\|release_done` 为 `0` 行 | `PASS` |
| 2. UI 主进程持续存活且 PID 不变 | Shot 1 连接前、连接中、异常退出后、删除配置后、Shot 2 重连及断开后，`UI_PID` 始终为 `11571` | `PASS` |
| 3. 不依赖正常停止或最终状态事件识别结束 | `11571` HiLog：`LocalSocket closed by peer` → `Control status syncing` → `LocalSocket connect failed value=2301111` → `Control status service_ended` → `Service ended unexpectedly`；界面恢复 `connect-btn` | `PASS` |
| 4a. 存活原 UI 进程无锁报错完成配置操作 | 不重启 `11571` 直接删除 `m316-b`，提示 `配置已删除` 且无 `vpn_active_disconnect_required` | `PASS` |
| 4b. 存活原 UI 进程不重启直接重新连接 | 不重启 `11571` 直接点击连接 `m316-a`（Shot 2）：拉起新 `:vpn`（`VPN_PID_2 = 12016 != 11880`），`vpn-tun` 稳定保持超过 `10s`，随后正常断开（`released → onDestroy`） | `PASS` |

## 覆盖范围

- 已覆盖：可控 HTTPS 订阅修订与服务端逐次计数、Release 与 Debug 控制套接字建立对照、华为浏览器与独立单进程应用的隔离分应用对照（含字面 IP）、6 轮持续新拨号并发断开 + `cache.db` 落盘与删除后工作目录清理、在线模式/节点热切、并发造流下真实配置 `reload()` 与同步导出脱敏审计、导出弹窗期间异常断链切换只读与离线导出、仅 `:vpn` 异常终止 4 项条件（含同 PID 原进程直接重连）。
- 未覆盖：`M2-001` 10–15 分钟空闲资源采样、`/proc/<pid>/fd` 读数（设备无权限）、手机端及商店发布签名包复验、`trustedApplications` 单进程 TCP 未进入 VPN 的平台根因定位。

## 结果与限制

- 总体结论：
  - `PASS`：M3-001（HTTPS 修订闭环、B1 全部 4 项条件含原进程重连）、M2-002（6 轮持续新拨号并发断开、`cache.db` 落盘与删除后工作目录清理）、M3-016（在线热切、真实配置 `reload()`、并发日志浏览与导出脱敏审计、导出弹窗期间异常断链与离线缓存）、M3-006 HTTPS 服务端计数、单进程与浏览器 `all` / 名单外绕过 / 单进程 `except`。
  - `FAIL`：`WEB-W00`（`7.0.0.111`）上 `release + 调试证书` 控制套接字 `errno=13`；`only`（`trustedApplications`）模式下无论是华为浏览器还是独立单进程应用（`lanclient`，UID `20020223`）均复现 DNS UDP 进入 VPN 而 TCP 未进入 VPN（域名与字面 IP 均复现）；华为浏览器 `except`（`blockedApplications`）模式下 TCP 仍进入 VPN。
  - `NOT RUN`：`M2-001` 空闲资源与异常耗电风险采样、`/proc/<pid>/fd` 读数（设备无权限）、手机端与商店发布签名包复验。
- 本证据不证明：
  - Debug 包上的结果不替代公开发布前商店/Release 签名包的准入门禁。
  - 6 轮持续新拨号并发断开只证明受测负载下的停止与资源回收行为，不能宣称已命中 OS `protect()` 阻塞竞态。
  - 分应用路由异常结论限于 `WEB-W00`（`7.0.0.111`）受测范围；因无 `ip` 命令且不可读 `/proc/<pid>/fd`，不直接断言 TCP 套接字的实际 UID 或系统内部规则，也不完全排除尚未观察到的其他应用/配置因素。
  - `cache.db` 落盘与删除清理不代表已验证长期 RSS 或 100 轮启停稳定性。
- 清理结果：远端测试进程、临时目录及源 IP 白名单临时防火墙规则均已清理并核对恢复基线，无残留监听；平板测试配置、下载文件、临时单进程应用 `com.example.proxypane.lanclient` 与导出 ZIP 均已删除，沙箱 `profile-store/profiles/` 与 `profile-store/cores/sing-box/` 为空，`:vpn` 不存在且 `vpn-tun` 已消失，应用分流已恢复 `跟随配置`；临时故障注入副本已删除，干净 Debug 包已恢复；0 新崩溃。
- 后续动作：
  - [M3-001](../tasks/M3-001-profile-subscription.md)、[M2-002](../tasks/M2-002-session-coordinator.md)、[M3-016](../tasks/M3-016-log-diagnostics.md) 可结项。
  - [M3-006](../tasks/M3-006-quality-audit.md) 保留进行中，跟进 `trustedApplications`（`only`）在单进程及多进程应用上 TCP 未进入 VPN 的平台行为与产品提示/规避方案。
  - [M2-001](../tasks/M2-001-project-baseline.md) 待后续补跑 10–15 分钟空闲资源采样。

## 勘误（2026-12-26）

- 上文第 `3a` 节中 `T3`（标注为 `blockedApplications: [browser]`）在切换至「绕过指定应用」模式时，独立的 `bypass` 名单为空（`0 / 256`，实际等效于 `all` 全应用接管），因此该用例**未充分确认实际生效的绕过名单，不足以证明华为浏览器存在 `except` 绕过异常**。
- 原 `T3` 表格与记录保持原样留存。后续已在[分应用自身包名修正与真机复测](2026-12-26-app-proxy-self-bundle.md)中显式确认 `bypass` 名单含 `1` 项（`com.huawei.hmos.browser`）后重跑 `except` 对照（`R4`），并完成 `only` 自动包含自身包名后的全套复测。
