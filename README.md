# ProxyPane

ProxyPane 是面向公众发布的 HarmonyOS 原生手机代理客户端，项目标识为 `proxypane`。开发基线为 HarmonyOS 7.0 / API 26（[ADR 0006](docs/decisions/0006-baseline-and-m1-scope.md)）。当前聚焦完整交付 `sing-box` 并完成全部应用功能；Clash 兼容家族（包括 `mihomo`、`clash-rs` 等沿用 Clash 规则和控制接口的主要衍生实现）保留为完整交付 `sing-box` 后的可选后置候选扩展（[ADR 0010](docs/decisions/0010-sing-box-first-and-optional-clash.md)、[ADR 0003](docs/decisions/0003-clash-family-compatibility.md)）。每个安装包在编译时选择一个具体内核，通过统一接口隔离差异。

仓库包含项目文档、正式工程骨架（`apps/harmony/`、`native/`）与 M1 技术验证探针（`spikes/`）。探针不是产品代码；验证结论与当前进度见[项目状态](docs/status.md)。

## 许可证

ProxyPane 以 [GNU 通用公共许可证第 3 版或任何更新版本](LICENSE)（GPL-3.0-or-later）发布。所含第三方组件及其许可证随每次构建列入 SPDX 清单（见[开发流程](docs/workflow.md#检查与证据)）。

## 阅读入口

- [项目章程与首版范围](docs/project-charter.md) / [路线图](docs/roadmap.md) / [项目状态](docs/status.md)
- [架构与内核接口](docs/architecture.md) / [决策记录](docs/decisions/)
- [开发流程](docs/workflow.md) / [AGENTS.md](AGENTS.md) / [验证与发布门禁](docs/testing.md)
- [HarmonyOS 可行性](docs/research/platform-feasibility.md) / [内核可行性](docs/research/core-feasibility.md)

## 当前可运行的命令

```sh
python3 scripts/ci.py
python3 scripts/doctor.py
```

前者运行全部主机侧检查（仓库规则、脚本测试与 Native 主机测试）；后者只读报告开发工具可见性。它们均不构建应用，不证明 VPN 可用。正式工程位于 `apps/harmony/`，构建入口与规则见[开发流程](docs/workflow.md#检查与证据)。探针的构建入口见 [HarmonyOS 探针](spikes/harmony-vpn/README.md)、[Go 构建探针](spikes/native-core/README.md) 与 [sing-box 构建](spikes/sing-box/README.md)。
