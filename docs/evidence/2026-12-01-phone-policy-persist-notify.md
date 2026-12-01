# M3-002 手机端能力矩阵、策略持久化与强杀通知清理验证记录

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 ID / 任务 ID | `2026-12-01-phone-policy-persist-notify` / [M3-002](../tasks/M3-002-mobile-ui.md) |
| 操作人 / 时间 / 时区 | UI 与应用集成负责人（含产品负责人手工深色模式核验）/ 2026-12-01 21:19–21:30，Asia/Shanghai |
| 验证类型 | 真机 |
| 设备 | 手机 SGT-AL00（USB 连接；已脱敏，不含序列号） |
| 系统 | 商业 HarmonyOS `7.0.0.111(SP12C00E111R3P3)` / API 26 |
| 开发工具 | DevEco CLI，SDK 26.0.0 |
| 验证对象（源码） | 分支 `m3-policy-persist-and-release-prep`（基线 `main` `fc5e881`） |
| 应用产物 | Run 1：正式未签名 HAP `d3b8d6a0affe54086c65aeec77bab1874e8599f7a720365c3efd120c7124eab2`（67 包 SBOM），隔离签名副本 `8b0b2a3b2ec7dbe025d70119256f3715654a9a6382f4d6cef2cea4b2a2075f39`；Run 2（修正 `Index.ets` 启动竞态后）：正式未签名 HAP `1b4ab0ee65c17d1d1e44a68cb7b4444fecf57392496d1b0108bd03b361240b26`（67 包 SBOM），隔离签名副本 `63c0011e7a89f83869372f4b08a24ca2bbf61991a8bb861248497acc9e19c5b5` |
| 内核构建 | sing-box / sing-box，`libppsingbox.so` SHA-256 `dc1260866895e215c68e9627bf85f458cbf539076227cd0db7739c91c6bdef42`（`v1.14.6`），ABI `pp-box-2` |
| 安装方式 | `hdc install -r` 覆盖安装，保留应用数据与 VPN 授权 |
| 网络 | 蜂窝网络（`rmnet0` 激活，WLAN 关闭） |
| 屏幕与前后台状态 | 亮屏前台；含 `aa force-stop` 强杀后冷启动复测，以及产品负责人真机深色模式手工核验 |
| 测试输入 | 合成直连测试配置 `pp-m3-persist.json`（`223.5.5.5` UDP DNS + `direct-out` + `sniff` + `hijack-dns`） |
| 对照与外部观察 | `uitest dumpLayout`、系统剪贴板、`:vpn` `ps -ef`、`ifconfig vpn-tun`、`hilog` |

原始脱敏汇总保存在本地 `private-evidence/2026-12-01-phone-policy-persist-notify/summary.txt`（不入库）。

## 场景与验收

| 步骤 | 操作/命令 | 预期观察 | 实际观察 | 结果 |
| --- | --- | --- | --- | --- |
| 1 12/12 能力统计核验（Run 1） | 导入 `pp-m3-persist.json`，在 `日志与关于` 点击 `#copy-diag-btn` 核对剪贴板 | 诊断报告显示 `能力统计: supported=12 unverified=0 unsupported=0` | `已复制脱敏诊断报告`；剪贴板文本确认为 `能力统计: supported=12 unverified=0 unsupported=0` | `PASS` |
| 2 `aa force-stop` 强杀重开通知清理（Run 1） | `rule + profile` 连接成功后确认通知 `1001` 展示，随后执行 `aa force-stop com.shpirt.proxypane` 并重新拉起 `EntryAbility` | 强杀后 `:vpn` 与 `vpn-tun` 退出；重开后 `reconcileStartup` 自动取消残留通知 `1001` 且界面为 `未连接` | 强杀后 `:vpn` 为 `0`、`vpn-tun: No such device`；重开后界面显示 `未连接`，`hilog` 记录 `On notification cancel`、`Remove ntf ... proxypane_vpn_1001`、`Delete ntf ... proxypane_vpn_1001` | `PASS` |
| 3 策略持久化跨进程重启（Run 1 → 修正 → Run 2） | 切至 `direct` + `prefer_ipv6` 后执行 `aa force-stop` 并重启，核查按钮高亮与诊断报告；Run 1 暴露启动竞态后在 `Index.ets` 修复并发 `loadInitialState`/`runAttach` 门禁并在 Run 2（`63c0011e…`）复测 | 重启后仍保持 `direct`（`#FF2563EB`）与 `prefer_ipv6`（`#FF0F766E`），诊断报告显示 `策略: routing=direct dns=prefer_ipv6` | Run 1 暴露 `runAttach` 同步置 `connectBusy=true` 导致 `loadInitialState` 跳过恢复（`FAIL`）；修正 `Index.ets` 后 Run 2 重启确认 `#mode-direct-btn` 与 `#dns-prefer6-btn` 保持激活色，剪贴板诊断报告为 `策略: routing=direct dns=prefer_ipv6 notification=enabled` 与 `supported=12 unverified=0 unsupported=0`，随后复位为 `rule + profile` | `PASS`（Run 2 复验） |
| 4 深色模式真机核验 | 产品负责人于 2026-12-01 在手机端切换深色模式手工核验界面 | 深浅色语义资源显示清晰，无裁切或对比度异常 | 产品负责人实机确认：深色模式界面显示正常、无异常问题 | `PASS`（产品负责人手工确认） |
| 5 清理与崩溃核查 | UI 删除 `pp-m3-persist` 并清理下载/临时文件，核查 `hilog` | 0 临时残留、0 崩溃、`vpn-tun` 与 `:vpn` 为 0 | 下载目录与 `/data/local/tmp` 0 残留，`wlan0` 无 IPv4，`vpn-tun: No such device`，`:vpn` 为 `0`，`hilog` 中 `proxypane` `cppcrash`/`jscrash`/`appfreeze` 为 `0`（`/data/log/faultlog/faultlogger/` 对 `shell` 权限受限，记 `NOT RUN`） | `PASS`（限 `hilog` 崩溃核查） |

## 覆盖范围与限制

- 总体结论：**`PASS`**（涵盖 12/12 能力统计、`aa force-stop` 强杀重开清理残留通知 `1001`、路由/DNS 策略跨进程重启持久化、产品负责人手机深色模式手工核验与清理）。
- 本证据不证明（记为 **`NOT RUN`**）：
  - `/data/log/faultlog/faultlogger/` 目录直接读取（`shell` 权限受限）。
  - 针对真实代理多节点切换的 `SessionPreferences` 运行态跨重启回放（主机单测与 86/86 突变测试已覆盖 `SessionPreferencesStore` 序列化读写与边界；真机端已验证同套存储链路跨重启持久化 `SessionPolicy`）。
