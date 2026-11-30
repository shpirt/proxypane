# ADR 0003：Clash 家族与具体实现分离

- 日期：2026-09-22
- 状态：accepted（优先级与发布门禁已由 [ADR 0010](0010-sing-box-first-and-optional-clash.md) 调整为可选后置扩展；若后续启用 Clash 接入，本文分层与兼容规则继续适用）
- 依据：[项目章程](../project-charter.md) 的 Clash 家族范围，包括 clash-rs、mihomo 等主要衍生实现
- 替代范围：[ADR 0001](0001-platform-and-core-boundary.md) 的仅 Go/mihomo 接入假设，以及 [ADR 0002](0002-config-compatibility.md) 的配置必须绑定单一 coreId 假设；原有平台分层、纯解析、资源与凭据策略继续有效

## 决定

产品支持 sing-box 与 Clash 两个家族，Clash 不作为 mihomo 的别名。初始 Clash 接入/验收目标包含 mihomo 与 clash-rs，后续主要衍生品按相同流程注册。先打通 sing-box 的顺序保留；mihomo 可先接入，但不能代表整个 Clash 家族的验收完成。

家族标识 `familyId` 与实现标识 `coreId` 分开：`clash` 表示兼容生态，`mihomo`、`clash-rs` 等才是可选构建实现。统一 ABI 不绑定 Go；每个实现独立验证语言运行时、FFI、TUN、socket 保护与生命周期。共同规则和控制 API 可以复用经过验证的兼容模块，不能假设原生嵌入方式也相同。

## 配置身份与兼容性

配置保留原始内容，并记录 `id`、来源、`familyId`、`format`、`dialect`、所需能力、更新时间和摘要。`sourceCoreId` 可以记录来源但不构成排他的执行绑定；启用配置时按目标 coreId/version 校验并生成实现专属派生配置。sing-box JSON 与 Clash YAML 不进行自动互转。

Clash YAML 的“共同配置”由版本化测试夹具和规则语义定义，不能仅因后缀是 YAML 或同属 Clash 就放行。纯解码阶段保留字段，再由目标实现检查规则类型、匹配顺序/动作、策略组、DNS、provider、协议及扩展选项。无法识别或兑现的必要字段在启动前给出诊断，不静默删除。

例如：只使用已验证共同规则的 Clash 配置应能在 mihomo 与 clash-rs 产物中分别校验和使用；含某实现专有扩展的配置在另一实现中必须明确拒绝或要求用户修改。跨实现复用不改写原件，之前某个实现校验通过的缓存结果不能用于另一实现或版本。

## API 与运行时

统一 CoreAdapter 的内部职责分为 ConfigAdapter、ControlAdapter 与 RuntimeAdapter。ControlAdapter 共享经过验证的 Clash 操作映射，并逐实现覆盖响应字段、错误、取消与流式事件差异。相同 HTTP 路径不保证行为一致，也不证明能够在 HarmonyOS 嵌入运行。

RuntimeAdapter 独立对接平台 TUN、出站 socket 保护、网络变化及资源释放；不能仅包装 Clash REST API 就声称完成内核接入。UI 与应用用例不感知 Go、Rust 或具体 HTTP 端点。

## 验收与代价

M4 对 mihomo 与 clash-rs 分别运行共同规则/控制操作测试和真机 VPN 测试；所有宣称支持的衍生实现使用同一流程。共同能力、实现扩展与待验证项分别记录，不承诺任意衍生版本全量互换。出现平台移植阻碍时明确记录该实现未完成，不能通过缩写成“Clash 已支持”绕过验收。

这会增加原生工具链与兼容矩阵维护，但能避免公共层只适合两个固定 Go 内核。具体职责与生命周期以 [架构](../architecture.md) 为准，版本依据见 [内核研究](../research/core-feasibility.md)。
