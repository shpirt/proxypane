# 单包双库按需加载 · HarmonyOS API 26

| 字段 | 内容 |
| --- | --- |
| 任务 | [M4-001 实验 A](../tasks/M4-001-dual-core-feasibility.md) |
| 问题 | 同一签名包能否携带两个独立 Go 库，UI 不加载内核，VPN Extension 仅加载请求的一种实现？ |
| 对象 | `e1d5c01` 的 harmony-vpn 模板叠加 [dual-core 探针](../../spikes/dual-core/README.md)。在探针目录执行 `shasum -a 256 *.ets *.cpp *.fixture CMakeLists.txt \| shasum -a 256` 的输入摘要为 `4b8f5e7c6d252dde256b1cd0c223dca67b22f9495ee7e8956cfc658f068c7e2e` |
| 签名调试包 | 94,381,930 字节，SHA-256 `fdb00c8432c8c82fb7d747fff138cea400bbb714899c4d7cd2cc4aa761aa9785`。按短期实验保留摘要，不保证重签复原 |
| 环境 | 手机 SGT-AL00，SGT-AL00B 7.0.0.130(SP6C00E130R3P3)；平板 WEB-W00，WEB-W00 7.0.0.111(SP12C00E111R5P4)。均为 API 26、无线 HDC，既有调试 VPN 断开，未执行网络转发 |
| 工具链 | macOS arm64，bootstrap Go 1.27.4，OHOS Go 1.26.7 `d7907da022af654c5ddc24b49ecf639ed79b44a1`，Native SDK 26.0.0.105，openharmony/arm64，c-shared |

## 固定输入

- sing-box v1.14.7，pp-box-6，复用已固定库，SHA-256 `c40cb9d683a6829e7cd5d84830946d87c70966f03fde4bca317df73849e53331`。
- [mihomo v1.19.35](https://github.com/MetaCubeX/mihomo/tree/af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0)，提交 `af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0`，无上游补丁。git archive HEAD 的 SHA-256 为 `33481f01961898f116919a0325b03c4dead3b82ef4947da5b9ae25bc2d678a09`，go.sum 为 `444b8a0ad78e0c9e1330ac649b3e8652de23ab4746e5ce4fc021331e677c660c`。上游 LICENSE 为 GPL v3 文本，完整依赖许可和发布审查 NOT RUN。
- libppmihomo.so SHA-256 `9d0a86cbf1990e8ac7ead2e441be1ee4b2342d0d182d1923a0db96a983e7d2e9`。用[构建脚本](../../spikes/dual-core/build_mihomo.sh)在同一工作区重复构建得到相同摘要。只编入实验入口可达的代码，包体不代表完整代理功能的大小。

## 观察

第一版直接调用 config.Parse，签名包摘要前缀 `155323a205a8`。两端 sing-box 通过，手机 mihomo 的 dlopen 返回空，第二次装载被拒，结果 FAIL。ELF 存在未解析的 config.temporaryUpdateGeneral，定义由 [executor](https://github.com/MetaCubeX/mihomo/blob/af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0/hub/executor/executor.go#L385) 提供。改用 executor.ParseWithBytes 并启用链接选项 -z defs。将入口改回原调用后，链接器报告相同符号未定义，负对照 PASS。原失败包未在平板继续尝试 mihomo。

最终包内 libnativeprobe.so 只依赖 N-API、hilog、libc++ 和 libc。两核各自只依赖 libc，桥及 libc++ 不包含 Go 运行时标识。两库 SONAME 和 ELF 映射内容与输入一致。[包检查](../../spikes/dual-core/verify.py) PASS。

每端串行执行 1、2、1、3、4、5、0。观察 PPDual 日志，按 PID 区分 UI 和 Extension。每次使用 dl_iterate_phdr 采样两个指定库，每轮前后由 HDC pidof 检查 Extension 不在运行。每端六个 Extension PID 各不相同，UI PID 全程不变。两端记录一致，以下是去掉设备信息的合并结果。

| 场景 | 首次采样 | 调用返回 a / b | 最终库映射 | 手机 | 平板 |
| --- | --- | --- | --- | --- | --- |
| UI 与空闲 Extension | 0 | 0 / 0 | 0 | PASS | PASS |
| 1 · sing-box 两轮，调用 PpBoxMetric 核对有效和非法编号 | 0 | 1 / -2 | 仅 sing-box | PASS | PASS |
| 2 · mihomo 解析固定 YAML，核对端口与版本 | 0 | 2 / -2 | 仅 mihomo | PASS | PASS |
| 3 · 故意查询缺失符号 | 0 | -4 / -2 | 仅 sing-box | PASS | PASS |
| 4 · 探针 ABI 返回 1，故意要求 2 | 0 | -5 / -2 | 仅 mihomo | PASS | PASS |
| 5 · 两线程竞争，两端均由 mihomo 赢得绑定 | 0 | -2 / 2 | 仅 mihomo | PASS | PASS |
| 0 · 最后复查 UI | 0 | 0 / 0 | 0 | PASS | PASS |

-2 表示首次装载前的原子绑定阻止了另一个请求。两端无额外隧道，探针运行后已停止。原应用未被覆盖。

## 结论与限制

A 在这两台设备的受测路径 PASS。可继续验证按白名单延迟加载。探针只调用固定入口，未运行真实代理、TUN、出口保护或正式应用的导入路径。库映射为离散采样，并发场景每端仅一次。人为等待进程消失不证明应用能自行判定退出。进程级锁能否跨 ArkTS 环境重建保持、快速切换时的退出判据留给 B，隔离校验和在线会话互不干扰留给 C。当前不将 mihomo 注册为可发布内核。
