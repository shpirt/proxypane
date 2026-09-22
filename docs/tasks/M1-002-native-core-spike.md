# M1-002：Go 桥接与 sing-box 最小流量

- 状态：in_progress（固定 Go 工具链与最小 c-shared 构建通过；加载、运行时及内核流量尚未验证）
- 负责人：内核验证负责人；评审：独立技术审查
- 依赖：官方 Native SDK；候选 Go 移植方案；[M1-001](M1-001-vpn-spike.md) 的设备与平台回调证据
- 关联：[内核研究](../research/core-feasibility.md)、[架构](../architecture.md)、[当前家族与配置决策](../decisions/0003-clash-family-compatibility.md)

## 目标与范围

证明固定版本 Go runtime 与 sing-box 可以在目标 HarmonyOS 手机上通过受控 ABI 运行，并接入系统 TUN 完成最小代理流量。研究与记录先于完整业务开发。

允许修改 `spikes/native-core/`、候选内核清单、本任务、内核研究与脱敏证据；M1-001 的工程改动由协调者集成。非目标：Clash 衍生实现的正式接入、完整配置转换、商用性能宣传、公开发布、下载未知预编译内核作为发布依赖。本任务聚焦 sing-box 的 Go 桥接；输出的公共 ABI 不得要求其他实现使用 Go，clash-rs 等另行验证其语言运行时。

## 执行步骤

