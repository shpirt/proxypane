# M4-001 D · 应用重启与内核切换

## 范围

2026-12-18，基线 `b1868df` 加 [restart 探针](../../spikes/dual-core/restart/)。本轮 D 指应用级换核，早期讨论的延迟配置校验未实施。沿用 [A](2026-12-17-dual-core-load.md) 的 API 26 手机和平板（分别为 7.0.0.130、7.0.0.111）、两份固定 SO 和探针包名。复用 [B](2026-12-17-dual-core-exit.md) 的 PID 与锁联合检查。按[复现说明](../../spikes/dual-core/README.md#d--应用重启换核)构建和操作。

- restart 目录执行 `shasum -a 256 *.ets overlay.py | shasum -a 256` 得到 `54dc8299b011c0a2259d98aa029790c559a922d65abe39177bcb7d787fe29586`。
- 调试签名 HAP 94,401,445 字节，SHA-256 `df714a7eb0072c00e43ea8359aa768c827d2f9391e2572179d2c58f3ef1f4b60`。构建及 verify.py 库依赖、摘要检查 PASS。构建有 10 处可能抛异常的 ArkTS 告警。未重编内核。
- [ApplicationContext.restartApp](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-inner-application-applicationcontext) 自 API 12 支持，在主线程且应用获焦时调用，重启不触发 Ability 的 onDestroy。三秒内重复调用受限。官方接口说明不能作为旧进程已退出的证据。

## 观察

首先只在探针 UI 切换。两端均由 sing-box 切到 mihomo，在新 UI 加载后约 700 ms 立即尝试反向切换，收到 16000064。同步异常路径恢复并回读原选择 2，旧选择的进程仍运行。间隔超过三秒后手动切回 sing-box 成功。

| 设备 | UI PID 顺序 | 正向 / 反向请求至新 UI 入口 | 限频与重试 |
| --- | --- | --- | --- |
| 手机 | 31646 → 33726 → 34005 | 1211 / 1203 ms | PASS |
| 平板 | 58445 → 58660 → 59116 | 1273 / 1294 ms | PASS |

经许可断开原 VPN 后，显式启动同核 Extension 并创建限定探针自身的 TUN。每行从左到右为一次切换。时间取 PPExit 的系统启动后毫秒数，末列为新 UI 检查旧 PID 并获得进程锁、尚未调用目标内核时的时间。新进程不自动启动 VPN。

| 设备与方向 | 旧 UI / Extension PID | TUN ready | destroy 完成 | 旧 Extension 退出确认 | restartApp 请求 | 新 UI PID / 时间 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| 手机 sing-box → mihomo | 35515 / 35839 | 192706446 | 192707373 | 192707436 | 192707437 | 36377 / 192708641 |
| 手机 mihomo → sing-box | 36377 / 36424 | 192712166 | 192713156 | 192713245 | 192713246 | 36590 / 192714473 |
| 平板 sing-box → mihomo | 59116 / 59645 | 3127829928 | 3127830845 | 3127830950 | 3127830951 | 60951 / 3127832251 |
| 平板 mihomo → sing-box | 60951 / 60992 | 3127841847 | 3127842765 | 3127842841 | 3127842842 | 61117 / 3127844138 |

手机首次带 TUN 往返（34005 → 35149 → 35515）缺反向 Extension 日志，表中只采用完整补测。平板与手机均从系统观察到 vpn-tun，末次检查两端均无该接口，探针只剩 UI 进程。未恢复原 VPN。

表中每个 UI 和 Extension 的 PPDual 采样均为 before=0、after=目标位、b=-2、ok=1。各进程首次装载后调用 sing-box 指标或 mihomo 固定 YAML 解析，第二库装载请求被拒。旧 UI PID 消失且锁可取，新 UI 与下一次显式启动的 Extension 选择一致。双向有序切换 PASS。采样不能证明所有时间点的状态。

## 结论与限制

在上述两台设备上，主动释放旧 Extension 后通过应用重启切换固定内核可行。该方式允许 UI 和 Extension 各装载相同的一种实现，需重新评审 [ADR 0015](../decisions/0015-dual-core-process-isolation.md) 的 UI 约束。未验证由系统重启直接清理活动 VPN，不依赖该行为。

正式会话转发、实际订阅校验、mihomo 解析副作用、首次授权、失焦及异常死亡恢复、内存峰值、旧服务并发拉起均为 NOT RUN。不能将约 1.2–1.3 秒的样本视为连接恢复时间或固定等待条件。产品实现应在停止前处理限频，分开记录待切换和已生效选择，验证新进程装载成功后再提交，避免失败重启循环。

复核注意：原探针捕获隧道启动或退出超时后允许再次操作。若尚无 ready 回执，UI 可能还没有记录 Extension PID。该故障路径未纳入表中结果，遇到超时应终止该轮并核实探针退出，禁止继续点 Switch UI。同步重启被限频发生在另一条路径，已在两端实测。

原始输入见 `9f80af0`。后续修订在隧道流程失败时锁住操作，要求核实退出后重新开始。该修订的探针构建与库检查 PASS，签名包 SHA-256 `21ed7a2ba98e0670e96949478f988cfbe3dffadab33b30f961bb045179c6c360`。修订版真机故障注入 NOT RUN，不沿用原包实测结论。
