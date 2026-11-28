# sing-box 稳定版升级（`v1.14.6` / `a713aee3`）验证记录

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 ID / 关联配置 | `2026-11-28-sing-box-1146-upgrade` / [cores.json](../../config/cores.json)、[license-review.json](../../config/license-review.json) |
| 操作人 / 时间 / 时区 | 集成与构建负责人 / 2026-11-28 16:16–16:31，Asia/Shanghai |
| 验证类型 | 可复现构建、许可证/SBOM 审查、主机严格 CI、突变对照、正式打包与平板真机冒烟验证 |
| 内核目标 | `sing-box` `v1.14.6`（`a713aee3058f97f3facc98e85244a3e73c82dca1`，ABI `pp-box-2`，标签 `with_clash_api,with_gvisor,with_utls`） |
| 适配调整 | `spikes/sing-box/box_session.go.fixture` 适配 `v1.14.6` 两处 `adapter` 接口变化：`OutboundGroup.Now()` -> `groupSelectedTag()`（`Selected("tcp")` / `Selected("udp")`）与 `PlatformInterface.ReadWIFIState(context.Context)` |
| 工具链 | 官方 `openharmony-sig/ohos_golang_go` `release-branch.go1.26`（`d7907da022af654c5ddc24b49ecf639ed79b44a1`，`go1.26.7`） |
| 设备与系统 | 平板 WEB-W00，商业 HarmonyOS `7.0.0.111(SP12C00E111R5P4)` / API 26，家庭 Wi-Fi（`wlan0`）仅 IPv4 |
| 应用产物 | 正式未签名 HAP SHA-256 `20ef4bfd41ab449a5e0ba7574076f608096a72e4fbac3502a842eef6f55f71ab`（67 包 SBOM）；隔离签名调试副本 SHA-256 `d7bde0590969e7a24e704d17fc6321f2cb7df9122c8594a96e1acf66d402985c` |

## 场景与验收

| 检查项 | 命令或操作 | 预期观察 | 实际观察 | 结果 |
| --- | --- | --- | --- | --- |
| 1 两次独立可复现 `libppsingbox.so` 构建 | `spikes/sing-box/build_box.py` 两次独立工作目录构建，第二次传 `--expect-sha256` | 两次产物字节一致，ELF64 AArch64 DYN、`SONAME libppsingbox.so`、含 `pp-box-2` 声明 | 两次 SHA-256 均为 `dc1260866895e215c68e9627bf85f458cbf539076227cd0db7739c91c6bdef42`（`matches expected`） | `PASS` |
| 2 依赖许可证与 SBOM 检查 | 逐一核验 18 个新增/变更 Go 模块许可证并更新 `config/license-review.json`，运行 `apps/harmony/build.py --core sing-box ...` | 全部模块为 GPL-3.0-or-later 兼容许可且无附加限制条款，单内核打包与 SBOM 通过 | 18 个模块（`MIT`/`BSD-3-Clause`/`Apache-2.0`/`GPL-3.0-or-later`）均通过；`PASS package: core sing-box (dc1260866895…)`，67 包 SBOM，未签名 HAP SHA-256 `20ef4bfd…` | `PASS` |
| 3 主机严格 CI 与突变对照 | `PP_CI_STRICT=1 python3 scripts/ci.py`、`tests/session/run_mutations.py`、`tests/profile/run_mutations.py` | 9/9 主机检查通过、74/74 + 15/15 突变拒绝 | 9/9 通过（0 `NOT RUN`）；74/74 会话突变拒绝；15/15 配置突变拒绝 | `PASS` |
| 4 平板真机冒烟（`d7bde059…`） | 连接 `pp-m3-routing` -> `日志` 探测 `https://www.baidu.com` -> `节点` 页签加载策略组 -> 受控切至 `global` 再探测 `baidu.com` -> `Disconnect` 核查清理 | `vpn-tun` 建立、`rule` 放行 200、`节点` 正常加载 `proxy-group`、`global` 经 `block-out` 阻断、断开无残留与崩溃 | `vpn-tun` UP、`Probe: 200 ip=? 2349 bytes 164 ms`、`已加载 1 个策略组`（`proxy-group (selector)`、`当前选中: block-out`）、`global` 返回 `Probe: failed Internal error 46 ms`、`未连接`、`vpn-tun` 不存在、`:vpn` 退出、`0 crash logs` | `PASS` |

## 覆盖范围与限制

- 总体结论：**`PASS`**（限 `sing-box` `v1.14.6` `a713aee3` 可复现构建、67 包 SBOM 许可审查、严格 CI/突变与平板 Wi-Fi IPv4 冒烟验证）。
- IPv6、蜂窝网络、保护覆盖专项与手机设备验证记为 **`NOT RUN`**。
