# 贡献指南

感谢关注和参与 ProxyPane！在提交代码或文档前，请先阅读 [README](README.md)、[开发流程](docs/workflow.md) 与 [AGENTS.md](AGENTS.md)。

## 适用范围与原则

- **目标平台**：HarmonyOS 7.0 / API 26+（`arm64-v8a`），手机与平板自适应。
- **当前范围**：优先完善 `sing-box` 内核与全部应用功能；Clash 家族适配为后续可选扩展，不阻塞当前主线。
- **许可证**：本项目采用 [GPL-3.0-or-later](LICENSE)。所有贡献均视为在同一许可证下提交。
- **结果真实性**：报告测试或验证结果只使用 `PASS`、`FAIL`、`NOT RUN`，跳过不计为通过；宿主机检查通过不代表真机构建或网络可用。

## 开发环境准备

1. Fork 本仓库并创建开发分支（分支命名需符合 [开发流程](docs/workflow.md#分支与提交)，例如 `fix/...`、`m2-002-session-coordinator`、`chore/...`、`docs/...`）。
2. 安装本地 Git 提交守卫：

```sh
python3 scripts/git_guard.py install
```

3. 要构建应用或运行 UI 测试，请按[构建复用与清理](docs/workflow.md#构建复用与清理)准备固定内核。已有匹配产物时直接复用。用[隔离的 UI 测试包](tests/ui/README.md)在专用模拟器验证，手机和平板串行执行。
4. 请勿使用 `--no-verify` 跳过钩子，也不要改写已推送的公共提交历史。

## 隐私与许可硬性规范

- **严禁提交**订阅地址、节点凭据、服务器真实域名/IP、签名私钥、证书密码、设备序列号或未脱敏网络日志；测试与文档示例一律使用占位值。
- **严禁在文档或代码注释中写入个人绝对路径**（如 `/Users/...`、`/home/...`、`C:\Users\...`）。
- 若修改或新增了 Go 依赖，必须同步审阅许可证原文并更新 [config/license-review.json](config/license-review.json)，确保构建期 SBOM 检查（[apps/harmony/sbom.py](apps/harmony/sbom.py)）通过。

## 提交前必须运行的检查

从仓库根目录执行 `python3 scripts/check.py` 和 `git diff --check`。按[验收与收尾](docs/workflow.md#验收与收尾)确定需要的验证。纯说明纠错可结合差异审查完成，代码改动按[变更范围](docs/testing.md#按变更选择本地检查)补充相关测试。

按[静态检查](docs/workflow.md#静态检查)准备工具后，可用 `PP_CI_STRICT=1 python3 scripts/ci.py` 在本地复现完整主机检查。按需选测不改变[合并所需的 CI](docs/workflow.md#分支与提交)。涉及 ArkTS、相关工程配置或 DevEco 检查入口的改动，合并前还须按静态检查要求执行本地 DevEco 检查并在 PR 中记录结果。

若改动涉及 HarmonyOS UI、VPN Extension 或 Native 代码，请在 PR 说明中如实列出真机或模拟器的构建与运行结果（若未运行请明确标注 `NOT RUN`）。
