# M3-016 · API 26 沙箱探针

2026-12-23，基于 `4dc6c56` 导出的隔离工程和同批[探针](../../spikes/hilog/build_probe.py)，主要核对[华为 HiLog API](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-hilog/)在设备上的行为。仅使用合成数字标记。正式包未启用沙箱。

## 复现

1. 在仓库根目录按[开发流程](../workflow.md#构建复用与清理)准备当前固定内核、依赖和本地调试签名环境。执行 `python3 -B spikes/hilog/build_probe.py --core-artifacts <固定产物目录> --module-cache <Go模块缓存目录>`。脚本在临时副本生成调试签名、替换入口并添加独立 Native 方法。产物位于 `build/tmp/hilog/`，只使用本次成功输出的文件名和摘要。
2. 核对设备没有同名用户包。隔离包名为 `com.example.proxypane.qacheck`，不启动 VPN。安装后冷启动 EntryAbility，等待自检结果。每次冷启动才有初始策略对照。上半屏显示打印许可，下半屏报告本轮标记在文件内是否可读。只读最近 300 秒的文件。原探针最多取 8 个文件，单文件达到 64 KiB 判定读取失败。后续修正见[第五批](2026-12-23-log-reliability.md)。
3. 用 `hilog -x -P <PID>` 只统计本轮固定标记。检查切换前后的对照、白名单内外。退出并重新启动隔离包，再看两轮文件计数与本轮标记。结束后回收本次临时安装。

## 结果

PASS。开发者模式平板，API 26，调试签名 HAP SHA-256 `fe763b754f0e8a67fea5c2cdae7a5e179d692136cb6d0cb344e020e481848f83`。两次冷启动结果相同。表中三位依次为 DEBUG、INFO、WARN，1 表示命中。

| 策略 | ArkTS 许可 | ArkTS 文件实读 | Native INFO 许可与实读 | 白名单外 WARN 文件实读 |
| --- | --- | --- | --- | --- |
| 初始 | 111 | 111 | 1 / 1 | 0 |
| INFO + PREFER_CLOSE_LOG | 011 | 011 | 1 / 1 | 0 |
| INFO + PREFER_OPEN_LOG | 111 | 111 | 1 / 1 | 0 |

- 使用 `PRIVATE_SANDBOX_ONLY`，白名单为应用域和 Native 域。输出切换前后系统控制台对照各 1 条。沙箱期间白名单内标记在控制台为 0，白名单外对照也未在控制台读到。不能假设未列出的域仍然正常输出。OPEN 在本机没有阻挡 DEBUG。
- 早期合成试验写完立即 flush，1.6 秒后当前文件仍为 0 字节，进程退出后可读。最终探针写完等 1.2 秒再 flush，1.6 秒后读取。两轮分别可见 1 个文件共 751 字节、2 个文件共 1502 字节。时序为本次观测，无法保证立即可读或崩溃不丢失。
- FAIL。另用 0.1.5 发布源码在本地制备 Release 自检和回装包。SDK 验签通过，应用签名证书与已装版本一致。手机拒绝本地安装，错误 9568322，安装来源不受信任。保留已装 Release，未关闭开发者模式，未发布。

## Release 编译与调试签名组合

PASS。以 `7568dc3` 加同批脚本改动，复现命令追加 `--release-mode`。先用 prepare 验证固定内核，在隔离副本执行 Release 构建，校验包内库、应用标记和签名前后的代码。独立应用显示为 PP Log Probe。两端安装同一份 HAP，SHA-256 `fd6d6331316078044d4d1281f6746aac9346ab54acc736ef414ccc4c20f5a9a0`。系统均报告 `debug=false`、`appProvisionType=debug`、`appDistributionType=none`。前者描述构建，后两者描述签名和分发。

两端的 ArkTS 与 Native 打印许可均与文件实读一致，白名单外 WARN 文件命中均为 0。下表各格为 ArkTS 三位结果及 Native INFO。

| 设备与开发者模式 | 初始 | CLOSE | OPEN |
| --- | --- | --- | --- |
| 平板，开启 | 001 / 0 | 001 / 0 | 011 / 1 |
| 手机，开启 | 011 / 1 | 011 / 1 | 011 / 1 |

同一平板再装默认构建（SHA-256 `4beadf0b9f07cd985b40a7591240e2d9f8939af681a485795b8040b7630e08d6`），系统报告 `debug=true` 和调试签名，实读回到初始 111、CLOSE 011、OPEN 111，三组 Native INFO 均命中。

Release 编译的平板初始未读到 INFO，OPEN 下两种语言的 INFO 都能读到。手机初始即能读到 INFO。不同设备的初始级别可能不同，不能用跨设备差异推断开发者模式开关的影响。关闭模式时先退出探针再冷启动，等待约 4 秒读取本轮标记。关闭后不能依赖 hdc，应记录屏幕结果或启动错误。

## 关闭开发者模式的边界

手机手动关闭开发者模式后，测试者反馈同一隔离应用无法打开。启动 FAIL，日志许可、沙箱实读均为 NOT RUN。无法由该现象推断日志等级，更不能把未启动计为写入 0 条。没有启动错误码，尚未确定商业系统拒绝的具体环节。

## SDK 与开源实现对照

核对本地 API 26 的 `@ohos.hilog.d.ts` 和 `hilog/log.h`。SDK 提供接口声明与注释，以下实现来自固定版本的 OpenHarmony，不能代替商业固件的实现和默认参数。

- [应用管理](https://github.com/openharmony/ability_ability_runtime/blob/a0047a48162ef9b18dd403c14925058d506c3d0f/services/appmgr/include/utils/appspawn_util.h#L65-L103)分别传递可调试和调试签名标记。常规应用的可调试标记同时检查构建的 debug 属性和调试 Profile。[进程创建](https://github.com/openharmony/startup_appspawn/blob/751538e417925348ef212077030f464355da71a4/modules/common/appspawn_common.c#L538-L549)还检查开发者模式，[HiLog](https://github.com/openharmony/hiviewdfx_hilog/blob/393d7e9a690edb76ed27e710b472623daf650dc8/frameworks/libhilog/param/properties.cpp#L334-L353)读取 `HAP_DEBUGGABLE`。这可以解释混合构建为何表现不同，不能由此断定所有调试签名应用都会被拒绝启动。
- [日志门槛](https://github.com/openharmony/hiviewdfx_hilog/blob/393d7e9a690edb76ed27e710b472623daf650dc8/frameworks/libhilog/hilog_printf.cpp#L531-L547)在应用域内对达到 OPEN 阈值的日志直接放行，低于阈值仍检查系统级别。CLOSE 先拒绝低于设定等级的日志，再检查系统级别。SDK 声明调试应用不受 setLogLevel 影响，本次调试包的 CLOSE 实读和该说明存在差异。不能依赖 OPEN 排除 DEBUG。ArkTS [设置入口](https://github.com/openharmony/hiviewdfx_hilog/blob/393d7e9a690edb76ed27e710b472623daf650dc8/interfaces/js/kits/napi/src/hilog/src/hilog_napi_base.cpp#L166-L185)和 [NDK 查询入口](https://github.com/openharmony/hiviewdfx_hilog/blob/393d7e9a690edb76ed27e710b472623daf650dc8/frameworks/hilog_ndk/hilog_ndk.c#L60-L73)使用同一进程内的 HiLog 实现。
- [写入顺序](https://github.com/openharmony/hiviewdfx_hilog/blob/393d7e9a690edb76ed27e710b472623daf650dc8/frameworks/libhilog/hilog_printf.cpp#L392-L455)先过级别检查，再进入沙箱。仅沙箱输出的应用日志提前返回，后面的回调不能作为补录通道。此版本[域判断](https://github.com/openharmony/hiviewdfx_hilog/blob/393d7e9a690edb76ed27e710b472623daf650dc8/frameworks/libhilog/hilog_printf.cpp#L336-L388)只在默认模式条件下调用域匹配，无法解释本机仅沙箱模式下白名单外标记未写入的现象。不得把域过滤作为隐私保证。
- [沙箱写入](https://github.com/openharmony/hiviewdfx_hilog/blob/393d7e9a690edb76ed27e710b472623daf650dc8/frameworks/sandbox_log/appbox_logger.cpp#L75-L181)先排队，后台线程写入映射缓冲区。flush 直接调用[文件层刷新](https://github.com/openharmony/hiviewdfx_hilog/blob/393d7e9a690edb76ed27e710b472623daf650dc8/frameworks/sandbox_log/app_file_manager.cpp#L194-L201)，未等待整个队列排空。不能把 flush 返回当成最后一条记录已经可读。
- [沙箱参数](https://github.com/openharmony/hiviewdfx_hilog/blob/393d7e9a690edb76ed27e710b472623daf650dc8/frameworks/sandbox_log/appbox_logger.cpp#L31-L40)包含每文件 2 MiB、50 个文件的轮转参数、16 KiB 映射缓冲区和每条 1024 字节。文件[按 PID 命名](https://github.com/openharmony/hiviewdfx_hilog/blob/393d7e9a690edb76ed27e710b472623daf650dc8/frameworks/sandbox_log/app_file_manager.cpp#L88-L115)，[淘汰和清理](https://github.com/openharmony/hiviewdfx_hilog/blob/393d7e9a690edb76ed27e710b472623daf650dc8/frameworks/sandbox_log/app_file_manager.cpp#L355-L430)扫描同目录匹配文件并跳过已检测到写锁的文件。不能保证只清理调用进程，也不能据此承诺商用设备的硬上限。系统 HiLog 归档另有独立策略。

PASS。临时 C++17 主机测试直接取上述版本 `hilog_printf.cpp` 的 `HiLogSetAppLogLevel`、`IsAppDomain`、`HiLogIsLoggable` 和 `HiLogPrintVerify`。将系统最终级别替换为 3 至 8，将沙箱输出替换为计数器。在应用域、仅沙箱模式下，对初始、CLOSE INFO、OPEN INFO 各跑五种消息级别，90 个组合的调用次数均符合预期。8 仅模拟高于所有消息的阈值，没有模拟系统停用开关、启动策略、写盘和商用进程。

## 已安装商店版本对照

PASS。手机上原有的 0.1.5，应用信息为 `app_gallery`、`release`、`debug=false`。开发者模式开启。核对前台与 VPN 两个进程，按应用包名、进程、Domain 和 Tag 确认来源。同名标签可能来自其他应用，不能只按标签归因。

1. 入口切回前台时，在主进程读到 `ProxyPaneUI` 的 INFO 前台事件。
2. 使用原版建立 VPN 后，对同一个扩展进程执行 `hilog -v epoch -t app -P <VPN_PID> -T ProxyPaneCore`，在设备端仅输出匹配本应用的时间、等级和是否为隐私占位符。计时 30 秒，去掉首尾不完整秒，29 个完整秒内观察到 135 条，全部为 INFO 且正文均为 `<private>`。其他等级无样本，不据此判定系统截断级别。
3. `hilog -w query` 显示系统归档任务包含 app 类型。本次未读取归档，无法据此判断单条记录是否写入磁盘。未改变设备日志策略。

对照发布源码 `c822448` 的 `LogFromCore`，原版向 HiLog 转发内核消息并标记 private。该版本没有新沙箱策略或自检入口。此处验证原版系统日志行为，不代表本分支或关闭开发者模式时的表现。

## Release 安装前提

按[安装错误 9568322](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/bm-tool/)逐项核对。对已验签的自检 HAP 提取 Profile，发布证书与 Profile 中的证书一致，类型为 `release`，分发类型为 `app_gallery`。该组合用于商店分发。本地 SDK 验签无法证明可直接安装。

- [指定设备发布流程](https://developer.huawei.com/consumer/cn/doc/App/agc-help-internal-test-guide-0000002295325149/)支持 HDC，当前仅限企业开发者的 Stage 应用。沿用有效发布证书，另申请[指定设备发布 Profile](https://developer.huawei.com/consumer/cn/doc/app/agc-help-internaltest-profile-0000002283260129/)，选中测试设备并核对权限。回装也要有对应的可安装产物。
- [应用市场邀请测试](https://developer.huawei.com/consumer/cn/doc/harmonyOS-faqs/faqs-appgallery-81/)沿用发布证书和发布 Profile，涉及上传与分发，不在本地探针脚本的操作范围内。调试签名构建不覆盖商用签名场景。

## 限制与决策

**已按源码确认，本轮无需处理。** 上述固定版本的调试标记传递、级别判断顺序、沙箱与回调的先后关系、队列刷新和清理范围，已足以支持[正式应用的取舍](../logging.md#系统日志)。不再为此重复制作本地商店签名探针，也不要求用户关闭开发者模式。

**真机 NOT RUN，本轮不阻塞。** 商用 Release 探针、关闭开发者模式后的日志实读、双进程写入与清理、轮转上限和长期留存。仅在计划依赖沙箱提供产品能力时，才需要通过受支持的分发渠道验证目标固件。保留上面的安装与启动 FAIL，不推断商用默认输出。
