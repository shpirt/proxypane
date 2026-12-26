# 分应用自身包名修正与真机复测（M3-006）

- 日期：2026-12-26
- 设备：平板 `WEB-W00`（HarmonyOS `7.0.0.111`，API 26）
- 被测构建：分支 `fix/app-proxy-self-bundle` 工作区的签名 Debug 包（复用固定 `sing-box` `pp-box-7` 内核）。当时未记录源码与 HAP 摘要，R1–R6 不覆盖后续的名单计数和重载比较修正。
- 对照客户端：临时单进程单 UID 测试应用 `com.example.proxypane.lanclient`（`@kit.NetworkKit` `http.createHttp()`）
- 远端环境：隔离 `sing-box`（`route.final: "block"`，仅允许指定目的端与外网对照）+ `route_observer.py` 目的端 + 可控 HTTPS 订阅服务；防火墙临时放行仅限源地址白名单

## 背景与根因区分

- **已证实的设备现象**：在 `WEB-W00`（`7.0.0.111`）上保持 `stack: "system"` 不变时，`VpnConfig.trustedApplications`（`only`）是否包含应用自身包名直接决定了名单内应用的 TCP 转发结果——不包含自身时 `DNS +1 / TCP +0`，包含自身后 `lanclient` 与华为浏览器均恢复正常；`VpnConfig.blockedApplications`（`except`）包含自身时 `lanclient` 无法完成 TCP 转发。
- **高度可信的底层机制（未直接抓包）**：核对锁定版本 `sing-tun` 的 `stack_system.go`，`system` 栈在 `:vpn` 进程内创建本机 TCP listener 并改写目的地址后回注 `vpn-tun`，若 `:vpn` 自身不在 VPN 路由范围，SYN-ACK 回注路径无法进入隧道；`stack_mixed.go` 复用同一套 TCP 实现，而 `gvisor` 栈此前在 HarmonyOS 触发权限错误。因此保留 `stack: "system"`，在应用侧使用运行时 `selfInfo().bundleName` 自动管理自身包名（不硬编码包名，兼容用户自签自定义包名）。

## 修复与设计约束

- 仅约束最终生效的 `AppPolicy`（允许先导入含 `exclude_package: [self]` 的第三方配置，并允许手动「全部应用」覆盖）。
- `only`（`trustedApplications`）自动追加运行时自身包名并去重，其他应用上限为 `255`（平台总上限 `256`）。
- `except`（`blockedApplications`）显式拒绝自身包名（不静默剔除），其他应用上限保持 `256`；历史偏好中遗留的自身包名允许查看与删除，不静默改写，且在 `except` 模式下仍计入 `256` 总上限。
- 复用 `DerivationError` 与本地化映射传递 `unsupported:apps.self_excluded`、`unsupported:apps.limit_with_self`。

## 实测矩阵（R1–R6）

| 用例 | 场景 | 结果 | 关键观察与计数 |
| --- | --- | --- | --- |
| R1 | `only: [lanclient]`（不手动加自身） | `PASS` | UI 显示 `已选应用（1 / 255）` 及自动包含本应用提示；`http://198.51.100.1:18080/marker/<m>` 返回 `204`（`392 ms`，目的端 `+1`，代理 `+3`）；打开受限 UDP 端口后 `https://www.google.com/generate_204` 返回 `204`（`625 ms`，代理 `+6`） |
| R2 | `only: [com.huawei.hmos.browser]`（不手动加自身） | `PASS` | UI 显示 `已选应用（1 / 255）` 及提示；`http://198.51.100.1:18080/marker/<m>` 目的端 `+1`（代理 `+59`，日志确认两次到达） |
| R3 | `only: [com.huawei.hmos.clock]` | `PASS` | UI 显示 `已选应用（1 / 255）`；`lanclient` 请求 `198.51.100.1:18080` 超时（`err=2300028`，目的端 `+0`、代理 `+0`）；直连对照端点返回 `204`（`75 ms`，目的端 `+0`、代理 `+0`） |
| R4 | `except: [com.huawei.hmos.browser]` | `PASS` | UI 显式核对 `bypass` 名单含 `1` 项（`已选应用（1 / 256）`，非空）；`lanclient` 请求 `198.51.100.1:18080` 返回 `204`（`323 ms`，目的端 `+1`，代理 `+3`）；华为浏览器访问同一目的端 `+0` |
| R5 | `only: [lanclient]` 连接期间在线刷新 HTTPS 订阅 | `PASS` | `r1 → r2` 刷新成功（服务端 `n=2`，代理直连订阅端口 `18445`，无回环或卡死）；切至无效 JSON 后刷新失败并提示 `更新失败 · 配置内容不是有效的 JSON`，保留 `r2`（服务端 `n=3`） |
| R6 | UI 手输与配置排除自身拒绝 | `PASS` | `except` 模式手输自身包名在表单内被拒绝并提示「本应用无法加入绕过名单。」，名单保持 `0 / 256`；导入含 `exclude_package: [self]` 的配置在「跟随配置」下拒绝连接并提示「本应用需要使用 VPN 隧道，无法加入绕过名单。」，切换「全部应用」覆盖后连接成功 |

## 本地检查与变异测试

- `scripts/affected.py --base origin/main --run --local` 的 13 项主机检查全部 `PASS`，含 TypeScript ESLint 和 Python Ruff。整批结果为 `NOT RUN`（退出码 2），该命令未执行模拟器 UI 和人工验收项。平板实测另见上表。
- `scripts/ark_lint.py`：`PASS`（0 error）。
- 隔离 ArkTS Debug 编译：`PASS`（`BUILD SUCCESSFUL`）。
- `tests/session/run_mutations.py`：`PASS`（`64/64` 变异全部被对应断言拒绝）。

## 结论与限制

- **总体结论**：`PASS`。本次修正解决了 `stack: "system"` 下分应用 `only` 缺少自身包名导致的 TCP 无法转发问题，并显式拒绝 `except` 排除自身包名。结合[平板综合验收](2026-12-25-tablet-acceptance.md)与本轮复测，[M3-006](../tasks/M3-006-quality-audit.md) 的分应用转发与订阅计数验收项全部闭环。
- **未覆盖与限制**：
  - `R2` 中华为浏览器访问外网 `204` 发生于受限 UDP 端口开放前，开放后未在 `R2` 单独重跑该外网 URL（`198.51.100.1:18080` 已通过）。
  - `R4` 中华为浏览器绕过验证以目的端 `+0` 为证据，浏览器直连对照端点的成功访问为 `NOT RUN`，不能据此确认浏览器直连可用。
  - 本次被测版本中，若历史遗留的 `only` 列表已含自身包名，`AppProxyPage` 标题按其他应用计数显示 `1 / 255`，而首页与设置摘要卡片仍显示原始存储条目数（`2`）。
  - `WEB-W00`（`7.0.0.111`）上 `release + 调试证书` 控制套接字 `errno=13` 问题仍为独立平台差异，本轮真机结果来自 Debug 包。
  - 未直接抓包确认 SYN-ACK 的内核路由表项，因此底层回注机制表述为「高度可信」。
- **清理状态**：远端测试服务、临时目录及防火墙临时规则均已恢复基线；平板测试配置、临时测试应用与导出文件已删除，应用分流已恢复「跟随配置」，`0` 新崩溃；Mac 临时构建目录已删除。
