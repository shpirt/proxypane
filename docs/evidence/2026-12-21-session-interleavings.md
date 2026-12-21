# M4-009 · 主机会话并发验证

[任务与逐阶段复核](../tasks/M4-009-session-interleavings.md)从 `a84f98d` 开始，测试代码截至 `295347f`。环境为 macOS、Node 24.19.0、TypeScript 4.9.5、Python 3.15.2。使用合成配置和现有 TypeScript 主机装配。未修改生产代码。

## 复现

从仓库根目录执行。PP_NODE 指向 Node 可执行文件，PP_TSC 指向 TypeScript 的 tsc.js。

```sh
python3 -B tests/session/run_tests.py --node "$PP_NODE" --tsc "$PP_TSC"
python3 -B tests/session/run_tests.py --node "$PP_NODE" --tsc "$PP_TSC" \
  --only session_interleavings.test.cjs --trace reconnect,stopAck,stopAgain,secondAck,settle
python3 -B tests/session/run_mutations.py --node "$PP_NODE" --tsc "$PP_TSC" --jobs 2
```

省略第二条的 --trace 及参数可执行全部新轨迹。失败时用输出中的完整事件列表回放，末尾的 at 指出首次偏离的动作。单条轨迹只在对应脚本内选择。未知轨迹及不支持回放的测试脚本均返回非零。

## 覆盖与结果

| 观察 | 结果 | 范围 |
| --- | --- | --- |
| 主机会话套件 | PASS | 含编译约 10.36 秒。既有选择模型 29 条、102 步，新会话轨迹 102 条、346 步 |
| 单条隔离回放 | PASS | 逐条经 --trace 启动独立进程，102 条各执行一次，共约 12.06 秒。沿用本轮编译输出，整组再执行三次分别为 142、142、146 毫秒 |
| 定向负向对照 | PASS | 分别在加载临时编译输出时注入下表 10 项错误。每项核对失败轨迹、步骤及具体断言，未将启动错误或超时计作检出 |
| 既有会话变异集 | PASS | 57/57 检出，含基线约 74.18 秒。部分保护与定向对照重叠，不合并计数 |

### 定向负向对照

| 临时移除的保护 | 回放轨迹 | 检出点 |
| --- | --- | --- |
| 重启前代次核对 | `reconnect,stopAgain,stopAck` | stopAck 后多发启动 |
| 补清理等待当前停止 | `reconnect,stopAck,settle,stopAgain,launched,secondAck` | launched 时第三次停止提前发出 |
| 启动返回后取消核对 | `admission,stop,success` | success 发布旧运行配置 |
| 并发停止复用 | `disconnect,join,ended,terminalAck` | join 多发停止 |
| 附着成功后代次核对 | `foreground,stop,success` | success 恢复失效订阅 |
| 重载原会话核对 | `reload,event,replacement,ack` | ack 错误确认 |
| 成员写入后归属核对 | `hot,validated,stop,member` | member 后仍发模式写入 |
| 扩展代次核对 | `hot,validated,member,epoch,mode` | mode 后落盘旧策略 |
| 启动需要 Connected | `switch,starting,timeout` | starting 即保存 |
| 启动需要有效应答 | `switch,online,starting` | online 即保存 |

## 自审与限制

执行者复核了动作顺序、测试替身和生产调用链。区分已发请求与新请求、命令准入与页面可点击性、外部状态推送与应答的接收顺序。轨迹从独立实例开始，按输入判断预期，核对未释放的等待点和忙碌状态。销毁后仍允许必要清理。客户端对旧代次和乱序事件的过滤另由原客户端套件覆盖。

本轮未检出当前实现在这些顺序下违反约定。事件由端口或模拟时钟控制，未枚举任意微任务交织、多轮竞争及全部传输故障。部分轨迹只验证内部入口或迟到续体的防御，不能据此证明页面或扩展一定产生这种顺序。可选 sing-box CLI、HAP 构建、模拟器、真机与长期稳定性 NOT RUN。没有新增发布门禁。
