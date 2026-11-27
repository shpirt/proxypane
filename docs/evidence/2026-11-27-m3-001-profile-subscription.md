# M3-001 配置与订阅管理平板真机验证记录

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 ID / 任务 ID | `2026-11-27-m3-001-profile-subscription` / [M3-001](../tasks/M3-001-profile-subscription.md) |
| 操作人 / 时间 / 时区 | 应用与配置仓库负责人 / 2026-11-27 20:39–20:43，Asia/Shanghai |
| 验证类型 | 真机 |
| 设备 | 平板 WEB-W00（无线调试连接）；不替代手机复测 |
| 系统 | 商业 HarmonyOS `7.0.0.111(SP12C00E111R5P4)` / API 26 |
| 开发工具 | DevEco CLI，SDK 26.0.0 |
| 验证对象（源码） | 分支 `m3-001-profile-subscription`（未提交工作区快照，基线 `main` `c082675`） |
| 应用产物 | `com.shpirt.proxypane` 1.0.0（1000000），隔离签名调试副本（仅加签名配置与 `deviceTypes` 中的 `tablet`），SHA-256 `59842c71e2c3def1c032dd208181c21aa6d2623b24f42aecfc3de61db73b26fc` |
| 内核构建 | sing-box / sing-box，库 `337d9750…`（[注册表](../../config/cores.json)固定摘要），ABI `pp-box-1` |
| 安装方式 | `hdc install -r` 覆盖安装，保留应用数据与 VPN 授权 |
| 网络 | 家庭 Wi-Fi（`wlan0`），仅 IPv4 |
| 屏幕与前后台状态 | 亮屏、应用前台 |
| 进程与终止方式 | `entry`（`48556`）与 `:vpn`（`50355`）为独立进程；通过 UI `Disconnect` 正常停止 |
| 测试输入 | 合成无凭据 JSON（`pp-m3-n2-unknown` 含未知键 `my_secret_unknown_key`；`pp-m3-disposable` 为直连有效配置）；公共 HTTPS/HTTP 测试地址含占位查询参数（不记录具体测试站点之外的真实订阅凭据） |
| 对照与外部观察 | `devecocli ui layout`/`screenshot`、`hdc shell ps`/`ifconfig vpn-tun`、`hilog`（关键 Token 泄露计数检查）、`devecocli log --crash --bundle-name com.shpirt.proxypane` |

原始签名 HAP、合成配置、截图与 hilog 转储保存在 `private-evidence/2026-11-27-m3-001-profile-subscription/`。临时放入设备“下载”目录的 `.json` 文件均已删除并核对为 0 残留。

## 场景与验收

| 步骤 | 操作/命令 | 预期观察 | 实际观察 | 结果 |
| --- | --- | --- | --- | --- |
| 1 非 HTTPS 订阅拒绝 | 输入名称与 `http://` 含占位 token 的地址，点击 `Add sub` | 本地拦截且不泄露 token，清空输入框 | 显示 `Subscription failed: invalid_url: invalid_subscription_url`；`sub-url` 已清空；`hilog` 中占位 token 计数 `0` | `PASS` |
| 2a 真实 HTTPS 重定向拦截 | 输入 `https://baidu.com/?token=...`，点击 `Add sub` | 平台 `maxRedirects: 0` 或应用重定向策略拒绝/约束，不泄露 token | 显示 `Subscription failed: redirect_refused: redirect_blocked`（HarmonyOS `2300047`）；`hilog` 中占位 token 计数 `0` | `PASS` |
| 2b 真实 HTTPS 200 非 JSON 校验拒绝 | 输入 `https://www.baidu.com/?token=...`，点击 `Add sub` | 完成 TLS 建链与严格 UTF-8 解码，离线校验以 `invalid:json` 拒绝，不写入且不泄露 token | 显示 `Subscription failed: invalid_profile: invalid:json`；原选中档案不变；`hilog` 中占位 token 计数 `0` | `PASS` |
| 3 未知键诊断脱敏（M2-002 N2） | 导入 `pp-m3-n2-unknown`（`inbounds[0]` 含 `my_secret_unknown_key`） | 拒绝且不回显用户键名 | 显示 `Import refused: invalid_profile: unsupported:inbounds[0].unknown_field`；`hilog` 中 `my_secret_unknown_key` 计数 `0` | `PASS` |
| 4a VPN 连接期间拦截订阅 | 导入 `pp-m3-disposable` 并 `Connect` 至 `Connected`；尝试 `Add sub` | 拒绝并返回 `vpn_active_disconnect_required`，不发起网络请求 | 显示 `Subscription failed: vpn_active_disconnect_required: disconnect_before_profile_change` | `PASS` |
| 4b VPN 连接期间拦截删除 | 在 `Connected` 状态点击列表中 `Del` 按钮 | 拒绝并返回 `vpn_active_disconnect_required`，档案列表保留 | 显示 `Delete failed: vpn_active_disconnect_required: disconnect_before_profile_change`；`pp-m3-disposable` 保留 | `PASS` |
| 4c 断开后删除档案 | 点击 `Disconnect` 至 `ended`，再点击 `Del` | 断开释放后删除成功，列表与当前选中状态清空 | 断开后 `vpn-tun` 消失、`:vpn` 退出；点击 `Del` 后显示 `Profile deleted`、`Profile: none imported` | `PASS` |
| 5 崩溃日志核查 | `devecocli log --crash --bundle-name com.shpirt.proxypane` | 无新增崩溃日志 | `No crash logs found` | `PASS` |

## 覆盖范围

- 已覆盖：`http://` 本地拒绝、真实 HTTPS `maxRedirects: 0` 重定向拦截、真实 HTTPS 200 响应严格 UTF-8 解码与离线校验拒绝、URL 查询参数/Token 不写入 UI 与 hilog、M2-002 N2 未知键诊断脱敏、VPN 连接期间拦截订阅与删除、断开后正常删除与清理。
- 未覆盖项见下文。

## 结果与限制

- 总体结论：**`PASS`**（限上表已执行项）。
- 失败或异常：无。
- 本证据不证明：
  - 真实 HTTPS 端点返回合法 sing-box JSON 后完整落盘、手动更新（`Refresh`）成功升版、以及真机界面点击 `Rollback` 回退到上一修订的行为（本轮未自建外部合法 HTTPS JSON 订阅服务端；该路径已由 `tests/profile/manager.test.cjs` 与 `tests/profile/run_mutations.py` 12/12 覆盖）。
  - 经由 `resolveHttpsRedirect()` 完成多跳 HTTPS 重定向的真机路径（HarmonyOS `http` 模块在 `maxRedirects: 0` 时直接返回 `2300047` 错误码拦截重定向）。
  - 手机设备上的 UI 布局与交互。
- 尚未覆盖：具备可控 HTTPS JSON 测试端点后的订阅拉取成功/更新/回滚真机闭环、手机真机验证。
- 清理结果：`vpn-tun` 不存在，无 `:vpn` 进程，下载目录 0 个临时文件，无崩溃记录。
- 后续动作：完成主机检查与独立技术复核后合并 PR；后续具备测试 HTTPS JSON 端点时补测成功拉取、更新与界面回滚闭环。
