# M2-001：正式工程与编译隔离

- 状态：in_progress（独立复核 PASS，待补空闲资源与异常耗电风险基线）
- 负责人：工程基线负责人
- 依赖：M1 技术结论（[M1 Go 复核](../reviews/2026-10-11-m1-go-review.md)）；许可证 GPL-3.0-or-later 与包名 `com.shpirt.proxypane` 已由产品负责人确定
- 关联：[架构](../architecture.md#模块布局)的模块布局与[编译选择与版本](../architecture.md#编译选择与版本)；[ADR 0005](../decisions/0005-egress-protection-and-core-toolchain.md) 第 4 项（固定工具链）；[ADR 0007](../decisions/0007-control-channel-v2.md)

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
- [ ] 空闲资源与异常耗电风险基线（前台空闲、后台/熄屏、负载回落及断开回收，见[性能预算](#性能预算)）。

## 证据

开发构建与离线复验见 [sing-box 适配层的 Go 工程布局与缓存复用](../evidence/2026-12-31-sing-box-go-layout.md)。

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

SBOM 的限制：许可证按模块根目录的许可证文件以文本模式识别（规则与复核修正见下方[独立复核](#独立复核)）；应用自身许可证记为 `GPL-3.0-or-later`；不含 HarmonyOS 系统库（运行时由系统提供，不随包分发）。

上表各行的核验对象：输入校验、构建、SBOM 与冒烟行基于当时的固定产物 `d128cca5…`（`pp-box-0`）；M2-002 将固定产物改为 `337d9750…`（`pp-box-1`）后，单内核包检查与 67 项 SBOM 已在 M2-002 的内核失败所有权证据（该分支 `docs/evidence/2026-10-11-box-ownership.md`）中重新通过。本地与托管 CI 的项数随后续任务增加，以当前 CI 运行为准。

| 性能基线 | 手机上两轮套接字驱动会话，见[性能基线证据](../evidence/2026-10-11-perf-baseline.md) | `PASS`（耗电 `NOT RUN`） | 证据文件 |

审查：按[记录分级](../workflow.md#记录分级)，公共接口与构建选择由独立复核。

### 独立复核

首轮独立技术审查（只读，基于 `633b4a0`）结论为 `FAIL`：13 项发现，其中 1 项阻断；审查者的 8 个突变未被测试发现。处理如下，修正在分支 `m2-001-review-fixes`：

| # | 发现 | 处理 |
| --- | --- | --- |
| 1（阻断） | 许可证门槛可放行不兼容许可证：只取首个匹配，GPL-2.0 全文被记为 or-later，BSD-4、“Good, not Evil”、Commons Clause、MIT 后接 SSPL/GPL-2.0-only 均被误判 | 已修正：收集全部匹配；GPL 全文默认 `-only`，只有项目声明（剔除全文附录中的示例）才记为 or-later；附加限制条款一律不通过；一个文件含多种许可证时记为 AND 表达式，每项都兼容才通过。真实产物重新分类：klauspost/compress 与 sagernet/gvisor 由“Apache-2.0”更正为 `Apache-2.0 AND BSD-3-Clause AND MIT`，63 个模块全部通过 |
| 2 | `main()` 接线无测试 | 已修正：以伪 DevEco CLI 端到端测试固定/未固定、许可证与包检查失败、缺模块缓存与适配器、坏注册表 |
| 3 | 固定摘要未关联包内库 | 已修正：比对包内（已剥离）库与输入库的全部可加载段（屏蔽剥离改写的节表字段）；实测区分同一包装的新旧两版库 |
| 4 | 未固定构建看似正常通过 | 已修正：输出标记 `UNPINNED development build, not releasable` |
| 5 | 失败后 HAP 与 SBOM 仍留在原处 | 已修正：构建后的任何失败都删除二者 |
| 6 | ABI 只做子串匹配、未查导出符号与静态链接 | 已修正：去注释后匹配声明；输入与包内库都须在 `.dynsym` 导出声明的函数；桥接库内出现 Go 运行时即失败。非 Go 内核的静态链接检测随 M4-001 设计 |
| 7 | 注册表未校验；CMake 信任旧选择 | 注册表已校验（版本、重复 ID、必填字段、库名唯一、ABI 声明非空、摘要格式）。CMake 直接构建沿用 `.core-inputs` 的问题暂缓：IDE 内构建依赖它；发布构建只走 `build.py`，由 M5 发布门禁确认 |
| 8 | 模块缓存未与构建信息核对 | 已修正：缓存目录须符合构建信息中的 go.sum `h1:` 值，真实缓存 63/63 一致 |
| 9 | 构建信息取首个魔数 | 已修正：只接受 16 字节对齐且恰好一处可解析的块 |
| 10 | SPDX 缺 `created` | 已修正：取 `SOURCE_DATE_EPOCH` 或当前 UTC 时间 |
| 11 | `ci.py` 有 NOT RUN 时仍总计 PASS；严格模式只认 `"1"`；无测试 | 已修正：有 NOT RUN 时总结果为 `NOT RUN`；`PP_CI_STRICT` 只接受 0 或 1；裸工具名按 PATH 查找，找不到计为 `FAIL`；`scripts/tests/test_ci.py` 7 项，旧行为等 4 个突变均使测试失败 |
| 12 | 证据表的核验对象不明 | 已在上表下方注明各行的固定产物与重新核验位置 |
| 13 | sing-box 许可文件含名称使用的附加条款，注册表与 SBOM 未记录 | 已定（2026-10-12，见[章程](../project-charter.md)未决事项的 bundleName 行）：不以内核名称作品牌、不暗示关联；事实性说明与署名照常。注册表与 SBOM 的附加条款记录随 M5 第三方声明一并处理 |
| 注记 | 第二内核的 SBOM 只支持 Go；适配器字面量未与注册表核对；未随包分发第三方声明与 NOTICE；发布构建未拒绝空或浮动的固定值；Actions 以标签而非 SHA 固定 | 分别归入 M4-001（多语言 SBOM、适配器核对）与 M5-001（第三方声明、发布门禁、Actions 固定方式） |

修正后：`python3 -m unittest scripts.tests.test_build_app scripts.tests.test_sbom` 32 项 `PASS`；对照组（未改动副本）通过，审查者遗留的 7 个突变（G1–G6、G8）与针对新检查的 13 个突变均使测试失败；以真实固定产物 `337d9750…` 经 `build.py` 完整构建正式工程 `PASS`（包内库与输入一致、导出完整、桥接无 Go 运行时、SBOM 67 项且缓存摘要全部一致；因 `main` 仍固定旧产物而以未固定模式运行）。阻断项须由独立复核者复查后才可关闭。

复查（基于 `07cb075`）：第 1 项 `PASS`，修正 2–10、12 `PASS`。新提出三项应修：自由文本或改写的限制条款仍可通过（门槛实为短语拒绝表）、MPL 提前返回跳过同文件其它许可证、构建信息缺 go.sum 值时跳过缓存核对；另有对齐、包内导出与 `created` 的测试缺口。处理：许可证门槛改为**审阅清单**（[`config/license-review.json`](../../config/license-review.json)）——模块须与清单中的版本、go.sum 值、许可证文件名与摘要完全一致，分类器结果须与审阅结论一致且兼容；新增或变化的依赖在有人读过许可证并加入清单前一律失败。现有 63 个模块的许可证文件经首轮复核者与集成负责人逐一阅读，只含标准模板文本（两份为 Apache-2.0、BSD-3-Clause、MIT 拼接，blake3 为 CC0 法律文本）。分类器保留为交叉核对：MPL 与其它许可证一并收集，无法识别的 GPL 提及失败；缺 go.sum 值即失败。包内库的导出检查已删除：可加载段比对已覆盖 `.dynsym`。修正后 38 项测试 `PASS`，对照组通过，17 个突变（含复查者的 N3）均被拒绝；真实固定产物完整构建 `PASS`。

第二次复查（基于 `4a56e03`）：`PASS`——审阅清单连同摘要固定关闭第 1 项；第 2、3 项与 N3、N5、N15 均关闭，复查者独立核对 63 个条目的许可证文件摘要并抽读部分全文。注记：清单只覆盖模块根目录的许可证文件，子目录许可证与 PATENTS/NOTICE 经 `h1:` 间接固定（已写入清单说明）；模块版本变化时须重新审阅。独立复核结论为 `PASS`（第 11 项已另行修正，第 13 项已定）。

## 性能预算

参考设备为手机 SGT-AL00（商业 HarmonyOS `7.0.0.109`、API 26），基线见[性能基线证据](../evidence/2026-10-11-perf-baseline.md)。预算在基线之上留出余量，作为 M2 起的回归门槛与 M5 发布前的硬性阈值；网络相关指标只在同一网络、同一时段内与当次基线比较。

| 指标 | 预算 | 测量方法 | 基线 |
| --- | --- | --- | --- |
| 启动到可服务（已授权，套接字驱动） | 每轮 ≤ 1.5 s | UI 从调用启动到收到 `created` 状态事件 | 0.81–0.85 s |
| 停止受理到终态 | ≤ 1.0 s | 控制通道 `stop` 到终态事件 | 0.21–0.43 s（[控制通道 v2](../evidence/2026-10-11-control-v2.md)、[手机平台](../evidence/2026-10-11-phone-platform.md)） |
| Extension 内存 | 空闲 ≤ 150 MiB；负载后 ≤ 180 MiB | Extension 进程 `VmRSS` | 105 MiB；112–117 MiB |
| 逐 socket 保护时延 | 50 个并发拨号下平均 ≤ 15 ms、最大 ≤ 100 ms，无超时 | 桥接从 Go 线程排队到回执的计时 | 平均 8.7–8.8 ms，最大 25–27 ms |
| 单流吞吐 | 不低于同网络、同时段基线的 80% | 20 MB 下载，经代理与直连各一次 | 家庭 Wi-Fi：代理 55–68 Mbit/s，直连 30–47 Mbit/s |
| 空闲资源与异常耗电风险 | 无持续 CPU 空转、高频轮询/异常重试或资源持续增长；断开后进程与隧道回收 | 参考真机复用 `perf_capture.py` 采样 10–15 分钟（前台空闲 2 分钟、后台/熄屏 5 分钟、负载回落 2 分钟、断开重连 1–2 分钟）；异常时可选用 DevEco Profiler Energy 定位；商业设备无法读 `fd` 时如实记 `NOT RUN` | `NOT RUN`（不设绝对耗电量/续航预算，不作低功耗宣称） |

## 2026-12-07：启用 QUIC 构建

固定 sing-box 构建已加入 `with_quic`，更新对应内核摘要与新增依赖许可证清单；实际内核、HAP、SBOM 和相关测试结果见 [QUIC 构建证据](../evidence/2026-12-07-sing-box-with-quic.md)。

## 剩余与下一步

- 调试签名与手机装机冒烟已完成，见上方证据；签名配置仅保留于被 Git 忽略的构建副本。
- [独立复核](#独立复核)已完成。2026-12-25 产品负责人正式调整验收口径，取消外部功耗计量设备与绝对耗电量/续航预算，改为上表 10–15 分钟空闲资源与异常耗电风险基线；历史证据中的 `耗电 NOT RUN` 记录保持原样，不追溯改为 `PASS`。
- 日常主观感受不能替代受控采样。按[性能预算](#性能预算)完成参考真机的受控采样并经复核确认无持续异常耗电风险后，即可关闭本任务。
