# M1-002：Go 桥接与 sing-box 最小流量

- 状态：ready（工具链研究可并行；系统 VPN 集成依赖 M1-001）
- Owner：待执行时认领；评审者：另一 Agent
- 依赖：官方 Native SDK；候选 Go 移植方案；[M1-001](M1-001-vpn-spike.md) 的设备与平台回调证据
- 关联：[内核研究](../research/core-feasibility.md)、[架构](../architecture.md)、[当前家族与配置决策](../decisions/0003-clash-family-compatibility.md)

## 目标与范围

证明固定版本 Go runtime 与 sing-box 可以在目标 HarmonyOS 手机上通过受控 ABI 运行，并接入系统 TUN 完成最小代理流量。研究与记录先于完整业务开发。

允许修改 `spikes/native-core/`、候选内核清单、本任务、内核研究与脱敏证据；M1-001 的工程改动由协调者集成。非目标：Clash 衍生实现的正式接入、完整配置转换、商用性能宣传、公开发布、下载未知预编译内核作为发布依赖。本任务聚焦 sing-box 的 Go 桥接；输出的公共 ABI 不得要求其他实现使用 Go，clash-rs 等另行验证其语言运行时。

## 执行步骤

1. 记录标准 Go 与候选移植工具链来源、revision、补丁、sysroot/clang/libc、目标 ABI 和维护状态。不得把 `GOOS=linux` 输出当作成功证据。
2. 先编译/加载最小 Go 库，比较可维护的 c-shared/c-archive 路径；通过 Node-API → C → Go 调用与反向回调，验证线程、GC、cgo pointer、内存分配/释放、stop 后无回调。
3. 固定 sing-box 候选版本，列出 libbox 平台接口、TUN/网络相关系统调用与所有出站拨号入口。只实现已需要的能力，对不支持接口明确报错/声明能力。
4. 依据 M1-001 选定的出口保护策略桥接openTun/network：process模式先证明宿主/Native覆盖范围并等待成功；socket模式逐拨号保护且不阻塞事件线程。取消/超时/死亡/晚返回不能放行联网或导致fd复用竞争，不能继承旧服务epoch的保护结果。
5. 使用不含真实凭据的测试配置模板、本地注入测试凭据，完成 TCP、UDP、DNS 与所声明 IPv6 策略。用受控服务器/路由观察确认出口，测量启动、吞吐、RSS 和耗电基线。
6. 注入保护失败、TUN创建失败、内核启动失败、网络丢失、停止中回调；验证不会未保护发送、重复关闭或遗漏释放。完成100次启停和后台/切网测试；单独杀Extension与杀entry主进程分别核验数据路径终止、系统资源回收与重启不自动重放，不能依赖onDestroy。
7. 记录补丁集与复现构建命令，固定清单，提出正式 ABI/adapter 方案及 go/no-go。

## 验收

- [ ] 可从记录的源码与工具链重复产生可装机 Native 产物，版本/校验和完整。
- [ ] 真机 Go 调用、跨线程回调、生命周期与内存压力测试通过；错误路径有清理证据。
- [ ] 系统 VPN TUN 与实际 sing-box 串通，TCP/UDP/DNS 出口可观察；不支持网络栈明确拒绝或阻断绕过。
- [ ] 所有运行时出站连接均被选定的出口保护策略覆盖，包括DNS bootstrap、探测及远程资源；进程作用域与服务epoch有证据。
- [ ] 100 次启停、切网、后台实验无未解释的 fd/内存增长、回流或假连接。
- [ ] 源码、补丁、依赖和授权材料可追溯；明确正式集成的维护成本。
- [ ] M1 结论与性能基线记录；不能只以主机单测或 fake adapter 判定通过。

## 验证记录

立项阶段仅运行了主机 `go version` 与 `go tool dist list`，结果见 [内核研究](../research/core-feasibility.md)。未构建 HarmonyOS Go 库、未加载 sing-box、未测真机流量。执行者按 [设备模板](../templates/device-evidence.md) 追加证据。

## 风险、阻塞与下一步

风险：Go runtime/ABI不兼容、上游系统调用假设、同步回调桥接、全局状态不能重启、补丁无维护来源。阻塞：系统 VPN 数据路径等待 M1-001 实测接口；可先独立研究工具链与最小 Native 加载。下一步：核验移植方案一手来源并建立最小 Go 库，不先拉全量应用依赖。
