# 真机验证：白名单拾取（Allowlist Pick-Up）与离线 `PpBoxCheckConfig` 校验

- 日期：2026-12-01
- 分支：`m3-001-allowlist-pickup-checkconfig`
- 目标：验证 [SingBoxProfile](../../apps/harmony/vpn/SingBoxProfile.ts) 顶层/平台托管字段白名单拾取（`ignored:*` 显式说明）与导入/刷新时异步 `bridge.checkConfig`（`PpBoxCheckConfig`）离线内核校验在真机上的行为。
- 设备与环境：HarmonyOS 7.0 / API 26 真机（`SGT-AL00`，Wi-Fi 关闭，蜂窝 `rmnet0` 在线，内嵌 `sing-box v1.14.7` / `pp-box-3`）。

## 主机侧门禁与构建结果

- 严格模式主机测试与变异测试（`PP_CI_STRICT=1 ... python3 scripts/ci.py --with-mutations`）：`PASS`（`12/12` 检查通过，`17/17` profile 变异与 `88/88` session 变异均被拒绝）。
- 正式未签名包（`python3 apps/harmony/build.py --core sing-box ...`）：`PASS`（生成 67 包 SPDX SBOM）。
- 真机签名包（`build/signed-app` 下 `devecocli build` + `hdc install -r`）：`PASS`。

## 真机验证结果

1. **桌面跨平台配置白名单拾取导入与连接（`desktop_allowlist_test.json`）**：`PASS`
   - 测试配置包含 `ntp`、`services: []`、`log.output`、`inbounds` 中的 `mixed` 监听入站与第二个 `tun` 上的 `include_uid`/`route_exclude_address`、`experimental.clash_api`（含 `external_controller`、`secret`、`default_mode: "rule"`）以及 `experimental.cache_file.path`。
   - UI 导入未被拒绝，消息提示：`Imported; notes (9): ignored:ntp, ignored:services, ignored:log.output, ignored:experimental.clash_api.external_controller...`。
   - 点击连接后成功进入 `Connected`（`Service: session Connected error=none`，观测到双向流量 `rx=463B / tx=161B`），点击断开后干净回到 `未连接`（`Service: ended (last ending Idle error=none)`）。
2. **离线 `PpBoxCheckConfig` 拦截内核级无效配置（`invalid_core_test.json`）**：`PASS`
   - 测试配置使用 JS 派生层放行但内核不支持的 `outbounds[0].type = "nonexistent_protocol_xyz"`。
   - 导入阶段即被 `bridge.checkConfig` 离线拒绝，UI 错误横幅展示：`配置内核校验未通过（decode_config:_outbounds[0]:_unknown_outbound_type:_nonexistent_protocol）`。
   - `message-text` 与脱敏 `hilog` 记录：`Import refused: invalid_profile: core_check:decode_config:_outbounds[0]:_unknown_outbound_type:_nonexistent_protocol`。
   - 原已选中的 `desktop_allowlist_test` 配置保持选中与完整状态，未被覆盖。
3. **注记（`sing-box v1.14.7` `block` 出站）**：`sing-box v1.14.7` 仍内置编译 `protocol/block`，因此 `type: "block"` 在 `v1.14.7` 内核中被 `PpBoxCheckConfig` 正常接受，使用未知出站类型验证了离线内核拒绝路径。
4. **清理**：`PASS` — 已删除手机 `Download/` 目录下的临时测试配置，并在 UI 中删除测试配置条目，应用恢复干净未连接状态。

## 边界与不证明

- 本次真机烟测仅覆盖蜂窝网络（`rmnet0`）下的单次导入、连接、断开与无效出站类型离线拦截；未覆盖真机在线订阅下载刷新失败路径、Wi-Fi 切换、`clash_mode` 热切换（Slice 3 交付）或长时稳定性回归。
