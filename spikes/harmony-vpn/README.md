# HarmonyOS Native / Go 探针

[M1-001](../../docs/tasks/M1-001-vpn-spike.md) 与 [M1-002](../../docs/tasks/M1-002-native-core-spike.md) 共用的最小构建与加载宿主：HarmonyOS API26、Stage、phone、单 `entry` 模块、`arm64-v8a`。提供显式 `native-only` 和 `go` 构建模式，实际模式由加载的 C++ 模块报告。

`com.example.proxypane.vpnspike` 是实验包名，不是正式应用标识。当前仅有同步标量探针，未实现 VPN Extension、TUN、sing-box 或 Go 生命周期验证；构建、包内容检查和设备运行结论分别记录在所属任务。

## 构建

需要 Python 3.9+、DevEco Studio 配套 API26 SDK 与 DevEco CLI。已核验环境版本见[平台研究](../../docs/research/platform-feasibility.md#开发工具与最小工程)。如 CLI 未自动发现安装位置，在执行环境中设置 `DEVECO_CLI_STUDIO_PATH`，指向 DevEco 的安装根或 `Contents` 目录；不要把本机路径写进工程配置。

从仓库根目录选择一种构建方式。Native-only 基准：

```sh
python3 spikes/harmony-vpn/build_probe.py --mode native-only
```

Go 模式先按 [Go 构建探针](../native-core/README.md) 生成固定来源的 `libppgoprobe.so` 和 `libppgoprobe.h`，再注入同一目录中的两个产物：

```sh
python3 spikes/harmony-vpn/build_probe.py --mode go --go-artifacts <GO_BUILD_DIRECTORY>/artifacts
```

统一使用本目录脚本进行构建与模式切换。脚本先检查输入文件、ELF64/AArch64/DYN、精确 SONAME `libppgoprobe.so` 和生成头文件的 `int64_t PpGoAdd(int32_t, int32_t)` 声明，再将本探针的输入复制到已忽略的 `.probe-inputs/`，记录输入摘要并选择模式；随后依次调用 `devecocli build clean` 与模块构建，检查最终 HAP 中的 Native 库清单。Native-only 会移除本探针先前的 Go 输入，最终包不得含 Go 库。未指定模式、缺少 Go 输入、SONAME 或头文件 ABI 不符都会失败，不能静默回退。

CMake 只通过一个 `SHARED IMPORTED` 目标链接和打包 Go 库，不同时使用 `entry/libs/`。Go 产物须带 SONAME，消费者按 `libppgoprobe.so` 名称加载；禁用消费者构建 RPATH。最终仍需检查 ELF 的 `DT_NEEDED`、`RPATH/RUNPATH` 和 HAP，不能由 CMake 声明推断设备能够加载。

仓库所附配置保留空的 `signingConfigs`，不引用签名配置。输出为 `entry/build/default/outputs/default/entry-default-unsigned.hap`；未签名产物不能作为装机成功的证据。依赖只有本地 Native 类型声明，`entry/oh-package-lock.json5` 固定该引用。SDK、CLI 缓存、生成头文件、库、日志和签名材料不入库。构建后可从 `spikes/harmony-vpn` 执行 `devecocli check lint`。

## 设备观察步骤

取得适用调试签名并安装后，先确认 `probe-mode` 显示实际模块模式。模式 `go` 只代表编译时已启用 Go 路径，数值检查仍初始显示 `NOT RUN`。若动态加载失败，不能改用 C++ 计算结果冒充 Go。

Native-only 和 Go 模式均保留 C++ 基准：

1. 初始显示“尚未调用 Native”和调用次数 `0`。
2. 点击“调用 C++：20 + 22”，期望实际返回 `42`。
3. 点击“观察 NaN 拒绝”，期望 `add requires finite numbers` 异常；无关异常不算参数拒绝通过。
4. 点击“观察结果溢出拒绝”，期望 `Native sum is not finite` 异常。
5. 重复正常调用，确认仍返回 `42`。

Go 模式点击“运行 Go 标量检查（10 项）”。页面从实际调用或异常产生每行 `PASS/FAIL`，预期如下：

| 输入 | 预期 |
| --- | --- |
| `20, 22` | `42` |
| `2147483647, 2147483647` | `4294967294` |
| `-2147483648, -2147483648` | `-4294967296` |
| `0, 0` | `0` |
| `2147483647, -2147483648` | `-1` |
| `0.5, 1`；`2147483648, 0`；`-2147483649, 0`；`NaN, 0`；`Infinity, 0` | 精确参数异常 `goAdd requires finite int32 integers` |

所有合法结果都在 JavaScript 安全整数范围内。C++ 入口先验证参数数量、number 类型、有限值、整数及 int32 范围，再转换为 int32 调用 Go；Go 用 int64 求和。Native-only 的 `goAdd` 明确抛出未启用异常，界面不提供 Go 检查按钮。

既有控件保留 `native-add`、`native-reject-nan`、`native-reject-overflow`、`native-attempts`、`native-result`；新增 `probe-mode`、`go-run-checks`、`go-runs`、`go-results`，Native-only 使用 `go-unavailable`。页面可滚动，重复检查可观察拒绝后是否仍能调用。真机证据按[设备模板](../../docs/templates/device-evidence.md)记录。

本探针未创建业务线程、fd、网络连接或跨 ABI 指针所有权。Go runtime 自身的线程、TLS/GC、库加载与 NODELETE 行为、回调和会话启停仍须独立验证，标量成功不覆盖这些验收。
