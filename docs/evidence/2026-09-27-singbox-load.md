# sing-box 配置检查入口加载证据

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 ID / 任务 | `2026-09-27-singbox-load`；[M1-002](../tasks/M1-002-native-core-spike.md) |
| 执行 / 时间 | 内核与平台验证执行者；2026-09-27，Asia/Singapore；设备日志时钟不同，按同进程及前后基线关联 |
| 设备 / 系统 | 实体平板 `WEB-W00`，商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)`，API26 / arm64-v8a；不替代手机验收 |
| 开发工具 | DevEco Studio `26.0.0.821`，CLI `1.3.0-stable`，SDK `26.0.0.105` / API26 |
| 源码 | `8a52438` 基线加 `spikes/sing-box/prepare_host.py` 和 `host/` 五个新增源文件；固定源码清单与可恢复输入见下 |
| 内核 | sing-box `v1.14.0-beta.17` / `c82b9b8dc92e1495968a1e0835644e4ad6fc303b`；OHOS Go `957d11845bd3facef7ac2a1334bf77c40745ca4a` / Go1.26.7；复用[编译证据](2026-09-27-singbox-compile.md)的同一库和头文件，未重建内核 |
| 应用 / 安装 | `com.example.proxypane.vpnspike`，1.0.0 / 1000000；独立生成的最小宿主，私有副本配置既有适用调试签名并开发安装 |
| 网络 / 配置 | 固定 `{"inbounds":[],"outbounds":[{"type":"direct","tag":"direct"}]}`；无节点凭据，manifest 无网络权限或 VPN Extension；未执行代理联网实验 |
| 外部观察 | 单次 UI 结果、Native 日志缓冲区、调用前后进程、安装前后崩溃记录及最终进程/接口查询 |

源码、生成工程的签名前输入、签名 HAP、包内库与原始观察在验收时已归档。2026-12-17 清理了旧工程、包与库，保留原始观察，受检原件不可完整取回。签名仅存在私有副本，个人目录、设备连接信息和原始网络/崩溃日志不入库。实验包名复用意味着本次安装替换旧的 Go/VPN 宿主，不是同时在同一进程加载两个 Go runtime。

## 执行前边界

已读取固定源码的 [CheckConfig](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/experimental/libbox/config.go#L28)、[direct 构造](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/protocol/direct/outbound.go#L52)与关闭调用链。入口自建 context/注册表并注入平台 stub，无需 `Setup`，不调用实例 `Start`；在这个固定配置的构造链中未发现拨号、监听、DNS 请求或文件写入。该源码结论不等于网络抓包或任意配置的无副作用证明；package 初始化会设置 Go panic/traceback，并尝试只读读取 `/proc/net/tcp` 后关闭。

`CheckConfig` 忽略 `instance.Close()` 的返回错误，其网络监视器 stub 的 `Close()` 固定返回 `os.ErrInvalid`。**本轮返回0仅支持解析/构造成功且关闭调用已返回，不证明关闭成功或资源无残留。** wrapper 的 -1 不包含原错误详情，panic/崩溃也不会转为 -1；失败时应留存结果后另建明确的诊断实验，不能以重复运行掩盖失败。

## 场景与结果

复现入口见[独立加载宿主](../../spikes/sing-box/README.md#独立加载宿主)。准备脚本只写新目录，以库/头的固定摘要拒绝错误输入；只复制 SDK 配置、资源和 EntryAbility，用四个覆盖文件替换 Native/UI。CMake 只链接一个 sing-box 库；一次异步工作在 Native 线程执行调用，完成回调结算一次 Promise，不提供取消或卸载操作。

| 检查 | 实际观察 | 结果 / 原始证据标识 |
| --- | --- | --- |
| 准备脚本拒绝无效输入 | 已有目录被拒且哨兵不变；错误头文件摘要被拒且输出目录未创建 | `PASS`；`negative-existing.txt`、`negative-header.txt` |
| SDK 构建和签名安装 | 最终受检覆盖源构建、签名与安装成功；首版仅 unsigned 构建，修复后才装机 | `PASS`；`signed-build.txt`、`install.txt` |
| 安装包 / ELF | 唯一 Go 库为 `libppsingbox.so`；另仅有 Native 宿主和 C++运行库；消费者按该库名依赖，无 RPATH/RUNPATH；manifest 无网络权限和 VPN Extension | `PASS`；`artifact.json`、两库 `*.dynamic.txt` |
| 初始加载 | 页面正常出现且 `singbox-result=NOT RUN`；Native 同进程日志有 `Native module initialized` | `PASS`；`initial-layout.json`、`native-hilog.txt` |
| 一次实际配置检查 | 点击 `singbox-check`；另一个 Native 工作线程记录 `CheckConfig begin` 和 `CheckConfig returned 0`；UI 显示 `RETURNED: 0` | `PASS`；`check-click.txt`、`check-layout-0.json`、`native-hilog.txt` |
| 调用后存活 / 崩溃对照 | 前后应用进程 ID 相同；查询到的崩溃报告与安装前基线相同，没有本轮新增报告 | `PASS`；`before-call-pid.txt`、`after-call-pid.txt`、`before-crash.txt`、`after-call-crash.txt` |
| 最终清理 | 强制停止探针成功；外部进程列表无探针，接口无 `vpn-tun`；最终崩溃报告仍与基线相同 | `PASS`；`final-force-stop.txt`、`final-processes.txt`、`final-interfaces.txt`、`final-crash.txt` |

观察窗口上限20秒，实际首次结果读取就取得返回，未重试调用。DevEco CLI 按时间筛选的 Native 日志为空，不能作为没有事件的证据；通过 `hdc -t <TEST_DEVICE> shell hilog -x -T SingBoxProbe` 从设备缓冲区取回上述实际 Native 日志。原始 PID 仅用于本次关联，不作持久设备身份。

安装前已存在一份旧探针进程的 `SIGSEGV` 报告，栈含系统 `VpnObserver`，进程不同于本次加载宿主；本次查询前后其内容未变化。该历史记录的产物归属、触发条件及根因尚未核实，已留给 [M1-001](../tasks/M1-001-vpn-spike.md) 后续归因，不能将其说成本轮新崩溃，也不能据本次成功宣称旧问题已修复。

## 审查与失败路径

独立源码审查发现首版在 Promise 创建后遇 async-work 创建/排队失败，会丢失未结算 deferred。修复为先创建工作项，Promise 创建失败时删除工作；排队失败时删除工作、只拒绝一次并返回原 Promise。最终 Native 源码 SHA-256 为 `a8285b41090f658d82d3781ad06c2efb06bbeb4aa914386d0285a9815e92195b`，与受检包输入一致。

限定宿主夹具使用实际 SDK/生成头和 Node-API stub，覆盖上述三个失败点，均为 `PASS`。恢复首版片段的负对照在工作创建失败、排队失败时均以遗留 pending deferred 断言失败，符合负对照预期。夹具、头文件、命令、日志和 `summary.json` 留存在 `host-faults/`；这不是目标平台 OOM 或工作取消验证。独立修复复核支持当前一次性调用范围，不扩大至完整服务生命周期。

## 固定对象

| 对象 | 字节数 / SHA-256 |
| --- | --- |
| `host-source-files.json` | `d3e0c0233405b322acf916d475611653c86df7090aff0981d80d5a1082655879` |
| `host-source.tar` | `bbaf77938ceadeaa4a44a4b526a0fcc4eefec7421ee83163e047a0af2df82aa3` |
| `host-inputs.tar`（签名前工程及固定库/头） | `b992c50622b5cf3c114a74ac14938df76a8dd6d88279d3cbeeaedb4fc86bfa8d` |
| `app/probe-inputs.json` | `3f71b9b1d9b079c2183d1454139e65f6ba4776085d6ba0a6591fedc0c8ed57bd` |
| `entry-default-signed.hap` | 37,827,660；`04994fad04bcc102b65e61dbcc3ee44cff772cec0f6b70632758123c067b59b3` |
| HAP 内 `libnativeprobe.so` | 54,112；`abbee845c23cdb897a76a55912c2cb36fcd25427578324c589e19476ee54ac18` |
| HAP 内 `libppsingbox.so` | 36,023,480；`a9a6e956dcfedf8c8b0d98d31476c6f10681e256d377bdd4346930d471b1bfc8` |
| HAP 内 `libc++_shared.so` | 1,262,504；`f69947af100b652e349ae51e4a4888bcc7a327db9085272d318176ef1782bf0f` |

源库复用编译证据的 `85bbd414…9555a`，SDK strip 后包内摘要另列，不把两者混为同一文件。大小仅为实验产物观察，不作为正式包体预算。

最终独立证据复核为 `PASS`：源码、可恢复输入、签名 HAP 与包内库身份一致，UI/Native/进程观察及前后崩溃基线支持上述有限结论；复现说明的签名配置顺序已校正。仓库检查为32份 Markdown、10份 JSON、0错误，差异空白检查通过；这些检查不替代目标运行。

## 结论与限制

固定 sing-box 候选在本轮 API26 平板的独立宿主中可加载并完成一次真实配置检查入口调用，结论为 **PASS**。这是继编译/链接之后的运行证据，尚不能证明完整内核可用，M1-002 和 M1 整体保持未完成。

`NOT RUN`：手机回归、实例 Start/长期运行、有效的完整平台回调、关闭错误修复与资源释放验证、其它配置与功能 tags、TUN/出口保护、真实代理流量、性能/稳定性矩阵。最终强制停止进程不算正常关闭或环境清理 hook 的验证。下一步先完成 M1-001 的受控 TUN 读写与一个 TCP 保护实验，再据平台契约安排最小数据路径；编译探针中的 stub 不可直接用作生产平台适配。
