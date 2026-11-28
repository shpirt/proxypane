# OHOS Go 1.26 工具链升级（`release-branch.go1.26` / `d7907da0`）验证记录

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 ID / 关联决策 | `2026-11-28-ohos-go-126-upgrade` / [ADR 0005](../decisions/0005-egress-protection-and-core-toolchain.md) |
| 操作人 / 时间 / 时区 | 集成与构建负责人 / 2026-11-28 16:03–16:11，Asia/Shanghai |
| 验证类型 | 可复现构建、主机严格 CI、正式打包/SBOM 与平板真机冒烟验证 |
| 工具链目标 | `https://gitcode.com/openharmony-sig/ohos_golang_go.git` 分支 `release-branch.go1.26`，提交 `d7907da022af654c5ddc24b49ecf639ed79b44a1`（`go1.26.7`） |
| 保持不变的内核 | `sing-box` `v1.14.0-beta.17`（`c82b9b8dc92e1495968a1e0835644e4ad6fc303b`，ABI `pp-box-2`） |
| 设备与系统 | 平板 WEB-W00，商业 HarmonyOS `7.0.0.111(SP12C00E111R5P4)` / API 26，家庭 Wi-Fi（`wlan0`）仅 IPv4 |
| 应用产物 | 正式未签名 HAP SHA-256 `c8ae70e582f198f371796104b0a33296432a22a13257bf539625d46ad0af5f77`（67 包 SBOM）；隔离签名调试副本 SHA-256 `261ec8d7e1884d49604e1baf5749906b65d3f0e4fe2ce0a8b89e4e62f769dfb3` |

## 场景与验收

| 检查项 | 命令或操作 | 预期观察 | 实际观察 | 结果 |
| --- | --- | --- | --- | --- |
| 1 两次独立可复现 `libppsingbox.so` 构建 | `spikes/sing-box/build_box.py` 两次独立工作目录构建，第二次传 `--expect-sha256` | 两次产物字节一致，ELF64 AArch64 DYN、`SONAME libppsingbox.so`、含 `pp-box-2` 声明 | 两次 SHA-256 均为 `aa0d9db1ceb5ff161175eb185320a03f906a9010844d937a470f0e6240e61039`（`matches expected`） | `PASS` |
| 2 主机严格 CI | `PP_CI_STRICT=1 python3 scripts/ci.py` | 9/9 主机检查通过 | 9/9 通过（0 `NOT RUN`） | `PASS` |
| 3 正式 HAP 与 SBOM 检查 | `python3 apps/harmony/build.py --core sing-box ...` | 单内核打包与 67 包 GPL 兼容 SBOM 通过 | `PASS package: core sing-box (aa0d9db1ceb5…)`，67 包 SBOM，未签名 HAP SHA-256 `c8ae70e5…` | `PASS` |
| 4 平板真机冒烟（`261ec8d7…`） | 连接 `pp-m3-routing` -> `日志` 探测 `https://www.baidu.com` -> `节点` 页签加载策略组 -> `Disconnect` 核查清理 | `vpn-tun` 建立、探针 200、`节点` 正常加载 `proxy-group`、断开后无残留进程与崩溃 | `vpn-tun` UP、`Probe: 200 ip=? 2349 bytes 203 ms`、`已加载 1 个策略组`（`proxy-group (selector)`）、`未连接`、`vpn-tun` 不存在、`:vpn` 退出、`0 crash logs` | `PASS` |

## 覆盖范围与限制

- 总体结论：**`PASS`**（限官方 `release-branch.go1.26` `d7907da0` 构建固定 `sing-box` `c82b9b8` 的可复现性、67 包 SBOM 与平板 Wi-Fi IPv4 冒烟验证）。
- 本次变更不涉及 `sing-box` 版本升级；IPv6、蜂窝网络与手机设备验证记为 **`NOT RUN`**。
