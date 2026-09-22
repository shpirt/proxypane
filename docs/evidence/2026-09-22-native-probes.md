# API26 Native 探针设备证据

## 关联与环境

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `M1-native-probes-20260922`；[M1-001](../tasks/M1-001-vpn-spike.md)、[M1-002](../tasks/M1-002-native-core-spike.md) |
| 执行 / 日期 | 平台验证执行者；2026-09-22，Asia/Shanghai |
| 验证类型 / 设备 | 真机；1台实体 phone，ABI 包含 `arm64-v8a` |
| 系统 | 商业 HarmonyOS `7.0.0.107(SP8C00E105R3P3)`，API26 Release |
| 工具 | DevEco CLI 1.3.0-stable、DevEco 26.0.0.821、SDK 26.0.0.105、Hvigor 6.26.4、BiSheng Mobile CPU STD 205.1.0.B061 |
| 基线 | `3a230a2ccb703844490abcb8e96a9082ca00b308` 加未提交探针源码；下文分别标识受检快照 |
| 应用 | `com.example.proxypane.vpnspike`，实验包名；1.0.0 / versionCode 1000000 |
| 安装 | CLI 开发安装；实际 profile 类型 `debug`，签名配置和原始输出仅在仓库外私有副本保存 |
| 网络 / 进程 | 仅本地标量调用，不使用 VPN 或受控网络端点；需要重置初态时只停止本实验应用 |
| 观察方法 | Node-API 消费库与 HAP 内容核验，CLI 读取前台探针的真实 UI 字段；每次点击后重新读取 |

## Native-only 基准

受检快照为 Go 接入前的34个源文件。按相对项目根路径排序，每行使用 `<SHA256>  <相对路径>\n`（两个空格），对完整 UTF-8 清单再计算 SHA-256：`d1a0829ab9f81b1851661d8e119426ba62483f2e36bdd38233daaa88526bb08d`。签名仅修改私有副本的 `build-profile.json5`；没有回写仓库。

签名产物 `entry/build/default/outputs/default/entry-default-signed.hap`：1459808 bytes，SHA-256 `b8bcf124b012de90fc3ae849c324653ce2dfedbe1f639d24f6bbd2c2ef4096ed`。未签名产物与包内 Native 库摘要见 M1-001。

以下命令在私有工程副本执行，DevEco 安装位置通过执行环境设置。仅在确认唯一目标设备后省略设备参数：

```sh
devecocli auth status
devecocli device list --format json
devecocli signature generate --product default
devecocli build --modules entry --build-mode debug
devecocli run --skip-build --module entry
```

上述签名、构建、安装启动均 exit 0。首次 UI 读取不处于未调用状态，因此使用 `<HDC> shell aa force-stop com.example.proxypane.vpnspike` 后重新 `run --skip-build --module entry`，从受控初态采集下表。没有卸载应用或修改系统设置。

| 操作 | 预期 / 实际观察 | 结果 |
| --- | --- | --- |
| 重启后 `devecocli ui layout --format json` | 调用次数 `0`；`尚未调用 Native` | `PASS` |
| `devecocli ui click --id native-add` 后读取布局 | 调用次数 `1`；`Native 返回：20 + 22 = 42` | `PASS` |
| 点击 `native-reject-nan` 后读取布局 | 调用次数 `2`；`Native 异常：add requires finite numbers` | `PASS` |
| 点击 `native-reject-overflow` 后读取布局 | 调用次数 `3`；`Native 异常：Native sum is not finite` | `PASS` |
| 再次点击 `native-add` 后读取布局 | 调用次数 `4`；`Native 返回：20 + 22 = 42` | `PASS` |

5张截图仅在探针前台时通过 `devecocli ui screenshot --path <PRIVATE_SCREENSHOT_PATH>` 保存于本机私有证据目录。仓库保留上述必要观察值，不提交原始设备输出、签名配置或屏幕状态信息。

## Go 接入

受检快照为35个宿主源文件，清单算法同上，SHA-256 为 `a3f8642fec9de83ffe279419a2c33620efee388f543d2cc08d1dc1966e3d3455`。复用同一私有副本的调试签名，未再次生成证书。Go 工具链、源库和头文件摘要见 M1-002；该宿主在链接时声明对 `libppgoprobe.so` 的动态依赖，通过 Node-API → C++ → `PpGoAdd` 调用。

