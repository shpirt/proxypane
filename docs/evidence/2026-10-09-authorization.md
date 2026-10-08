# VPN 首次授权（拒绝 / 允许）证据

## 对象与范围

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `2026-10-09-authorization` / [M1-001](../tasks/M1-001-vpn-spike.md)（授权与撤销行为） |
| 时间 / 执行角色 | 2026-10-09，Asia/Shanghai；平台验证执行者操作脚本，产品负责人在设备上点击授权弹窗 |
| 设备 / 系统 | 真机平板 WEB-W00，商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)`，API26 |
| 前置 | 卸载后重新安装探针，使 VPN 授权回到未授予状态；无其他 VPN 运行 |
| 启动方式 | UI 注册 `createVpnObserver().onAuthorizationResult` 后调用 `startVpnExtensionAbility(want)`，`want` 为同包 `bundleName`/`abilityName` 加顶层 `parameters`（会话 epoch 与注入的出站）。依据 API 参考：“从 API version 22 开始，支持在 VPN 首次启动时传递 want 中的 parameters 字段” |
| 观察 | UI 状态（hilog `VpnStatus`）、Extension `onCreate` 收到的 Want 的 `bundleName`/`abilityName`/`action` 与参数**键名**（不记录值）、外部 `vpn-tun` 与进程 |
| 源码 | `6bd691e` 加 Want 键名诊断（未提交）；已归档 |

| 对象 | 字节数 / SHA-256 |
| --- | --- |
| 可恢复源码 `source.tar` | 877056 / `ae7e5ccce8fadbeed4b9405f0fe851b08246975e2af29cae34be70714f69bd2b` |
| 第二次重装所用 `final-signed.hap` | 43490198 / `a2915b6562148222eb1c5719681e7ced6d345077561fd9d05b2cf537dd8b680f` |

第一次重装（步骤 1–3）所用 HAP 为[控制命令语义证据](2026-10-09-control-semantics.md)中的 `f9488742…`，不含键名诊断。原始记录保存在 `private-evidence/2026-10-09-authorization/`。

## 实际观察

| 步骤 | 操作 | 实际观察 |
| --- | --- | --- |
| 1 | 未授权，点击启动；弹窗点“拒绝” | 系统应用 `com.huawei.hmos.vpndialog` 显示弹窗；约 3 秒后授权回调为拒绝；`startVpnExtensionAbility` 的 Promise 被拒绝且没有错误值（无错误码）；Extension 未启动，无 `vpn-tun`；UI 未宣称成功 |
| 2 | 再次点击启动；弹窗再次出现，点“允许” | 拒绝不被记住，弹窗再次出现。授权回调为允许，Promise resolve，系统随即启动 Extension；但 `onCreate` 收到的 Want 不含调用方的 `probeEpoch`/`probeOutbound`，探针以“缺少会话 epoch”拒绝并停止，无 `vpn-tun`，UI 未宣称成功 |
| 3 | 已授权后点击启动 | 无弹窗；Want 含调用方参数；TUN 建立，经代理与直连的 HTTP 均 `301`，正常停止 |
| 4 | 再次卸载重装后点击启动，点“允许”（含键名诊断） | 同步骤 2。`onCreate` 的 Want 键为 `abilityName, appName, bundleName, callingPid, callingUid, myParams, moduleName` 及 `ohos.aafwk.param.caller*` 等，顶层无调用方参数 |
| 5 | 步骤 4 后约 3 秒自动重试启动 | 无弹窗；Want 含 `probeEpoch`、`probeOutbound` 及 `caller*` 键；TUN 建立后正常停止 |

产品负责人另报告：设备上未找到撤销 VPN 授权的入口；卸载应用会清除授权（步骤 4 中弹窗再次出现可佐证）。

## 结论与限制

- 结果：拒绝路径 **`PASS`**；已授权启动 **`PASS`**；首次允许后携带参数启动 **`FAIL`**（参数未到达顶层，探针按设计拒绝联网，未误报）；弹窗取消与撤销 **`NOT RUN`**。
- 拒绝路径安全：无 Extension、无 TUN、无误报；拒绝时启动 Promise 不带错误码，原因只能从授权回调得知。拒绝后再次启动会重新弹窗。
- **首次允许后的启动不携带调用方参数（顶层）。** 系统在授权后自行重建 Want 启动 Extension，与 API 参考“API 22 起首次启动可传 parameters”的描述不一致，或参数被嵌套在未说明的 `myParams` 中（本轮只记录键名，未区分）。该现象也解释了 2026-09-22 首次授权“允许回调与 start resolve 却无有效快照”。官方示例不经 Want 传参数（见[平台研究](../research/platform-feasibility.md#官方示例与-faq-对照2026-10-09-核验)）。
- 产品约束：Extension 不得依赖启动 Want 的参数；须从应用自身持久化状态读取当前会话请求，或在收到“允许”回调后由 UI 重新发起启动（步骤 5 已证实可行）。缺少有效会话请求时 Extension 必须拒绝联网（探针已如此处理）。
- 本证据不证明：`myParams` 的内容；弹窗取消（返回键/外部关闭）与迟到同意；设置中撤销授权（未找到入口）；手机上的弹窗行为；授权在应用更新（非卸载）后是否保留。
