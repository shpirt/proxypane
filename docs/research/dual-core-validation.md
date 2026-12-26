# M4-001 · 配置校验的执行位置与生效时机

2026-12-18 方案评审稿。依据 [ADR 0015](../decisions/0015-dual-core-process-isolation.md) 和 [实验 C](../evidence/2026-12-17-dual-core-offline.md)。本页不改变导入、订阅或切换行为。

## 必须分开验证的三个问题

1. 能否读取候选并解释其含义？导入时可检查格式、大小、引用、平台限制和已支持的字段。无法判断的内容要明示，不能把未知能力静默丢弃。
2. 目标内核是否接受实际派生内容？校验需要绑定原文摘要、派生结果、内核及版本、策略与依赖资源。换版本、换策略或资源变化后，旧结果不能直接复用。
3. 会话能否启动？即使校验通过，权限、TUN、出口保护和运行资源仍可能失败。保留配置不等于保住当前连接。

## 已核对的实现

- [当前导入](../../apps/harmony/entry/src/main/ets/control/HarmonyProfileAccess.ets)先派生配置，再调用 [PpBoxCheckConfig](../../native/cores/sing-box/box_session.go.fixture) 解码、构造和关闭实例。[存储](../../modules/profile-store/ProfileStore.ts)回读候选并校验后才替换索引。[单核重载](../../native/bridge/session/session_owner.cpp)在关闭旧实例前检查。将校验推迟到启用会改变导入和订阅的承诺。
- mihomo v1.19.35 的 [测试入口](https://github.com/MetaCubeX/mihomo/blob/af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0/main.go#L175-L190)使用解析路径。[ParseRawConfig](https://github.com/MetaCubeX/mihomo/blob/af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0/config/config.go#L627-L642)为地理数据加载和下载暂时应用候选设置。[temporaryUpdateGeneral](https://github.com/MetaCubeX/mihomo/blob/af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0/hub/executor/executor.go#L386-L430)会更新模式、解析器、拨号参数和资源地址。返回时回滚无法排除并发转发读到临时值。仅串行化校验请求仍不足。[实验 E](../evidence/2026-12-18-mihomo-offline.md)已观察到主机回环请求和手机、平板上的文件变化。设备对外联网与运行中会话干扰测试仍为 NOT RUN。
- [华为进程模型](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/process-model-overview)和实验 C 均不支持把标准子进程当作当前手机基线。同进程 Worker 无法隔离原生全局变量。平板单独成功的 sing-box 子进程实验不能替代手机验证。

## 选项与代价

| 选项 | 能力和限制 |
| --- | --- |
| 独立子进程立即校验 | 语义最接近现状。保留为未来可用能力，暂不引入两套平台行为。 |
| 运行中的同核实例旁校验 | 已验证的 sing-box 路径可保留。跨核不可用，mihomo 还需排除上面的全局副作用。 |
| UI 装载一个合并编译的 Go 校验库 | 一个 Go runtime 能否同时链接、保持行为一致尚未验证。会在 UI 进程中引入两种实现，超出单实现约束。两份上游 go.mod 直接比较有 32 个同路径模块声明版本不同，[mihomo](https://github.com/MetaCubeX/mihomo/blob/af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0/go.mod#L151) 还替换了 protobuf。该差异提示需核对[另一侧依赖](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/go.mod)，不证明构建冲突。 |
| 导入预检、用户启用时完整校验 | 备选。可在无 VPN 权限时导入，不需要在 UI 加载另一内核。代价是部分错误延迟暴露，跨核失败可能已经断网。 |

## 应用级切换的补充方案

[实验 D](../evidence/2026-12-18-dual-core-restart.md)验证了先释放 Extension 再重启应用的双向切换。UI 和 VPN 进程可分别加载同一种实现。可优先验证在 UI 进程内进行当前内核的即时校验。延迟校验作为备选。

## 实验 E 阶段结论

[主机和双端对照](../evidence/2026-12-18-mihomo-offline.md)表明原始解码漏掉无效引用，完整解析可能下载资源、删除文件并改变进程状态。重启切换解决了两套运行时的装载冲突，仍需单独验证同一内核连续校验时的影响。

[固定地理库补测](../evidence/2026-12-18-mihomo-offline.md#补测固定地理数据库)验证了本地正例和恢复路径，也发现已初始化的解析器会接受损坏资源。当前内核在 UI 进程校验的方向可以保留，正式采用前仍须满足[资源和会话约束](../evidence/2026-12-18-mihomo-offline.md#阶段结论)。