设备构建后仅强化了仓库 `spikes/harmony-vpn/build_probe.py` 的畸形 ELF 输入拒绝逻辑。最终 helper SHA-256 为 `7edc9219ec8c68444f76ad02cb656f8ab52a1c9f8f5dbc5ad12a2e1e7e1f4642`；修正未改变 C++、ArkTS、CMake 或有效 Go 输入，因此未重复构建设备包，以上快照保持其实际受检版本。校验修正及负例复核见 M1-002。

| 签名构建产物 | 字节数 | SHA-256 |
| --- | --- | --- |
| `entry/build/default/outputs/default/entry-default-signed.hap` | 2783755 | `26b9418f47d6a032a035c385efe4be095ff1b9358531a6c37957d55a3c5c832e` |
| 包内 `libs/arm64-v8a/libnativeprobe.so` | 9824 | `1a22963165a2e3648f2bd9a1cbeb6a51c497f1f5e1f72f5f6c5c8516f72e64a8` |
| 包内 `libs/arm64-v8a/libppgoprobe.so` | 1284440 | `b4e34a35bf9527e1b8767186a497dc06a579d8bc570578ea59c3db002d98f182` |

私有副本执行 `python3 build_probe.py --mode go --go-artifacts <GO_ARTIFACTS>`，构建通过；SDK `hap-sign-tool verify-app` exit 0，实际 HAP profile 为 `debug`。独立复核签名 HAP 中的 Go SONAME、消费者按库名的依赖和两库均无 RPATH/RUNPATH。签名副本与仓库未签名构建的摘要分别记录，不假定两次重建的 Native 库字节相同。

确认唯一目标设备后，只停止本实验应用，再以 `devecocli run --skip-build --module entry` 安装启动。实际初态为 `实际模块模式：go`、`Go 检查轮数：0` 和 `NOT RUN：尚未调用 Go`。两次执行 `devecocli ui click --id go-run-checks`，每次均重新读取布局；实际轮数依次为 `1`、`2`。逐项核对实际值及异常消息，结果如下：

| 输入 | 第一轮实际值 | 第二轮实际值 | 结果 |
| --- | --- | --- | --- |
| `20, 22` | `42` | `42` | `PASS` |
| `2147483647, 2147483647` | `4294967294` | `4294967294` | `PASS` |
| `-2147483648, -2147483648` | `-4294967296` | `-4294967296` | `PASS` |
| `0, 0` | `0` | `0` | `PASS` |
| `2147483647, -2147483648` | `-1` | `-1` | `PASS` |
| `0.5, 1` | `goAdd requires finite int32 integers` | 同一精确消息 | `PASS` |
| `2147483648, 0` | 同上 | 同上 | `PASS` |
| `-2147483649, 0` | 同上 | 同上 | `PASS` |
| `NaN, 0` | 同上 | 同上 | `PASS` |
| `Infinity, 0` | 同上 | 同上 | `PASS` |

第二轮的正常数值确认前一轮拒绝后仍可调用。随后点击 `native-add`，实际调用次数为 `1`，显示 `Native 返回：20 + 22 = 42`。滚动页面后再次读取完整10项结果，并仅在探针前台保存私有截图；没有将预填文字或单个 PASS 标签当作调用证据。

结束时仅执行 `<HDC> shell aa force-stop com.example.proxypane.vpnspike`，exit 0 且返回成功；随后该 bundle 的 `pidof` 结果为空。保留安装，未创建或操作 VPN。此检查证明测试进程已停止，不替代 Go 会话资源释放或系统 VPN 清理实验。

## 结果与限制

Native-only 基准加载、正常调用、预期参数/结果异常及拒绝后恢复为 `PASS`，支持 M1-001 的签名装机及基础 Node-API 调用结论。探针未建立 VPN、TUN、网络连接或异步资源，不据此推断其释放行为。

Go 库初次加载、同步标量调用、边界输入与拒绝后再次调用为 `PASS`，仅覆盖上述设备和固定候选。完整线程/TLS/GC压力、回调、会话启停、sing-box、VPN、切网、后台和故障清理均为 `NOT RUN`。本次没有遗留测试 VPN；实验应用已停止，安装保留供后续探针使用。