1. 按[内核研究](../research/core-feasibility.md#ohos-go-来源与版本约束)中的发布线与开发线比较候选，固定 Go 移植提交及 sing-box 研究版本，记录 revision、补丁、sysroot/clang/libc、目标 ABI、宿主签名依赖和维护状态。源码核验的目标名是 `openharmony/arm64`，须再以实际工具链确认；不得把 `GOOS=linux` 输出当作成功证据。显式使用固定移植工具链与 `GOTOOLCHAIN=local`，不通过降低模块版本声明绕过不兼容。
2. 先编译/加载最小 Go 库，比较可维护的 c-shared/c-archive 路径；可复用 M1-001 的最小 Native 宿主，不等待其全部 VPN 实验完成。通过 Node-API → C → Go 调用与反向回调，验证 musl/TLS 初始化、线程、GC、cgo pointer、内存分配/释放、会话 stop 后无回调与再次启动。释放会话资源不等于卸载 Go runtime，不预设 dlclose/重新加载安全；通过运行时验证后再接入 sing-box。
3. 固定 sing-box 候选版本，列出 libbox 平台接口、TUN/网络相关系统调用与所有出站拨号入口。只实现已需要的能力，对不支持接口明确报错/声明能力。
4. 依据 M1-001 选定的出口保护策略桥接openTun/network：process模式先证明宿主/Native覆盖范围并等待成功；socket模式逐拨号保护且不阻塞事件线程。取消/超时/死亡/晚返回不能放行联网或导致fd复用竞争，不能继承旧服务epoch的保护结果。
5. 使用不含真实凭据的测试配置模板、本地注入测试凭据，完成 TCP、UDP、DNS 与所声明 IPv6 策略。用受控服务器/路由观察确认出口，测量启动、吞吐、RSS 和耗电基线。
6. 注入保护失败、TUN创建失败、内核启动失败、网络丢失、停止中回调；验证不会未保护发送、重复关闭或遗漏释放。完成100次启停和后台/切网测试；单独杀Extension与杀entry主进程分别核验数据路径终止、系统资源回收与重启不自动重放，不能依赖onDestroy。
7. 记录补丁集与复现构建命令，固定清单，提出正式 ABI/adapter 方案及 go/no-go。

## 验收

- [ ] 可从记录的源码与工具链重复产生可装机 Native 产物，版本/校验和完整。
- [ ] 真机 Go 调用、跨线程回调、生命周期与内存压力测试通过；错误路径有清理证据。
- [ ] 系统 VPN TUN 与实际 sing-box 串通，TCP/UDP/DNS 出口可观察；不支持网络栈明确拒绝或阻断绕过。
- [ ] 所有运行时出站连接均被选定的出口保护策略覆盖，包括DNS bootstrap、探测及远程资源；进程作用域与服务epoch有证据。
- [ ] 100 次启停、切网、后台实验无未解释的 fd/内存增长、回流或假连接。
- [ ] 源码、补丁、依赖和授权材料可追溯；明确正式集成的维护成本。
- [ ] M1 结论与性能基线记录；不能只以主机单测或 fake adapter 判定通过。

## 验证记录

2026-09-22 已核验 OHOS Go 的来源入口、固定源码版本、移植分支关系及关键运行时/签名补丁，并区分 sing-box 根模块最低版本与上游构建所选版本。具体提交、源码定位、来源核验限制与结论统一见 [内核研究](../research/core-feasibility.md#ohos-go-来源与版本约束)；这些研究对象尚未写入 `config/cores.json` 作为构建锁。

| 检查 | 结果 | 范围 |
| --- | --- | --- |
| 主机 `go version`、`go tool dist list` | 已执行，见内核研究 | 标准 Go 工具链盘点，不代表 OHOS 移植可用 |
| 两个研究仓库中的 `git status --short --branch`、`git log`，sing-box 的 `git describe --tags --always` | `PASS` | 确认受检源码身份；源码结论依据固定上游提交 |
| Go 仓库中的 `git for-each-ref`、`git show <commit>:VERSION`、`git show <commit>:<源码路径>` | `PASS` | 读取研究表所列提交、构建矩阵和补丁 |
| `git merge-base --is-ancestor <151提交> <16提交>` 及反向检查 | 两次 exit 1，符合互不包含的检查结果 | 不能按分支编号认定补丁继承关系；完整提交见内核研究 |
| sing-box 固定提交的 `go.mod`、构建及测试 workflow | `PASS` | 区分最低版本与构建配置；未验证实际 CI 结果或穷举所有构建标签/依赖组合 |
| 固定源码导出及 `src/make.bash` | `PASS`，exit 0 | 用宿主 Go 1.26.5 darwin/arm64 bootstrap，得到 Go 1.26.7；实际目标列表包含 `openharmony/arm64` |
| `GOOS=openharmony GOARCH=arm64 CGO_ENABLED=1` 的 `go build -p=4 -trimpath -buildmode=c-shared -ldflags=-extldflags=-Wl,-soname,libppgoprobe.so` | `PASS`，exit 0 | Native SDK 26.0.0.105、clang 15.0.4、`--target=aarch64-linux-ohos --sysroot=<NativeSDK>/sysroot -D__MUSL__`；最终 int64 ABI 和 SONAME 重新编译通过，复用已建工具链 |
| 生成头文件、`llvm-readelf -h/-d`、`llvm-nm -D --defined-only`、`go version -m` | `PASS` | ELF64/AArch64/DYN；导出 `int64_t PpGoAdd(int32_t, int32_t)`；SONAME 为 `libppgoprobe.so`，`DT_NEEDED` 仅 `libc.so`，`FLAGS_1` 含 `NOW NODELETE`，不能由此推导卸载/重载安全 |
| 构建脚本目录保护负例 | `PASS` | 已存在目录被拒且哨兵不变；源 clone 内工作目录被拒且未创建 |
| Python 语法、`gofmt -d`、新增文件空白检查 | `PASS` | 仅源文件检查，不执行目标库 |
| 构建脚本及最终 ABI/ELF 独立审查 | `PASS`，无阻断问题 | 独立技术审查核对固定源码、离线环境、目录隔离、ABI 与产物哈希；另执行5个路径拒绝用例，均 exit 2 且未启动构建 |
| Go 库加载、回调/线程/GC/内存压力、签名安装、sing-box 流量与 c-archive 比较 | `NOT RUN` | 此阶段交付独立库及构建证据；应用宿主和设备验证由后续实验承接 |
| `python3 scripts/check.py`、`git diff --check` | `PASS`：21份Markdown、2份JSON、0错误；无空白格式错误 | 仅仓库文档与格式 |
| 独立技术审查 | `PASS`，无阻断问题 | 核对固定源码证据、版本门槛、任务依赖、验收边界及入库信息必要性 |

构建固定 `151@957d11845bd3facef7ac2a1334bf77c40745ca4a`，未添加 runtime 补丁；原 clone 只读，导出、缓存与产物隔离。完整复现命令、环境参数及日志位置规则见[构建探针说明](../../spikes/native-core/README.md)。`GOTOOLCHAIN=local`、`GOENV=off`、`GOWORK=off`，不下载模块或修改全局 Go 配置。

受检探针为 `3a230a2ccb703844490abcb8e96a9082ca00b308` 基线加本次未提交改动，build info 的 `vcs.modified=true` 与此一致。`main.go` SHA-256 为 `661aa2bce0dc6cd4ead1405c1845a6379df3b4e02f779e17c75c53520ea234d1`；标量输入先扩展至 int64 相加，覆盖全部 int32 范围，不跨 ABI 传递指针或资源所有权。该入口不是正式内核接口。

| 产物（相对构建工作目录） | SHA-256 |
| --- | --- |
| `artifacts/libppgoprobe.so` | `81e0f616f46b1f32a8b41ea6ce09977c2fe722af431f6873d8144354b465425b` |
| `artifacts/libppgoprobe.h` | `3d773b101d8b6942d36c139d0a01c4e0e3701a99f506fd8e7145fc27faf701d4` |

实际运行后按[设备模板](../templates/device-evidence.md)记录；每条验收仍需实际运行结果支持。

## 风险、阻塞与下一步

已确认的限制：研究中的 OHOS Go 1.24.5 快照不满足 sing-box 候选的根模块版本要求；1.26 移植候选已完成最小构建，尚无本阶段交付的加载或运行证据；不同候选包含不同运行时和签名补丁。维护主体、发布状态及未修复问题清单仍待外部资料与复现核验。不能因平台 C++ 验证成功而放行 Go/sing-box 集成。

M1-002 的工具链与最小运行时验证与 M1-001 同等优先推进。M1-001 的 ArkTS/C++ 平台实验、M1-004 的独立协议研究可以继续；系统 VPN 数据路径仍依赖 M1-001 对应实测结果。完整运行时与数据路径未验证前，M1 整体 Go 结论及依赖真实内核行为的工程实现保持未通过；当前不据此提前判定项目 No-go。

下一步：将已构建的最小 Go 库接入 M1-001 Native 宿主，以生成头文件为准验证加载和标量调用。通过初始化、回调、线程/GC 与启停实验后，再固定并构建 sing-box 的所需能力集合。记录失败复现、已有修复及维护成本；已核验的 1.24 快照仅可用于问题对照，不作为当前候选的可用集成基线。
