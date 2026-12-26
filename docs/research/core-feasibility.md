# 内核可行性与选型依据

## 当前依据

- HarmonyOS 的连接归属能力、停用 Linux 进程查询的依据和移动客户端对照见[进程查询调研](harmony-process-lookup.md)。
- 正式 sing-box 的版本、构建标签和摘要见[内核清单](../../config/cores.json)，工具链与重建步骤见[源码构建](../../README.md#从零源码构建)，默认网络补丁与回归范围见[内核构建说明](../../native/cores/sing-box/README.md#会话包装受控数据路径)。出口保护采用[逐 socket 保护](../decisions/0005-egress-protection-and-core-toolchain.md)。
- mihomo 仍有离线资源与状态副作用待验证，见 [M4-001 恢复条件](../tasks/M4-001-dual-core-feasibility.md#恢复条件)与[校验位置研究](dual-core-validation.md)。

## 立项与 M1 调查

初查日期为 2026-09-22，当时仅核对公开源码和 Git 对象。以下各阶段的上游分支、工具链与实验结果仅适用于所列基线。

选型按家族与具体实现分开：sing-box 为首个接入目标，Clash 家族优先评估 mihomo，clash-rs 作为备选。具体声明见 [ADR 0003](../decisions/0003-clash-family-compatibility.md)。

## 已证实事实索引（M1）

固定 sing-box 候选在 API 26 真机上的实测事实；条件与限制见各证据。内核层只验证常见行为（[ADR 0005](../decisions/0005-egress-protection-and-core-toolchain.md) 第 3 项）。

| 事实 | 设计影响 | 证据 |
| --- | --- | --- |
| 固定 sing-box 经 OHOS Go 1.26 移植编译为 c-shared 并在设备加载 | 工具链为临时上游（ADR 0005 第 4 项） | [编译](../evidence/2026-09-27-singbox-compile.md)、[加载](../evidence/2026-09-27-singbox-load.md) |
| Extension 内 system 栈承载 direct、VLESS 与 Shadowsocks 代理的 TCP | — | [direct](../evidence/2026-09-29-singbox-direct.md)、[VLESS](../evidence/2026-09-29-singbox-proxy.md) |
| `PlatformLogWriter` 需 `with_clash_api`，REALITY/uTLS 需 `with_utls` | 正式构建标签含二者 | [direct](../evidence/2026-09-29-singbox-direct.md)、[VLESS](../evidence/2026-09-29-singbox-proxy.md) |
| DNS 引导经保护；应用 UDP 直连与经 VLESS 往返；经 Shadowsocks+obfs 节点 UDP 无响应 | 节点 UDP 能力须向用户说明 | [DNS/UDP](../evidence/2026-09-30-dns-udp.md) |
| rule-set 下载、urltest 探测与 DoH 引导均经逐 socket 保护，拒绝时不外发 | — | [保护覆盖](../evidence/2026-10-08-protect-coverage.md) |
| libbox 在 `filesDir` 写 `cache.db` 并跨会话复用 | 纳入持久化边界（M2-002） | [保护覆盖](../evidence/2026-10-08-protect-coverage.md) |
| 工具链与 `libppsingbox.so` 可从固定源码逐字节重建（macOS arm64 主机） | — | [可复现构建](../evidence/2026-10-08-repro-build.md) |
| 控制通道驱动真实 sing-box 会话，经通道停止后 VPN 与 fd 释放 | — | [组合](../evidence/2026-09-30-combined.md) |

## 已核验事实

| 事实 | 对本项目的影响 | 一手依据 |
| --- | --- | --- |
| sing-box 的 libbox 有平台 TUN、出站 socket 控制、网络监听等接口 | 可作为适配器接入点；接口存在不等于已支持 HarmonyOS | [PlatformInterface](https://raw.githubusercontent.com/SagerNet/sing-box/testing/experimental/libbox/platform.go) |
| libbox 的 TUN 路径会查询接口名并复制 fd | 必须验证 HarmonyOS 的 ioctl/接口名和 dup 行为，显式分配关闭责任 | [service.go](https://raw.githubusercontent.com/SagerNet/sing-box/testing/experimental/libbox/service.go) |
| mihomo 的 TUN listener 接受 FileDescriptor，并传入底层 TUN 创建流程 | 可以研究接入系统提供的 fd；网络监控、路由和 socket 保护仍需独立适配 | [server.go](https://raw.githubusercontent.com/MetaCubeX/mihomo/Meta/listener/sing_tun/server.go) |
| clash-rs 的官方仓库为 Watfaq/clash-rs，使用 Rust/Cargo，包含 clash-lib 与 clash-ffi | 统一 ABI 不应限定 Go；原生工具链独立核验 | [Cargo.toml](https://github.com/Watfaq/clash-rs/blob/master/Cargo.toml) |
| clash-rs 定义 Clash 风格规则/策略组/provider 配置，并提供面向 mihomo 行为的 compatibility 模式 | 可提取公共配置和规则子集，不能认定全量等价 | [配置定义](https://raw.githubusercontent.com/Watfaq/clash-rs/master/clash-lib/src/config/def.rs)、[README](https://raw.githubusercontent.com/Watfaq/clash-rs/master/README.md) |
| clash-rs API 路由有 configs、rules、proxies、providers、connections 等资源 | 逐操作验证请求/返回/错误/事件；路由存在不代表完整兼容 | [API runner](https://raw.githubusercontent.com/Watfaq/clash-rs/master/clash-lib/src/app/api/runner.rs) |
| clash-ffi 有启动、关闭、字符串释放入口，可构建 staticlib/cdylib；TUN 有 Unix fd 接入路径 | 可调查 Rust 嵌入与系统 TUN；内存所有权、socket 保护、线程及 HarmonyOS 运行仍未验证 | [FFI 源码](https://raw.githubusercontent.com/Watfaq/clash-rs/master/clash-ffi/src/lib.rs)、[FFI Cargo](https://raw.githubusercontent.com/Watfaq/clash-rs/master/clash-ffi/Cargo.toml)、[TUN 实现](https://raw.githubusercontent.com/Watfaq/clash-rs/master/clash-lib/src/proxy/tun/inbound.rs) |
| Go 官方列出的目标系统未包含 HarmonyOS | 不能假定 `GOOS=harmonyos` 或 Android 产物可直接使用；移植工具链须验证 | [Go 官方安装/源码文档](https://go.dev/doc/install/source) |
| sing-box 声明 GPLv3-or-later，并有命名/关联限制文本；mihomo LICENSE 为 GPLv3 文本 | 发布前逐项核验完整授权、依赖和分发材料；当前不为本项目擅自选择 MIT/闭源许可证 | [sing-box LICENSE](https://raw.githubusercontent.com/SagerNet/sing-box/testing/LICENSE)、[mihomo LICENSE](https://raw.githubusercontent.com/MetaCubeX/mihomo/Meta/LICENSE) |

工具链观察：2026-09-22 执行 `go version` 得到 `go1.26.5 darwin/arm64`；`go tool dist list` 未列出 `harmonyos` 或 `ohos`。这只说明当前标准工具链的目标列表，不排除需要单独核验的移植方案。

## OHOS Go 来源与版本约束

以下来源按发布线和开发线跟踪。表中的维护主体及发布定位作为待外部复核的来源信息登记；本次 AtomGit 页面不可读取，未独立核验维护者身份、Release 元数据或发布包。源码结论来自已取得的固定 Git 对象，不由仓库名称推导商业 HarmonyOS 手机支持或稳定性。

| 来源定位（待外部复核） | 仓库 | 本项目用途 |
| --- | --- | --- |
| 华为官方已发布的 OHOS Go 仓库 | [openharmony-sig/ohos_golang_go](https://atomgit.com/openharmony-sig/ohos_golang_go) | 跟踪发布版本、适配补丁、问题与后续修复；发行状态仍须对照原仓库元数据 |
| 华为开发者推进中的 Go 1.26 移植仓库 | [LuJingl30079059/1.26_ohos_golang_go](https://atomgit.com/LuJingl30079059/1.26_ohos_golang_go) | 跟踪开发候选及补丁关系，作为 M1-002 的工具链验证来源 |

下表为 1.26 移植仓库中已核验的源码快照；分支名仅用于定位，复现使用完整提交。

| 分支与提交 | `VERSION` | 已核验边界 |
| --- | --- | --- |
| `release-branch.go1.24`，`302a5306b6fad2f47196360b82561d1db1f954cf` | `go1.24.5` | 是 1.24 源码快照，不因仓库名含 1.26 而改变版本；不能据此断言远端最新发布仅到此版本 |
| `release-branch.go1.26`，`3cc00d9c2b8ac231a5432ececa784814cc1eb075` | `go1.26.7` | `src/internal/platform/supported.go` 未列 `openharmony`；不能仅按 Go 版本选择该分支作为移植工具链 |
| `151`，`957d11845bd3facef7ac2a1334bf77c40745ca4a` | `go1.26.7` | 构建矩阵接受 `openharmony/arm64` 的 `c-archive`、`c-shared`；包含运行时初始化修复。最小构建与真机标量证据见 M1-002，不代表完整运行时或内核通过 |
| `16`，`cb1e39824e02c129f2311145ddcff08e0158810d` | `go1.26.7` | 同样含移植支持，另有签名工具依赖；与 `151` 互不包含，不能按编号认定其完整替代另一分支 |

### 维护状态核验（2026-10-08）

来源：两仓库的 `git ls-remote` 与 AtomGit 公开 API（`/api/v5/repos/<仓库>/issues`、`/pulls`，无需令牌；仓库元数据接口需令牌，未读取）。以下为已核实事实，不含维护承诺：

- **官方仓库发布线仍为 1.24：** 唯一发布标签 `go1.24.5.ohosv1r1`（`2d8b23f`）。`release-branch.go1.24` 最近合入为 2026-08-07（`syscall.Fallocate` 替代补丁），2025-10 曾批量回合上游安全修复（如 CVE-2025-58187），说明 1.24 线有回合安全修复的实践。官方 `release-branch.go1.26` 仍是纯上游 `go1.26.7`，不含移植。
- **1.26 移植处于提交上游前：** `151`（`957d118`）= 上游 `go1.26.7` + 14 个移植提交 + 1 个 `cross compile` 提交（2026-09-20）。这 14 个提交与移植作者 2026-09-08 在官方仓库提出的 issue #62–#75 一一对应（标题相同），均为 open，尚未合入官方分支；`cross compile` 不在其中。开发仓库本身没有 issue 或 PR，`151` 与 `16` 分支头自本研究记录以来未变化。
- **其他信号：** 官方仓库 issue #60（升级到 1.26.5）自 2026-08-05 open；有 issue 询问合入上游 Go 与跟进上游版本的计划，均未关闭；2026-09/10 有第三方 PR 增加 `openharmony/amd64`（#61、#62，open）。
- **结论：** 当前工具链来自个人开发分支，其补丁已提交官方仓库审核但未发布；没有可依赖的 1.26 发布标签、发布包或安全修复时间承诺。在官方合入并发布前，项目须自行承担：固定提交与可复现构建（见[可复现构建证据](../evidence/2026-10-08-repro-build.md)）、跟踪 issue #62–#75 的合入与改动、对上游 Go 安全发布自行评估回合。官方发布 1.26 移植后应切换并重新执行构建与设备验证。

对开发候选的检查重点：

- `151` 的 `src/internal/platform/supported.go:164–178` 声明上述库构建模式；声明与相关测试代码存在不等于测试已通过。
- 共同历史包含 musl 下缺少 argv/envp 的启动修复、动态 TLS 及 TLS 栈保护补丁；`957d11845b` 的 `src/runtime/proc.go:802–820` 再调整早期环境变量读取，避免在内存分配器初始化前分配。历史提交中的缺陷说明不能直接当作当前未修复清单；仍需按目标提交复现并核对后续修复。
- `16` 的 `src/make.bash:196` 调用 `binary-sign-tool`；`src/cmd/go/internal/work/exec.go:1666–1702` 对 ELF 可执行文件和共享对象（ET_EXEC/ET_DYN）执行签名，找不到工具返回错误，函数未按目标 GOOS 限定。其宿主环境与签名依赖须先核验，不能直接认定适用于 macOS 交叉编译。

sing-box 的根模块最低版本与上游构建所选版本分别记录：

| 研究对象 | 根 `go.mod` | 上游构建配置 |
| --- | --- | --- |
| `v1.14.0-beta.17`，`c82b9b8dc92e1495968a1e0835644e4ad6fc303b` | `go 1.25.5` | 发布及 libbox 构建采用 `1.26.6`；这是预发布研究快照 |
| `v1.14.1`，`1ac1a339cb1223e9c70eae14c44411c75033c02d` | `go 1.25.5` | 发布及 libbox 构建采用 `1.26.8`；已发布稳定版本对照，未选作本项目构建锁 |
| `v1.13.21`，`628cb31ffa79cffffd34c2f9cde6cae044e4fc12` | `go 1.24.7` | 仅作较旧版本门槛对照，不据此推荐降级或认定 OHOS 兼容 |

依据为固定提交的 [beta go.mod](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/go.mod)、[beta 构建配置](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/.github/workflows/build.yml)、[1.14.1 go.mod](https://github.com/SagerNet/sing-box/blob/1ac1a339cb1223e9c70eae14c44411c75033c02d/go.mod)、[1.14.1 构建配置](https://github.com/SagerNet/sing-box/blob/1ac1a339cb1223e9c70eae14c44411c75033c02d/.github/workflows/build.yml) 与 [1.13.21 go.mod](https://github.com/SagerNet/sing-box/blob/628cb31ffa79cffffd34c2f9cde6cae044e4fc12/go.mod)。

beta 与 [1.14.1 测试配置](https://github.com/SagerNet/sing-box/blob/1ac1a339cb1223e9c70eae14c44411c75033c02d/.github/workflows/test.yml) 均列出 Go 1.25、1.26 矩阵；只核验配置，未核验 CI 运行结果。因此当前确定的是：已核验的 OHOS Go 1.24.5 快照低于这些候选的根版本要求，上游发布构建采用 1.26.x；尚未证明所有 sing-box 构建都硬性要求 1.26，也未证明 OHOS 1.25.5 可用。Go 1.26 移植候选与所选 sing-box 的补丁版本、依赖、构建标签仍须成组验证。

[Go 工具链文档](https://go.dev/doc/toolchain) 将 `go` 指令定义为最低版本要求。降低 `go.mod` 数字不能证明语言、标准库、依赖或运行时兼容。移植构建应显式固定工具链，并使用 `GOTOOLCHAIN=local` 防止自动换成不含 OHOS 补丁的标准工具链；同时记录实际可执行文件来源、版本、目标列表和补丁提交，不改全局 Go 配置。

上述表格区分源码声明与实测，不构成完整的未修复问题清单。固定 `151` 提交的宿主 bootstrap、最小 `c-shared` 构建及 ELF/ABI 检查已由 [M1-002](../tasks/M1-002-native-core-spike.md) 记录；复现入口见 [Go 探针](../../spikes/native-core/README.md)。首个加载与标量调用结果见[设备证据](../evidence/2026-09-22-native-probes.md)，不覆盖完整线程/TLS/GC、网络或稳定性，也未选择 sing-box 的发布构建锁。

### 最小库与打包边界

2026-09-22 使用 API26 Native SDK 26.0.0.105 的 `llvm-readelf -d` 检查初次生成的最小 Go 库：缺少 `SONAME`，动态依赖仅 `libc.so`，带 `NOW NODELETE` 标志。官方[预构建库指南](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/build-with-ndk-prebuilts)说明 CMake 声明的 `SHARED IMPORTED` 库可打入 HAP，并指出缺少 `SONAME` 可能将主机绝对路径写入消费者的 `DT_NEEDED`，导致设备找不到库。该正文由 DevEco CLI 1.3.0-stable 本地文档 `开发指南/构建NDK工程/在NDK工程中使用预构建库/build-with-ndk-prebuilts` 读取。

SDK 附带 CMake 3.28.2 的 `--help-property IMPORTED_NO_SONAME` 提供相应导入库选项，但只说明可能调整链接方式。本次该选项使消费者按库名链接，却未使当前 Hvigor 将 Go 库打入 HAP，产物检查判为失败。最终方案在 Go 链接时显式设置 `SONAME=libppgoprobe.so`，使用普通 `SHARED IMPORTED`，检查消费者依赖库名、无主机 RPATH/RUNPATH 及 HAP 库清单；命令与结果见 M1-002。`NODELETE` 不能证明 Go 线程、GC 或卸载/重新加载安全；最小标量调用也不能替代运行时压力与会话释放实验。

## 技术方案与未决问题

首选路径是 ArkTS → Node-API/C++ → 项目版本化 C ABI → 具体实现 adapter → 固定版本内核，返回路径通过线程安全队列。Go 实现接入 cgo/runtime，Rust 实现接入其 FFI/运行时；共同规则和 REST API 不保证相同嵌入 ABI。这是项目设计方案；最小 Go 标量路径已取证，正式 adapter、异步返回和完整内核尚未验证。sing-box 的 `c-shared` 与 `c-archive` 选择由 [M1-002](../tasks/M1-002-native-core-spike.md) 实测决定；clash-rs 的库加载和平台回调仅在启用可选 M4 后置扩展时独立验证（[ADR 0010](../decisions/0010-sing-box-first-and-optional-clash.md)）。

- Native ABI：目标 sysroot/libc、动态链接器、TLS、线程、signal、栈与各语言运行时；C++ 能加载 `.so` 不足以证明 Go/Rust 内核可运行。
- TUN：fd 接口名查询、包格式、读写、MTU、路由覆盖及 IPv6。禁止借用上游 Linux 的 root、netlink、iptables/nftables 流程冒充系统 VPN 集成。
- 出口保护：TCP/UDP、DNS bootstrap、探测、远程规则/provider都必须由平台选定的进程或socket策略覆盖；先验证API26进程保护的范围/有效期，再决定是否需要逐拨号回调。
- 生命周期：关闭并重新创建内核对象是否受上游进程全局状态或语言运行时影响；释放后不再收到回调，网络切换不回流VPN。强杀Extension或entry主进程不依赖内核close回调，重建服务不得重用旧epoch/保护结果。
- 配置：仅接受验证过的原生配置与平台能力组合，具体协议/传输覆盖建立版本化测试清单，不宣称全量兼容。

## 固定版本与发布材料

[cores.json](../../config/cores.json) 已固定 sing-box 构建输入。M4 按 [ADR 0015](../decisions/0015-dual-core-process-isolation.md) 评估第二个具体实现，实验版本单独记录，完成验证前不作为发布输入。clash-rs 的完整许可与传递依赖审查仍为 pending，不能继承其他 Clash 实现的许可结论。研究过开发分支不等于选择它作为发布版本。

公开发布前审查内核、桥接、修改与全部依赖的授权条件，生成第三方声明、SBOM 和与二进制一致的对应源码/构建材料，并落实应用品牌避免误示上游官方关联。链接或适配器隔离本身不构成免除许可证义务的结论。正式项目许可、源码发布地点和商店条款适配由发布负责人在 M1 决策、M5 复核。
