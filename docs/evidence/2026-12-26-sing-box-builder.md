# sing-box 构建入口迁移复验

## 基线与方法

证据 ID 为 `CORE-MOVE-20261226-01`。2026-12-26 16:39–16:48（UTC+8），开发验证。以 `59ccda8` 为基线，受检工作区将构建器和 Go 会话包装迁入 [sing-box 适配目录](../../native/cores/sing-box/README.md)，调整构建器的相对路径和注册表入口。Go 包装、补丁、构建标签、ABI 和固定摘要未变。

1. 在准备新产物前保存已登记的库和头文件，与[上轮进程查询验证](2026-12-26-process-lookup.md)归档的内核清单核对。重建侧按[源码构建步骤](../../README.md#从零源码构建)运行新入口，使用全新工作目录、`--jobs 6` 和原固定摘要。使用 Native SDK 26.0.0.105、clang 15.0.4、宿主 Go 1.27.4、OHOS Go 1.26.7 和 sing-box v1.14.7（`pp-box-8`）。
2. 对同名文件逐一执行 `cmp`。用重建产物执行 `prepare`、`--check-only` 和 `debug`，强制重建 UI 测试工程（`python3 -B tests/ui/build.py --fixture latency --rebuild`）。

| 文件 | 逐字节对照 | 两侧 SHA-256 |
| --- | --- | --- |
| `libppsingbox.so` | PASS | `659b5ff3e93bc1de9d2b2ced24e0e2f0cd3ea61fa4da04e0aaf3509136144907` |
| `libppsingbox.h` | PASS | `e19dd944396743dd889f86b5f92bd3b44356043a06f1ab2389ca05027eb9ad59` |
| 内核 `manifest.json` | PASS | `04b92366d3baa41a692a451006f1a3ccc02515cdca1bb28c4a8403080571e1ba` |

目标进程查询源码选择、网络监视器回归、原包名 Debug 打包与 UI 测试工程构建均为 `PASS`。

## 平板冒烟

WEB-W00，HarmonyOS 7.0.0.111，API 26。DevEco CLI 1.3.1，独立包名，调试签名，应用 0.1.7（1000009）。HDC 安装的 HAP SHA-256 为 `f2a466dfcfed9cde684cf87be8056c6c40cd7eb2ebe4c0c40615738f46fe4baa`。签名包的库清单、依赖及内核可加载段与预期一致。仅在隔离副本的应用入口注入合成配置与请求，沿用[回环计数方法](2026-12-26-process-lookup.md#步骤与结果)，只将测试包纳入隧道。

冷启动连接、断开、重新连接、再次断开均为 `PASS`。两轮连接时界面均显示已连接，扩展进程和 VPN 隧道均可见。每轮并发发送四个编号不同的 IPv4 TCP 请求，主机每轮收到四个编号各一次。两次断开后界面均回到未连接，扩展进程及隧道均已消失。已卸载独立包、停止计数服务并移除反向转发。

## 限制

迁移前使用已留存的固定产物。逐字节对照仅覆盖表中三份文件。手机、正式签名、UI 自动化用例执行、外网与长稳测试均为 `NOT RUN`。
