# ADR 0005：出口保护策略、验证范围与临时工具链

- 日期：2026-10-08（第 3 项 2026-10-09 补充）
- 状态：accepted；第 3 项中 M1 的平台验证范围已由 [ADR 0006](0006-baseline-and-m1-scope.md) 替代
- 依据：[保护覆盖证据](../evidence/2026-10-08-protect-coverage.md)、[保护失败证据](../evidence/2026-09-30-protect-fault.md)、[DNS/UDP 证据](../evidence/2026-09-30-dns-udp.md)、[可复现构建证据](../evidence/2026-10-08-repro-build.md)、[OHOS Go 维护状态](../research/core-feasibility.md#维护状态核验2026-10-08)；第 2–4 项由产品负责人决定
- 关联：落实 [ADR 0004](0004-ipc-and-platform-baseline.md) 中待 M1 验证的保护策略；[路线图 M1 Go 条件](../roadmap.md#m1-go--no-go)据第 3 项调整

## 1. 出口保护采用逐 socket `protect`

内核每个出站 socket 在 connect 或首次发送前，经平台回调在 VPN Extension 所属 ArkTS 线程调用 `protect(fd)`，确认成功后才放行。已实测：内核 TCP 拨号、UDP、UDP DNS 与 DoH 引导、远程 rule-set 下载与 urltest 探测均经此回调；保护拒绝、超时或晚到时，direct TCP、rule-set 下载、urltest 与 DoH 拨号失败且无外发。UDP 与 UDP DNS 在保护失败下的行为、拨号进行中停止内核尚未实测；“保护未确认即不放行”是须由后续证据确认的不变量。

不使用 `protectProcessNet`：在 `create` 前后调用均 resolve，但同进程 Native socket 仍走 VPN 路由并回流 TUN。Promise 成功不能作为保护证据。源码表明它只对之后经 libc `socket()` 创建的 socket 生效，而 Go 内核以直接系统调用创建 socket（[源码核对](../evidence/2026-10-08-protect-coverage.md#源码核对2026-10-13)）。若平台日后声明并经实测证明其覆盖 Native socket，需另立决策再更换。

## 2. 产品不启用 libbox 辅助网络入口

mDNS DNS 传输、libbox 独立 STUN、网络质量测试与独立 HTTP 辅助入口不进入当前产品范围（产品负责人 2026-10-08）。它们自建 socket 或使用系统网络，不经保护回调。应用代码不调用这些辅助 API；适配层对含 mDNS 的配置给出明确错误，不静默忽略。

## 3. 验证范围按层区分

产品负责人 2026-10-09 决定：

- **HarmonyOS 平台行为**（授权与撤销、VPN 生命周期、保护语义、IPv6 与 DNS 路由、切网、通知、IPC）尽量在 M1 完整验证，因为架构依赖这些事实且没有可参照的实现。IPv6 属于平台行为。
- **内核层行为**（sing-box、Clash 家族的协议、DNS 传输、远程资源等）只验证常见行为，在证据与任务中写明已验证范围，不阻塞后续实现；缺口按用户反馈修正。

为使反馈可定位，诊断日志须记录保护失败与内核自身连接回流 TUN 的情况（M2 实现，不阻塞 M1）。内核或工具链升级后重新执行保护覆盖实验。

## 4. OHOS Go 1.26 开发分支为临时工具链

当前工具链为移植作者的开发分支 `151`（`957d118`）：上游 go1.26.7 + 14 个移植提交（已作为官方仓库 issue #62–#75 提交审核，未合入或发布）+ 1 个未提交审核的 `cross compile` 提交。产品负责人接受其为临时上游：

- 以固定提交与 [`build_box.py`](https://github.com/shpirt/proxypane/blob/0094c2ffe45b37560243cf3fc768b575ba0c1e27/spikes/sing-box/build_box.py) 的可复现构建为准（工具链 `go`/`compile`/`link` 已逐字节复现），不跟随分支浮动；
- 跟踪 issue #62–#75 的合入与改动，另行跟踪 `cross compile` 提交；
- 官方仓库发布含 openharmony 支持的 1.26（或更高）版本后切换，并重新执行构建、保护覆盖与设备验证；
- 切换前，上游 Go 安全发布由项目自行评估是否需要回合。

2026-11-28 变更记录：已按上述条件将工具链切换至官方仓 `openharmony-sig/ohos_golang_go` 的 `release-branch.go1.26`（`d7907da022af654c5ddc24b49ecf639ed79b44a1`，`go1.26.7`），并完成两次独立可复现 `libppsingbox.so` 构建（`aa0d9db1…`）、67 包 SBOM 正式打包与平板真机冒烟验证（[证据](../evidence/2026-11-28-ohos-go-126-upgrade.md)）。
