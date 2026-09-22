# ProxyPane

ProxyPane 是面向公众发布的 HarmonyOS 原生手机代理客户端，项目标识为 `proxypane`。当前开发基线选择 HarmonyOS 7.0 / API 26，待真机验证。最低版本按所需能力确定，HarmonyOS 6 不再是硬性兼容目标。支持 sing-box 与 Clash 兼容家族，后者包括 mihomo、clash-rs 等沿用 Clash 规则和控制接口的主要衍生实现。先打通 sing-box；每个安装包在编译时选择一个具体内核，通过统一接口隔离差异。

当前交付是**立项与工程治理基线**：范围、架构、执行任务、研究依据和文档检查已经建立；尚无可安装应用，尚未通过 HarmonyOS SDK 编译或真机 VPN 验证。准确进展见 [项目状态](docs/status.md)。

## 阅读入口

- [项目章程与首版范围](docs/project-charter.md)
- [架构与内核接口](docs/architecture.md)
- [Clash 家族、具体实现与兼容性](docs/decisions/0003-clash-family-compatibility.md)
- [进程通信与 API 26 基线](docs/decisions/0004-ipc-and-platform-baseline.md)
- [里程碑与任务依赖](docs/roadmap.md)
- [Agent 开发流程](docs/agent-workflow.md) / [AGENTS.md](AGENTS.md)
- [验证与发布门禁](docs/testing.md)
- [M0 立项验收](docs/reviews/2026-09-22-inception-audit.md)
- [HarmonyOS 可行性](docs/research/platform-feasibility.md) / [内核可行性](docs/research/core-feasibility.md)

## 当前可运行的命令

```sh
python3 scripts/check.py
python3 scripts/doctor.py
```

前者检查立项文档与 JSON；后者只读报告开发工具可见性。它们均不构建应用，不证明 VPN 可用。完整 Native/Go 工具链和构建参数须在首阶段实测后锁定，当前不提供未经验证的 Hvigor 命令。

## 开发起点

先执行 [VPN 平台验证](docs/tasks/M1-001-vpn-spike.md)、[Go 内核桥接验证](docs/tasks/M1-002-native-core-spike.md) 与 [控制 IPC 验证](docs/tasks/M1-004-ipc-spike.md)，再进入完整业务开发。平台权限、后台生命周期、TUN 描述符、出站流量排除 VPN 和原生 ABI 是首阶段必须取得的证据。

参考项目 deepseek-harness 的开发机制已整理到 [来源与取舍](docs/agent-workflow.md)，引用以项目名和项目内路径定位。本仓库未复制其业务代码或依赖体系。
