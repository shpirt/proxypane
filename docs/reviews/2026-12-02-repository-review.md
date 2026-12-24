# 全库代码审查报告

- 审查基线：`34201f318cb869952d2c94d80cca8f6797324da0`，初始工作区无未提交改动。
- 日期：2026-12-02。
- 结论：本轮审查结果 **FAIL**，发现 7 项 P2 缺陷；包括 2 项主机行为复现和 5 项静态路径确认。本报告同时评价代码质量，不作为发布验收，也不代表全库逐行覆盖。
- 优先顺序：先修重连与运行/所选配置身份错配（R3/R4）、存储提交语义（R5/R6），并行修 DNS 与脱敏（R2/R1），随后补 N-API 失败清理（R7）。P2 表示需安排修复的确定问题，不表示已发生生产事故；未确认风险另列。
- 方法：按应用/领域、Native/内核、工程工具分区静态审查，交叉复核重要调用链，并执行可用主机检查。不修改产品代码。

## 后续处置索引

原结论仅适用于审查基线。下列提交随 [PR #37](https://github.com/shpirt/proxypane/pull/37) 合入。当前内核日志按 [ADR 0012](../decisions/0012-kernel-logs.md) 保留原文，不能依赖 R1 当时的过滤策略分享日志。

| 编号 | 后续改动 | 提交 |
| --- | --- | --- |
| R1、R2、R7 | 当时的 Digest 过滤、DNS TCP 回退及停止任务清理 | [53c7866](https://github.com/shpirt/proxypane/commit/53c78664f7940ecdbff3d0753f4779c3a1eb0198)、[448c93f](https://github.com/shpirt/proxypane/commit/448c93fb7e2542c4cd506b27c63bdb00a0f8e94b) |
| R3、R4 | 重连忙态与运行配置归属 | [b69e532](https://github.com/shpirt/proxypane/commit/b69e532fd82f70796580f38f55353123f2c8676e) |
| R5、R6 | 订阅链接原子提交和提交后的清理 | [6c2831b](https://github.com/shpirt/proxypane/commit/6c2831bee81bf2fb6ac5989569b62133bff2a00f) |

## 已确认问题

### R1 / P2：Digest Authorization 多字段脱敏不完整

位置：[log_ring.cpp](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/native/bridge/session/log_ring.cpp#L167-L185)。

未引号值的扫描遇到空格、逗号等即停止；虽然识别 `Digest` 方案，却只遮盖首个字段。直接链接实际实现调用 `SanitizeLogText` 的主机复现结果为 **FAIL**：

```text
输入：Authorization: Digest username=alice, nonce=SUPERSECRET, response=SECRETRESPONSE
输出：Authorization: Digest ***, nonce=SUPERSECRET, response=SECRETRESPONSE
```

以上全部为人工测试占位值。后续鉴权材料可进入日志环和日志拉取结果。未验证真实内核是否会输出该形式头部，不声称已发生设备凭据泄漏。

建议：对 Authorization 整个值进行脱敏，不沿用普通单值键的 token 截止规则；添加多字段 Digest、带引号字段和含空格值的回归测试。

### R2 / P2：本地 DNS 的 TCP 回退失败被吞，阻止备用服务器尝试

位置：[box_session.go.fixture](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/spikes/sing-box/box_session.go.fixture#L781-L827)。该文件是正式内核构建使用的输入，不只是历史探针。

触发：第一台物理 DNS 返回 UDP 截断响应（TC=1），随后 TCP 拨号、写入、读取或解包失败，同时存在可用的第二台 DNS。代码丢弃 TCP 错误，最终返回原始截断 UDP 响应及 nil；外层 `Exchange` 将其视为成功并提前返回，无法尝试后续服务器。

影响：需要 TCP 的大响应查询可能得到不完整结果，原本可用的备用 DNS 不起作用。静态控制流核验为 **FAIL**；设备行为复现为 **NOT RUN**。

建议：TCP 回退失败须返回错误，供外层尝试下一台服务器；完整验证 TCP 响应并拒绝仍截断的响应。增加“首台 UDP 截断 + TCP 失败、次台成功”的测试及失败对照。

### R3 / P2：重连按钮被自身 busy 守卫拦截

[按钮](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/apps/harmony/entry/src/main/ets/pages/Index.ets#L2326-L2327) 调用 `runConnect`，后者在调用 action 前设置 `connectBusy=true`（1328–1342）；而 `reconnectSelectedProfile`（1692–1703）发现该标志立即返回。按钮路径不会停止或启动会话。提取实际方法并注入调用计数器的主机验证得到 stops=0、starts=0；功能结果 **FAIL**，设备测试 **NOT RUN**。建议只由一个操作层拥有 busy 守卫，并对按钮到执行器的完整调用链加测试。

### R4 / P2：在线节点选择持久化到待连接配置

[Index.ets](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/apps/harmony/entry/src/main/ets/pages/Index.ets#L1225-L1227) 在线控制的是当前会话，却按 `selectedProfileId` 保存偏好。UI 允许 A 正在运行、B 被选中等待重连，因此此时给 A 选节点会污染 B 的持久化偏好，并丢失 A 的选择。异步请求完成期间选择变化也可能触发。建议在请求发起时捕获运行配置 ID 和会话 epoch，用运行配置解释在线能力、完成时核对身份；所选配置只用于离线预选。静态核验 **FAIL**，设备复现 **NOT RUN**。

### R5 / P2：订阅 URL 与索引更新缺少共同提交点

[ProfileStore.ts](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/modules/profile-store/ProfileStore.ts#L376-L392) 先覆盖 URL 密文，再保存 host/status 等索引。若索引写入失败，调用报错，但实际 URL 已改，旧 host/status 仍保留。后续刷新会访问新地址而非用户以为保留的旧地址。建议将 URL 存为不可变版本并由索引原子切换引用，或采用可恢复事务；增加第二次写入失败及崩溃恢复测试。静态核验 **FAIL**，专用故障注入 **NOT RUN**。

### R6 / P2：提交后的旧文件清理失败被报告为更新失败

[更新与回滚](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/modules/profile-store/ProfileStore.ts#L290-L347) 已保存新的 current 索引后，删除旧修订失败仍向上抛异常。因此用户收到失败，但实际配置已更新或回滚。建议区分提交结果与清理结果，提交后清理进入可重试回收流程并明确告警，不伪装为未提交失败；增加 remove 失败测试。静态核验 **FAIL**，专用故障注入 **NOT RUN**。

### R7 / P2：停止控制服务的失败分支泄漏 async work

[control_server.cpp](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/native/bridge/control/control_server.cpp#L222-L228) 创建 async work 成功后，若创建 Promise 或入队失败，仅重置 stopping，未删除已创建的工作句柄。建议分步骤检查并采用 RAII，在所有后续失败分支调用 `napi_delete_async_work`。静态核验 **FAIL**，N-API 故障注入 **NOT RUN**。

## 代码质量评价

### 优点

- 领域与平台存在明确接口边界，配置存储采用加密、不可变正文修订与串行写入；会话协调器和资源驱动分离，取消、迟到完成和清理失败有显式状态。
- Native 会话所有者集中管理保护队列和描述符所有权，Go 关闭不确定状态不被伪装成成功；这些原则值得保留。
- 构建校验不仅看编译退出码，还核验内核摘要、ELF/SONAME、打包库清单与 SBOM；CI 区分 PASS 与 NOT RUN，文档明确主机与真机证据边界。

### 改进优先级

| 优先级 | 质量问题与依据 | 建议与验收 | 成本 |
| --- | --- | --- | --- |
| 高 | 页面控制器仍有 2623 行，混合连接、订阅、策略、节点、通知与存储；R3/R4 显示状态归属实际出错 | 提取可独立测试的会话操作与配置选择控制器；统一 busy 所有者，区分 running/selected 身份；保持 ArkUI 页面只做投影和事件转发 | 中 |
| 高 | 存储提交点与清理错误混合，见 R5/R6 | 为每个写操作写出提交点、失败后的可见状态和恢复策略；先补故障测试，再小步重构，不做无依据全面重写 | 中 |
| 高 | [测试 fake](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/tests/profile/store.test.cjs#L8-L23) 声明 failRemoves，但 remove 完全不读取该字段 | 真正注入删除失败，断言磁盘和返回结果；添加一个应失败的对照，证明测试可捕获提交后清理问题 | 低 |
| 中 | UI 测试未覆盖 R3 的实际组合调用；单方法正确不代表组合正确 | 覆盖用户事件→守卫→执行器→持久化全链，加入运行/所选配置分离与异步完成时身份变化 | 中 |
| 中 | Native session 与控制服务的生命周期保护不一致，N-API 失败回滚分散 | 统一可审计的句柄所有权模式，明确 create/queue/finalize/环境退出的释放责任，增加失败矩阵 | 中 |
| 中 | 正式 Go 内核实现存于 spikes 下的 fixture，易被误认成仅实验代码 | 文档与构建入口显式标记生产输入；后续迁移到正式内核目录时保持摘要和产物验证，不仅移动文件 | 中 |

不建议为了减少行数机械拆文件，也不以命名风格替代行为和维护收益。优先解决状态所有权、提交语义和有效故障测试。

## 防御缺口与待验证风险

- 原始内核错误公开日志路径：[session_owner.cpp](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/native/bridge/session/session_owner.cpp#L85-L90) 和关闭失败分支保存原始错误；[Snapshot](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/native/bridge/session/session_owner.cpp#L252-L271) 仅转义错误；[环境清理钩子](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/native/bridge/session/session_napi.cpp#L455-L464) 将整个快照以 `%{public}s` 输出。应改为有限错误码或输出前脱敏。通路已核验，但固定内核何种错误实际携带凭据尚未证明，不能称为已发生泄漏。
- 网络恢复事件边界：`available(A) → lost(A) → 防抖执行 → available(B)` 且无后续 propertiesChange 时，恢复不再发送 network-change 回调。但失网已执行 ResetNetwork，DNS 也独立刷新，尚无证据证明功能失败；不列为确定缺陷。对应功能测试 **NOT RUN**。
- [控制桥接](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/native/bridge/control/control_server.cpp#L104-L118) 的 worker 捕获裸 TSFN，未采用 session dispatcher 的 finalize/环境退出门禁；若环境退出但进程和 worker 存活，可能继续调用旧句柄。实际平台触发和后果 **NOT RUN**，建议专项验证，不定为已复现 UAF。
- 控制端拒绝连接的发送未用 MSG_NOSIGNAL；进程实际 SIGPIPE 处理及后果仍待核验，不作为确定崩溃缺陷。

构建维护补充：核心版本、commit、tags、ABI 在 [注册表](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/config/cores.json#L10-L47) 与 [构建脚本](https://github.com/shpirt/proxypane/blob/34201f318cb869952d2c94d80cca8f6797324da0/spikes/sing-box/build_box.py#L13-L34) 重复维护。建议以注册表为来源或加入一致性测试，产物摘要继续独立验收，不由构建自动覆盖。当前未发现已发生的值漂移，此项为低至中成本维护建议。

## 验证记录

| 检查 | 结果 | 说明 |
| --- | --- | --- |
| `python3 scripts/git_guard.py install` | PASS | 已启用仓库 hooks |
| `python3 scripts/ci.py` 总体 | NOT RUN | 命令退出 0；非严格模式不能据退出码视为全通过 |
| 仓库规则、脚本测试、Native bridge、probe TCP、probe TUN | PASS | 已运行的 5 组 |
| session coordinator、profile store、native session、device fixture | NOT RUN | 未配置 PP_NODE / PP_TSC |
| sing-box session owner | NOT RUN | 未配置 PP_GO |
| Digest 脱敏定向复现 | FAIL | 保留后续鉴权字段 |
| 应用构建、签名、设备网络行为 | NOT RUN | 本轮未执行 |

## 覆盖与限制

本轮面向整个仓库分区审查，以关键路径深读结合工程检查完成一轮风险导向 review；400 个受版本控制文件不等于全部文件均已逐行深读。

| 范围 | 实际覆盖 |
| --- | --- |
| 应用与平台 | 深读 Index、SwitchProfileSheet、LocalSocketTransport、HarmonyPreferencesStorage、VpnAuthObserver、VpnAbility |
| VPN 生命周期 | 深读 SessionCoordinator、ResourceSessionDriver、ExtensionSession、NativeCoreResource、ProfilePreparation、HarmonyTunnel、HarmonyNetworkMonitor；ExtensionHost 重点审查模式操作和网络重置 |
| 领域与存储 | 深读 ControlSessionClient、SessionPreferences、BatchProbe、PolicySwitch、VpnNotification、ProfileManager、ProfileStore、SecretBox、HarmonyStore、HarmonySubscriptionTransport |
| Native | SessionOwner、保护队列、session N-API、控制 IPC 引擎与服务、日志环、sing-box C++ ABI，重点覆盖取消、排空、环境退出及失败路径 |
| Go 与探针 | 正式 wrapper 全文、Go owner、native-core 生命周期和构建、Harmony 探针构建入口；非所有遗留探针实现 |
| 工程 | 正式 build.py、sbom.py、core 注册表、CMake、build-profile、三份托管工作流、本地 CI；执行可用主机检查 |
| 测试与文档 | 存储 fake 与相关测试调用链、已有主机检查；阅读项目规则、架构、状态和路线图，不将历史设备证据复用成本轮运行结果 |

未逐行覆盖：其余展示组件与主题、EntryAbility、通知适配、NativeBindings、部分组装适配、SingBoxProfile/CoreSelection、ExtensionHost 其余部分、其余协议解析/诊断/格式化模块、全部测试体与突变工具、全部头文件及遗留探针。上述范围不能依据本报告判断无缺陷，后续宜优先补配置派生与协议入口专项审查。

第三方内核完整源码、系统 SDK、生成目录和私有设备证据不纳入全量人工审查。主机检查不证明应用可构建、真机网络可用或满足公开发布条件。未修复任何产品代码，未提交 Git；本轮仅新增本报告，另按仓库约定安装本地 Git hooks。
