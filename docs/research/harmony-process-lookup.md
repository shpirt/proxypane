# HarmonyOS 上的连接归属与 sing-box 进程查询

2026-12-26 核对 HarmonyOS 7.0 / API 26 SDK、华为公开文档和[固定内核](../../config/cores.json) sing-box v1.14.7 及其客户端子模块。[平板对照](../evidence/2026-12-26-process-lookup.md)覆盖旧内核的查询失败和修复后的流量，HarmonyOS 连接归属 API 真机验证为 `NOT RUN`。

**结论**　OHOS 构建禁用进程查询，保留原生规则求值。平台仍按[应用范围](../configuration.md#隧道与应用范围)决定哪些应用进入 VPN。流量进入 TUN 后，内核无法据此识别每条连接的发起应用。

## 为什么仅关闭开关不够

1. [路由器](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/route/router.go)把 `route.find_process` 和[路由、DNS 规则中的查询需求](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/route/rule_conds.go)做逻辑或，递归检查逻辑子规则。即使开关为 `false`，进程名、路径、包名、用户或 UID 条件仍可触发查询。
2. [规则集元数据](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/route/rule/rule_set.go)单独标记进程和包名条件。非内联规则集会让路由器预先创建查询器，规则集更新可改变查询需求。只扫描导入的 JSON 会漏掉后续变化。
3. `UsePlatformConnectionOwnerFinder()` 返回 `false` 时，路由器回退到 `process.NewSearcher`。OHOS Go [匹配 Linux 构建条件](../evidence/2026-10-08-protect-coverage.md#源码核对2026-10-13)，选中[Linux 查询器](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/common/process/searcher_linux.go)。它先用 [netlink](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/common/process/socket_diag_linux.go) 查 socket 的 inode 和 UID，再尝试从 procfs 获取进程路径。
4. 改用平台查询器但始终返回错误也有代价。[searchProcessInfo](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/route/process_cache.go) 在读缓存后处理错误，每次失败仍会写 INFO，命中缓存的错误也一样。过滤日志仍会执行查询。

## 方案与代价

| 方案 | 取舍 |
| --- | --- |
| 在 OHOS 禁用查询器 | 采用。覆盖路由、DNS 和更新后的规则集，避开 Linux 探测。配置派生行为见[进程匹配](../configuration.md#进程匹配)。 |
| 删除条件或整条规则 | 删除条件可能放宽匹配，删除整条规则会丢掉逻辑分支和原有动作。拒绝整个配置也会阻断其中可用的域名、地址等规则。 |
| 接入平台归属查询 | 暂缓。可单独评估数字 UID。包名另需权限，进程名和可执行路径还需要独立来源。 |

[构建补丁](../../native/cores/sing-box/process-lookup.patch)只调整 Go 文件的目标平台条件。OHOS 复用上游 [stub](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/common/process/searcher_stub.go)，创建查询器时返回 `os.ErrInvalid`。固定版本的路由器识别这一结果，继续启动且不安装查询器。后续连接直接跳过查询，保留正常的 INFO 日志。升级时按[构建说明](../../native/cores/sing-box/README.md#会话包装受控数据路径)重新核对。

**规则边界**　没有 `ProcessInfo` 时，[包名](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/route/rule/rule_item_package_name.go)等依赖归属的条件为假。[原生逻辑](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/route/rule/rule_abstract.go)仍生效。仅按包名拒绝的规则可能落空，给同一条件加 `invert: true` 反而可能拒绝所有连接。逻辑或中的其他分支仍可命中。不能用这些条件保证应用隔离。

## 移动客户端对照

[libbox](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/experimental/libbox/service.go) 将归属查询交给客户端。以下差异只适用于上述版本。

- [SFA](https://github.com/SagerNet/sing-box-for-android/blob/f8d872366f15945f2bde7ebd2f8c47079ff36494/app/src/main/java/io/nekohasekai/sfa/bg/PlatformInterfaceWrapper.kt) 在 Android 10 及以上调用 `getConnectionOwnerUid`，旧版经 [libbox 查 procfs](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/experimental/libbox/connection_owner_android.go)。再用 `getPackagesForUid` 补充包名列表。
- [SFI](https://github.com/SagerNet/sing-box-for-apple/blob/47bb90d8fd129e6872772fc70e9f401ef62f41b4/Library/Network/ExtensionPlatformInterface.swift) 的普通 iOS 构建在 `findConnectionOwner` 抛出 `Not implemented`。同文件的辅助服务只用于 macOS 系统扩展或 `JAILBREAK` 分支。

## HarmonyOS 能力与复核条件

- [Network Kit](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-net-connection/) 从 API 23 提供 `connection.getConnectOwnerUid` 和 `getConnectOwnerUidSync`，限 VPN 应用，要求 `ohos.permission.GET_NETWORK_INFO`。同步接口限 Stage 模型。按协议和两端地址、端口查询，未命中返回 `-1`。
- 缺少端口或端口为零会放宽匹配。即使两端信息齐全，UDP 未匹配时仍可退回只按本地端点查询。返回 UID 无法证明远端也匹配。
- [Ability Kit](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-references/js-apis-bundlemanager/) 的 `getBundleNameByUid` 及同步接口从 API 14 提供。第三方应用需 `ohos.permission.GET_BUNDLE_INFO_PRIVILEGED`。[应用清单](../../apps/harmony/entry/src/main/module.json5)已声明网络信息权限，未声明此包信息权限。

若重新评估 UID 桥接，先在目标签名的 VPN 扩展内，用两个已知应用交叉验证 IPv4、IPv6 的 TCP 与 UDP，覆盖端口复用、远端不符、未命中和权限拒绝。出现误归属时停止把结果用于路由。接入前还需验证查询时延、并发上限、超时与停机后迟到回调的处理，并核对日志是否暴露应用身份。
