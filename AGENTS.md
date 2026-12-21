# Agent 工作约定

先读 [README](README.md)、[当前状态](docs/status.md) 与 [路线图](docs/roadmap.md)；修改模块或接口前读 [架构](docs/architecture.md)。产品目标与约束见 [项目章程](docs/project-charter.md)，协作、证据与审查规则只在 [开发流程](docs/workflow.md) 维护。

## 硬性规则

- 改动 ArkUI 状态、组件传参或列表渲染前先读[状态管理指南](docs/arkui-state-management.md)。核对状态所有者、同 ID 数据替换和操作目标。正式应用、UI 测试和注入代码新增状态管理只用 V2。涉及存量 V1 时遵循[迁移边界](docs/tasks/M3-014-state-audit.md#迁移边界)。

- 打包、跑 UI 测试或整理磁盘前先读[构建复用与清理](docs/workflow.md#构建复用与清理)。用项目构建脚本的 prepare、debug、candidate 入口准备内核或打包。日常 UI 迭代优先复用固定内核和匹配的测试包，模拟器串行运行。调试日志、一次性脚本和截图按任务放入 `build/tmp/`，临时工程用完回收，验收按[验收记录与临时文件](docs/workflow.md#验收记录与临时文件)归档，避免逐轮复制工程与内核。清理先预览，只在明确授权范围内执行。
- 从状态页、任务与实际工作区恢复上下文，不依据聊天记忆猜测完成状态；不覆盖其他协作者的改动。开工、复核和交接时按[验收与收尾](docs/workflow.md#验收与收尾)判断验证范围并同步进度。
- 按[静态检查](docs/workflow.md#静态检查)选择 lint，合并前核对需单独运行的 DevEco 检查。
- 结果只用 `PASS`、`FAIL`、`NOT RUN`；跳过不计为通过，不把失败显示为成功，不静默吞掉不支持的配置。
- 每个事实只在一处维护，其它位置链接过去。
- 不提交订阅地址、节点凭据、签名私钥、证书密码、设备身份或未脱敏网络日志；示例只用占位值。
- Git 按[分支与提交](docs/workflow.md#分支与提交)执行：检出后先 `python3 scripts/git_guard.py install`；返修前核对主分支任务状态和验收记录；提交说明遵循该节软性约定；按[推送与交付复核](docs/workflow.md#推送与交付复核)执行推送前自审与交付前独立复核。不改写已推送提交，不用 `--no-verify`。
- 用户已明确的授权与产品约束持续有效；普通实现选择自主推进，阻塞时先做不依赖阻塞项的工作，并准确报告缺少的条件。

## 产品与模块要点

- 基线为 HarmonyOS 7.0 / API 26（[ADR 0006](docs/decisions/0006-baseline-and-m1-scope.md)），手机优先、面向公众。当前构建能力与双内核目标见[状态页](docs/status.md)和 [ADR 0015](docs/decisions/0015-dual-core-process-isolation.md)。
- 按应用选择内核，每个进程最多加载一种实现，换核需重启应用。UI 与领域只依赖统一接口，内核差异由适配层处理。修改接口须检查所有实现与消费者。
- 生命周期、取消、并发与资源清理的变更须明确 fd、回调、线程、VPN 会话和订阅的所有者，并验证失败路径与释放。外部配置、网络响应、持久化数据和跨语言调用在入口校验。
- 真机行为须有真机证据，不以 mock 或静态检查替代；`check.py` 与 `doctor.py` 通过不代表应用可构建或网络可用。
