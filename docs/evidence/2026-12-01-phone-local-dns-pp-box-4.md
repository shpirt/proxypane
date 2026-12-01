# 真机验证：`type: "local"` DNS（`harmonyLocalTransport` / `pp-box-4`）

- 日期：2026-12-01
- 分支：`m3-001-local-dns-transport`
- 目标：验证 HarmonyOS 平台 `type: "local"` DNS 传输（`harmonyLocalTransport` + `PpBoxSetLocalDns` + `HarmonyNetworkMonitor.collectPhysicalDnsServers()`）在真机蜂窝网络下通过受保护拨号器完成真实域名解析与探测。
- 设备与环境：HarmonyOS 7.0 / API 26 真机（`SGT-AL00`，Wi-Fi 关闭，蜂窝 `rmnet0` 在线，内嵌 `sing-box v1.14.7` / `pp-box-4`）。

## 主机侧构建与门禁结果

- 可复现核心库双次构建（`spikes/sing-box/build_box.py` `repro-box1147-pp4-a` / `repro-box1147-pp4-b`）：`PASS`（`libppsingbox.so` SHA-256 `fc27cfdb8dd6679c00f1e39f30e9c5ac31508bf11861319d0aeb9f18f47a5159`，两次构建字节一致）。
- 严格模式主机测试与变异测试（`PP_CI_STRICT=1 ... python3 scripts/ci.py --with-mutations`）：`PASS`（`12/12` 检查通过，`17/17` profile 变异与 `91/91` session 变异均被拒绝）。
- 正式未签名包（`python3 apps/harmony/build.py --core sing-box ...`）：`PASS`（`pp-box-4` 符号与 67 包 SPDX SBOM 校验通过）。
- 真机签名包（`build/signed-app` 下 `devecocli build` + `hdc install -r`）：`PASS`。

## 真机验证结果

1. **导入仅含 `type: "local"` DNS 的配置（`local_dns_test.json`）**：`PASS`
   - 配置仅含 `dns.servers = [{ type: "local", tag: "local-dns" }]`、`http_clients = [{ tag: "default" }]` 与 `route.default_domain_resolver = "local-dns"`。
   - `PpBoxCheckConfig` 离线校验通过，UI 显示 `Imported` 与 `当前配置：local_dns_test (r1, 430 B, ok)`。
2. **连接与物理网络 DNS 注入**：`PASS`
   - 点击连接后进入 `已连接`（`Service: session Connected error=none`）。
   - `ProxyPaneVpn` `hilog` 记录 `local dns updated count=4` 与 `network reset ok`，无 `collectPhysicalDnsServers unavailable` 告警或循环。
3. **真实域名解析与探测（`https://www.baidu.com`）**：`PASS`
   - `节点` 页签显示 `内核：sing-box (sing-box, ABI pp-box-4)`、`版本：v1.14.7 · 方言：sing-box-json`。
   - 对 `proxy-group`（`direct`）执行 `https://www.baidu.com` 测速：`测速完成：1/1 可达`，延迟 `259 ms`，连接页签观测到双向流量增长。
4. **断开与清理**：`PASS`
   - 点击断开后干净回到 `未连接`（`Service: ended (last ending Idle error=none)`），`:vpn` PID `33650` 记录 `ending extension: released` 与 `onDestroy pid=33650` 退出；临时文件与配置已清理。

## 边界与不证明

- 本次真机验证在蜂窝网络（`rmnet0`）下验证了 `type: "local"` DNS 经受保护 UDP socket 解析真实域名并完成端到端测速；未覆盖物理网卡 DNS 发生热变更时的在线切换、UDP 截断回退 TCP DNS 以及 Wi-Fi 环境下多物理 DNS 优先级。
