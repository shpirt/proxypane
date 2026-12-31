# 贡献指南

提交代码或文档前，请先阅读 [README](README.md)、[开发流程](docs/workflow.md) 与 [AGENTS.md](AGENTS.md)。

## 适用范围与原则

请先核对[项目状态](docs/status.md)和[路线图](docs/roadmap.md)，确认改动范围。所有贡献均视为按本项目的 [GPL-3.0-or-later](LICENSE) 许可提交。

## 开发环境准备

1. Fork 并克隆仓库。检出后在仓库根目录运行 `python3 scripts/git_guard.py install`，按[分支与提交](docs/workflow.md#分支与提交)创建开发分支。不要跳过钩子或改写已推送的提交。
2. 可运行 `python3 scripts/doctor.py` 查看主机工具和 SDK 环境变量的状态。它不执行发现的工具，缺少工具也不会改变退出码。不能据此判断 SDK 兼容性或应用能否构建。
3. 构建应用与本地签名见[构建指南](BUILD.md)。只改 Go 适配层可单独[准备开发模块](native/cores/sing-box/README.md#开发-go-适配层)。模拟器回归见 [UI 测试手册](tests/ui/README.md)。

## 隐私与许可硬性规范

- 按[安全策略](SECURITY.md#隐私与脱敏要求)和[提交前内容审查](docs/workflow.md#提交前内容审查)脱敏。测试、文档和注释一律使用占位值，禁止写入个人绝对路径或设备身份。
- 若修改或新增了 Go 依赖，必须同步审阅许可证原文并更新 [config/license-review.json](config/license-review.json)，确保构建期 SBOM 检查（[apps/harmony/sbom.py](apps/harmony/sbom.py)）通过。

## 提交前必须运行的检查

在仓库根目录执行仓库检查和差异检查。

```sh
python3 scripts/check.py
git diff --check
```

纯说明纠错可结合差异审查完成。修改代码后，运行 `python3 scripts/affected.py` 查看[按变更范围推荐的检查](docs/testing.md#按变更选择本地检查)。按[静态检查](docs/workflow.md#静态检查)准备工具后，运行 `PP_CI_STRICT=1 python3 scripts/ci.py` 可复现完整主机检查，任一项 `NOT RUN` 都会导致严格检查失败。涉及 ArkTS、相关工程配置或 DevEco 检查入口时，合并前还须按该节要求执行本地 DevEco 检查。

按[验收与收尾](docs/workflow.md#验收与收尾)在 PR 中分别记录静态检查、测试、构建与设备验证结果，只用 `PASS`、`FAIL`、`NOT RUN`，注明未执行原因。主机检查不能证明应用能构建或真机 VPN 可用。
