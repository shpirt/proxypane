# 真机验证：路由模式 `clash_mode` 热切换与 `NetConnection` 网络重置

- 日期：2026-12-01
- 分支：`m2-002-hot-mode-and-reset-network`
- 目标：验证 `规则` ↔ `全局` ↔ `直连` 在已连接状态下通过 `get_mode`/`set_mode` 控制协议热切换（不重启 `:vpn` 进程）以及 `HarmonyNetworkMonitor`（`GET_NETWORK_INFO` + 排除 `BEARER_VPN`）触发防抖 `sessionResetNetwork()` 的真机行为。
- 设备与环境：HarmonyOS 7.0 / API 26 真机（`SGT-AL00`，Wi-Fi 关闭，蜂窝 `rmnet0` 在线，内嵌 `sing-box v1.14.7` / `pp-box-3`）。

## 主机侧门禁与构建结果

- 严格模式主机测试与变异测试（`PP_CI_STRICT=1 ... python3 scripts/ci.py --with-mutations`）：`PASS`（`12/12` 检查通过，`17/17` profile 变异与 `91/91` session 变异均被拒绝）。
- 正式未签名包（`python3 apps/harmony/build.py --core sing-box ...`）：`PASS`（生成 67 包 SPDX SBOM，完成 `HarmonyNetworkMonitor.ets` 等 ArkTS 全量编译）。
- 真机签名包（`build/signed-app` 下 `devecocli build` + `hdc install -r`）：`PASS`。

## 真机验证结果

1. **导入与连接（`hot_mode_test.json`）**：`PASS`
   - 初始以 `规则` 模式连接，UI 显示 `已连接`（`Service: session Connected error=none`），`:vpn` 进程初始 PID 为 `57566`。
2. **`规则` → `全局` → `直连` → `规则` 全程热切换**：`PASS`
   - 点击 `全局`：提示 `已热切换路由模式：全局（未重启 VPN）`，`:vpn` PID 保持 `57566`（无 `onDestroy` 或重建）。
   - 点击 `直连`：提示 `已热切换路由模式：直连（未重启 VPN）`，`:vpn` PID 保持 `57566`。
   - 点击 `规则`：提示 `已热切换路由模式：规则（未重启 VPN）`，`:vpn` PID 保持 `57566`。
   - 修复说明：首轮验证曾发现 `规则` 初始连接时 `activeSessionPolicy.globalOutbound` 为空串而 UI 传入默认代理组名导致 `sameGlobalTarget` 误判回退重启；已在 [Index.ets](../../apps/harmony/entry/src/main/ets/pages/Index.ets) 以 `profileRouting.defaultGlobalOutbound` 对齐后复测全程热切换通过。
3. **`HarmonyNetworkMonitor` 与自触发循环检查**：`PASS`
   - `hilog` 中无 `netConnection register failed` 告警，会话建立后仅触发单次 `network reset ok`，无 `BEARER_VPN` 自触发循环。
4. **断开与清理**：`PASS`
   - 点击 `断开` 后 UI 回到 `未连接`（`Service: ended (last ending Idle error=none)`），`:vpn` PID `57566` 记录 `ending extension: released` 与 `onDestroy pid=57566` 并干净退出；临时测试文件与配置已清理。

## 边界与不证明

- 本次真机烟测在蜂窝网络（`rmnet0`）下使用本地 `selector` + `direct` 配置验证控制面热切换与 `:vpn` 进程零重启；未在同一轮次叠加真实远端代理节点流量对比或真机 Wi-Fi ↔ 蜂窝物理切网 `sessionResetNetwork()` 触发复测（20 轮物理切网基线已在 [2026-12-01 深度验证证据](2026-12-01-phone-ipv6-deep-verify.md) 记录）。
