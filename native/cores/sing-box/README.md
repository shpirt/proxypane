# sing-box 内核构建与适配

从仓库根目录按[源码构建步骤](../../../README.md#从零源码构建)执行 [build_box.py](build_box.py)。[内核清单](../../../config/cores.json)固定构建入口、上游提交、工具链、补丁、构建标签、ABI 和共享库 SHA-256。

## 构建与校验

- 使用不存在的新工作目录，放在两个源码仓库、SDK 和工具链之外。构建器只读取固定 Git 对象，在导出的源码副本上应用补丁，重建 OHOS Go 工具链。模块下载需要联网，由 `go.sum` 和公共校验库校验。
- 构建器将 [adapter/](adapter/) 的 Go 源码复制到工作目录，以 `-trimpath` 和空的 `-buildid=` 避免把工作路径带入产物。传入 `--expect-sha256` 核对固定摘要。复编时同时比较 `artifacts/libppsingbox.so` 和 `artifacts/libppsingbox.h`。
- 内核工作目录的 `manifest.json` 记录源码归档、会话包装、补丁和产物摘要。[应用构建清单](../../../docs/architecture.md#编译选择与版本)另用 `librarySha256` 标识实际打包的输入库。

## 会话包装（受控数据路径）

运行与离线校验共用平台方法集。上游新增的 `UnderAppStore()` 在 HarmonyOS 返回 `false`。当前上游只在 TUN 含 `loopback_address` 时查询该标记，[平台派生](../../../apps/harmony/vpn/singbox/InboundDerivation.ts)会报告并移除该字段。升级时须同时核对两条路径及上游对路由、DNS 和拒绝动作未知字段的严格校验。

[Go 会话包装](adapter/main.go)实现 `adapter.PlatformInterface`，通过 `box.New → Start → Close` 管理实例，并导出离线校验和运行控制接口。[会话所有者](adapter/session_owner.go)管理资源归属。TUN 副本、出站连接前保护回调的边界见 [M2-002](../../../docs/tasks/M2-002-session-coordinator.md)，平台日志回调写入[内存环](../../../docs/logging.md#诊断包)。

`with_clash_api` 提供 `PlatformLogWriter`，`with_utls` 支持 REALITY/uTLS 出站，`with_quic` 支持 Hysteria/Hysteria2、TUIC、QUIC/HTTP3 DNS 与 QUIC 传输。保留 `with_gvisor` 供对照，gVisor 默认端点在平台 TUN 上不可用。

升级上游时核对以下三项。只有从源码构建内核才会运行这些检查。

- [鸿蒙 TUN 适配](adapter/harmony_tun.go)实现上游 `tun.Tun`。平台负责建隧道和路由，system 栈读写原始 IP 包。新版 sing-tun 的 Linux 构造器对外部 fd 强制执行 `TUNGETIFF`，实机返回权限错误。适配层使用非阻塞 fd 副本，交由入站的关闭流程释放，原 fd 仍由系统 VPN 管理。`tun-test` 用[数据报套接字](adapter/harmony_tun_test.go)验证无 Linux TUN ioctl 时的双向读写、关闭中断阻塞读，以及用原 fd 再次打开后的双向收发。离线配置校验不会打开隧道，升级后还须真机验证连接、收发、停止与重连。
- [默认网络补丁](default-network.patch)配合[网络监视器](adapter/network_monitor.go)。`monitor-test` 在主机上用打过补丁的源码运行[回归测试](adapter/network_monitor_test.go)，覆盖快照校验、启动、断网、恢复和重置互斥。按[物理网络快照与重置](../../../docs/architecture.md#物理网络快照与重置)核对接口类型与重置顺序。
- [进程查询补丁](process-lookup.patch)限制 OHOS 目标的源码选择。`process-sources` 用目标工具链和正式构建标签执行 `go list`，要求 `common/process` 选择 `searcher_stub.go` 并排除 Linux 查询器和 socket 诊断实现。复核上游对 `os.ErrInvalid` 的处理和[平台归属能力](../../../docs/research/harmony-process-lookup.md)。

[构建入口迁移复验](../../../docs/evidence/2026-12-26-sing-box-builder.md) · [早期工具链复编](../../../docs/evidence/2026-10-08-repro-build.md) · [统一快照验证](../../../docs/evidence/2026-12-26-default-interface.md#统一快照与重置顺序) · [M1 历史探针](../../../spikes/sing-box/README.md)
