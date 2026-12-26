# sing-box 失败所有权与同进程重启

日期：2026-10-11。关联 [M2-002](../tasks/M2-002-session-coordinator.md)。目标：确认失败后不会把未确认的清理当作成功，并且正常关闭仍允许同进程再次启动。

## 对象与方法

- 基线 `72358d1` 加固定源码快照 SHA-256 `894fbeba60a64df217e9d87886bb4238e4f61742bc3152719240fec37dd07593`；原件记录 ID 为 `2026-10-11-box-owner`（`lifecycle`）。
- 内核库 SHA-256 `337d9750e06ccf8134bd533dc76657ed8af524806472641467f850cdd72ac934`，ABI `pp-box-1`；上游版本、提交和标签未变，见[内核注册表](https://github.com/shpirt/proxypane/blob/9a65b173900bd240e182a14b4bc7179765b1e3f6/config/cores.json)。实验时使用既有固定 OHOS Go 1.26.7 工具链、上游源码和模块缓存重新编译包装，未重建工具链；之后从零重建两次，逐字节相同，见[固定产物可复现性](#固定产物可复现性)。
- 最终签名 HAP SHA-256 `cbb90962b4f381b167e31052c0234d50863a55b435c19b8d265d5a22937b434e`。HarmonyOS 7.0/API 26 基线手机，UIAbility 中通过 Native 工作线程调用实际库。夹具不进入正式桥接或页面，不创建 VPN/TUN/监听，不含节点凭据；传入的 fd 不被无 TUN 配置使用，保护回调始终拒绝。
- 源码：[Go owner](https://github.com/shpirt/proxypane/blob/9a65b173900bd240e182a14b4bc7179765b1e3f6/native/cores/sing-box/session_owner.go.fixture)、[设备断言](https://github.com/shpirt/proxypane/blob/9a65b173900bd240e182a14b4bc7179765b1e3f6/native/cores/sing-box/tests/owner_device.c)、[Node-API 夹具](https://github.com/shpirt/proxypane/blob/9a65b173900bd240e182a14b4bc7179765b1e3f6/native/cores/sing-box/tests/owner_napi.cpp)。正常配置只禁用日志；故障配置引用不存在的最终出站。

准备和构建（凭据仅配置在生成的忽略目录）：

```sh
python3 apps/harmony/build.py --core sing-box --core-artifacts <固定产物目录> --module-cache <固定模块缓存>
python3 tests/session/prepare_owner_probe.py --output build/owner-device-app
# 在生成的工程配置本地调试签名后执行
# devecocli build --modules entry --build-mode debug
# devecocli run --module entry --skip-build
# devecocli ui layout --depth 8 --format json
```

## 结果

| 检查 | 结果 | 观察 |
| --- | --- | --- |
| Go 主机故障测试 | `PASS` | 真实 owner 配替身内核：正常关闭、重复关闭、再启动，以及 New/Start/Close 失败后的保留与门禁 |
| Ability 主机故障测试 | `PASS` | 转译实际 ProbeVpnAbility，启动失败仍调用关闭；关闭失败不销毁平台或发布 stopped |
| 正式应用及既有 VPN 探针构建 | `PASS` | C++/ArkTS 与所选内核库打包；正式包和隔离签名探针的 SBOM 包含 67 项，无许可证检查错误 |
| 手机直接执行临时二进制 | `FAIL` | 平台返回 Permission denied；未据命令工具退出码将其算作通过，改用签名应用 |
| 首次签名包安装尝试 | `FAIL` | 手机连接中断，安装工具报告 No active devices found；重连后安装与启动通过 |
| 手机应用内故障与正常生命周期 | `PASS` | 同一 Native 工作线程依次观察下列返回值 |

```text
idle=0 decode=-1 afterDecode=0
start=0 stop=0 restart=0 restop=0
create=-1 afterCreate=-1 retry=-1 closeRetry=-1
```

解码发生在资源获取之前，错误后可幂等关闭；正常内核关闭成功后可再启动。进入 New/Start 后若失败，则无法确认上游内部清理结果，后续关闭和重启持续失败。已有探针消费者同步保留尝试标记，不再跳过内核清理或将关闭失败快照显示为 stopped。

实验结束后已恢复正式应用页面：基线 `38f10f2`，签名包 SHA-256 `45d78d096a14f24df3187eec8249845299d845ad6f5adc22037ae07a81fe310f`；单内核包检查与 67 项 SBOM、安装启动为 `PASS`。页面显示 `pp-box-1`，临时探针页面已替换；这仍是正式工程骨架，不代表 VPN 已接入。

## 固定产物可复现性

2026-10-11 在 `9a65b17` 以 [`build_box.py`](https://github.com/shpirt/proxypane/blob/9a65b173900bd240e182a14b4bc7179765b1e3f6/spikes/sing-box/build_box.py) 和 `--expect-sha256` 于两个新目录各从零构建一次：从固定提交导出源码、`make.bash` 构建 OHOS Go `go1.26.7`、下载并校验模块，再编译包装 [`box_session.go.fixture`](https://github.com/shpirt/proxypane/blob/9a65b173900bd240e182a14b4bc7179765b1e3f6/spikes/sing-box/box_session.go.fixture) 与 [`session_owner.go.fixture`](https://github.com/shpirt/proxypane/blob/9a65b173900bd240e182a14b4bc7179765b1e3f6/native/cores/sing-box/session_owner.go.fixture)。主机为 macOS arm64，bootstrap Go `go1.27.1`，Native SDK OHOS clang 15.0.4。结果为 `PASS`：两次 `libppsingbox.so` 均为 `337d9750…`，与注册表一致，头文件均为 `51ab1d94…`。两次的源码导出、包装与 owner 摘要也相同，其中源码导出与 [2026-10-08 可复现构建](2026-10-08-repro-build.md)相同，包装为 `db5547e8…`，owner 为 `f7627435…`。清单与日志的记录 ID 为 `2026-10-11-box-owner`（`repro`）。本项只证明构建可复现，不证明运行行为。

## 限制

- 此实验不创建 VPN，不验证 TUN、逐 socket 保护、流量、真实关闭失败的资源回收或 Extension 进程终止。不能替代 M2 真机契约回归。
- 上游固定版本的 Start 内部调用 Close 但丢弃其错误，Close 为一次性操作；New 失败也可能不返回部分对象。保留清理未确认是门禁，不是修复上游资源泄漏。需要进程终止后重新核验，不能用再次 Close 的已关闭错误当作资源释放成功。
- C++ 保护桥接的环境退出与回调排空尚未迁入正式工程；已有探针的构建成功不证明其完整生命周期。
- 独立复核范围及失败对照记录在所属任务；原 M1 设备证据对应旧产物，不自动转移到本库。
