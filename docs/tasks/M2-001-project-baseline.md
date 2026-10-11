# M2-001：正式工程与编译隔离

- 状态：in_progress（首个切片：工程骨架、Native 桥接库与单内核打包检查）
- 负责人：工程基线负责人
- 依赖：M1 技术结论（[M1 Go 复核](../reviews/2026-10-11-m1-go-review.md)）；许可证 GPL-3.0-or-later 与包名 `com.shpirt.proxypane` 已由产品负责人确定
- 关联：[架构](../architecture.md#模块布局实施时创建)的模块布局与[编译选择与版本](../architecture.md#编译选择与版本)；[ADR 0005](../decisions/0005-egress-protection-and-core-toolchain.md) 第 4 项（固定工具链）；[ADR 0007](../decisions/0007-control-channel-v2.md)

## 目标与范围

建立正式 HarmonyOS 工程 `apps/harmony/`（Stage 模型、API 26），按架构布局放置 Native 桥接 `native/bridge/` 与内核 `native/cores/sing-box/`，使每个安装包恰含一个由构建输入指定的内核，并能从固定输入重复构建。M1 探针中已验证的控制通道引擎移入 `native/bridge/`，探针改为引用同一份源码。

非目标：会话协调器、控制协议的正式实现与 UI（M2-002、M3）；正式签名与发布配置（M5）；Clash 家族内核（M4）。

## 验收

- [x] 正式工程可用固定 SDK 构建出 HAP，包名为 `com.shpirt.proxypane`（签名构建与手机装机冒烟见下方证据）。
- [x] 构建输入 `core` 只接受注册表中的具体 coreId；未知、未指定或无构建适配的值失败。产物只含所选内核的 Native 库，打包检查核对库清单与桥接的动态依赖（`DT_NEEDED`），未选内核不被链接或打包。
- [x] 控制通道引擎只有一份源码，位于 `native/bridge/`，主机测试随之迁移并通过；探针仍可构建。
- [x] 仓库提供一个本地 CI 入口（`scripts/ci.py`），运行仓库检查、脚本测试与 Native 主机测试；托管 CI（GitHub Actions）运行同一入口。
- [x] 依赖许可清单/SBOM 随构建产出（SPDX 2.3；许可证识别的范围与限制见证据表）。
- [x] 采样性能基线（启动、吞吐、RSS，含高并发拨号下的保护时延）后固定设备、阈值与测量方法（见[性能预算](#性能预算)）。
- [ ] 耗电基线与预算（需功耗计量设备）。

## 证据

| 验收项 | 命令或操作 | 结果 | 证据 |
| --- | --- | --- | --- |
| 输入校验 | `python3 apps/harmony/build.py --core <id> --core-artifacts <dir> --check-only`：sing-box + 固定产物；mihomo；`clash`；缺 ABI 声明的头文件；非 ELF 库；旧定版库 | `PASS`：固定产物通过；其余依次以“无构建适配”“未知内核”“缺 ABI”“非 AArch64 ELF”“非固定摘要”失败 | 本表 |
| 工程构建与打包检查 | `python3 apps/harmony/build.py --core sing-box --core-artifacts <可复现构建 d128cca5… 所在目录>` | `PASS`：HAP 只含 `libproxypane.so`、`libppsingbox.so`、`libc++_shared.so`；`libproxypane.so` 依赖 `libppsingbox.so` 且无其它内核 | 本表 |
| 打包规则的自动测试 | `python3 -m unittest scripts.tests.test_build_app`（合成 ELF 与 HAP） | `PASS`，8 项；分别去掉未选内核检查、内核依赖检查、库清单检查与 SONAME 检查后，对应测试各自失败 | `scripts/tests/test_build_app.py` |
| 控制通道引擎迁移 | `python3 native/bridge/tests/run_tests.py`；`python3 spikes/harmony-vpn/build_probe.py --mode singbox --singbox-artifacts <同上>` | `PASS`：8 组主机测试；探针以 `native/bridge/control/` 源码构建通过 | 本表 |
| 本地 CI | `python3 scripts/ci.py` | `PASS`：5/5 项主机检查 | 本表 |
| 托管 CI | GitHub Actions `ci`（ubuntu-latest，运行 `scripts/ci.py`），私有仓库首次推送 | `PASS`：5/5 项主机检查在 Linux 上通过 | 仓库 Actions 运行记录 |
| SBOM | 同上加 `--module-cache <可复现构建的 Go 模块缓存>`；`python3 -m unittest scripts.tests.test_sbom` | `PASS`：`proxypane-sing-box.spdx.json` 共 67 个包——应用桥接、sing-box（GPL-3.0-or-later，记录包内已剥离库的摘要）、Go 运行时与标准库、libc++ 及 63 个 Go 模块（MIT 23、BSD-3-Clause 15、GPL-3.0-or-later 10、Apache-2.0 10，其余 ISC、BSD-2-Clause、MPL-2.0、Unlicense、CC0-1.0 各 1），全部与 GPL 兼容；抽查 yamux、golang.org/x、grpc 等分类正确。8 项单元测试；去掉 MPL 优先匹配、兼容性门槛与无版本模块检查后，对应测试各自失败 | `scripts/tests/test_sbom.py` |
| 真机装机与运行 | 隔离副本中调试签名、构建、安装与 UI 读取 | `PASS`：手机启动并显示 sing-box / pp-box-0 / linked true | [正式工程装机冒烟](../evidence/2026-10-11-app-smoke.md) |

SBOM 的限制：许可证按模块根目录的许可证文件以文本模式识别，一个文件含多种许可证时只记录首个匹配（如 klauspost/compress）；应用自身许可证记为 `GPL-3.0-or-later`；不含 HarmonyOS 系统库（运行时由系统提供，不随包分发）。

| 性能基线 | 手机上两轮套接字驱动会话，见[性能基线证据](../evidence/2026-10-11-perf-baseline.md) | `PASS`（耗电 `NOT RUN`） | 证据文件 |

审查：按[记录分级](../workflow.md#记录分级)，公共接口与构建选择由独立复核。

## 性能预算

参考设备为手机 SGT-AL00（商业 HarmonyOS `7.0.0.109`、API 26），基线见[性能基线证据](../evidence/2026-10-11-perf-baseline.md)。预算在基线之上留出余量，作为 M2 起的回归门槛与 M5 发布前的硬性阈值；网络相关指标只在同一网络、同一时段内与当次基线比较。

| 指标 | 预算 | 测量方法 | 基线 |
| --- | --- | --- | --- |
| 启动到可服务（已授权，套接字驱动） | 每轮 ≤ 1.5 s | UI 从调用启动到收到 `created` 状态事件 | 0.81–0.85 s |
| 停止受理到终态 | ≤ 1.0 s | 控制通道 `stop` 到终态事件 | 0.21–0.43 s（[控制通道 v2](../evidence/2026-10-11-control-v2.md)、[手机平台](../evidence/2026-10-11-phone-platform.md)） |
| Extension 内存 | 空闲 ≤ 150 MiB；负载后 ≤ 180 MiB | Extension 进程 `VmRSS` | 105 MiB；112–117 MiB |
| 逐 socket 保护时延 | 50 个并发拨号下平均 ≤ 15 ms、最大 ≤ 100 ms，无超时 | 桥接从 Go 线程排队到回执的计时 | 平均 8.7–8.8 ms，最大 25–27 ms |
| 单流吞吐 | 不低于同网络、同时段基线的 80% | 20 MB 下载，经代理与直连各一次 | 家庭 Wi-Fi：代理 55–68 Mbit/s，直连 30–47 Mbit/s |
| 耗电 | 待定 | 待定（需功耗计量设备） | `NOT RUN` |

## 阻塞与下一步

- 调试签名与手机装机冒烟已完成，见上方证据；签名配置仅保留于被 Git 忽略的构建副本。
- 剩余：耗电基线待具备功耗计量设备；公共接口与构建选择的独立复核仍须完成，任务保持 in_progress。
- 下一步第一项动作：推进 M2-002 会话协调器与平台契约。
