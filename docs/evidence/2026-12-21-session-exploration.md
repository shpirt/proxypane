# M4-010 · 两轮连接与取消的主机验证

| 字段 | 内容 |
| --- | --- |
| 任务 | [M4-010](../tasks/M4-010-session-exploration.md) |
| 问题 | 旧启动迟到后，重试能否等到补清理结束，等待中再次取消能否阻止后续请求？ |
| 对象 | `1ad5f28`，相对 `a816435` 仅改文档及主机测试 |
| 环境 | macOS，Node 24.19.0、TypeScript 4.9.5、Python 3.15.2。合成配置，无设备或真实网络 |
| 方法 | [独立模型](../../tests/session/exploration_model.cjs)生成事件顺序，[逐步回放](../../tests/session/session_exploration.test.cjs)驱动真实 UI 协调器和电源动作判断，扩展启动与客户端停止使用可控 Promise |

## 复现

在仓库根目录运行。PP_NODE 指向 Node 可执行文件，PP_TSC 指向 TypeScript 的 tsc.js。第一条仅核对模型，第二条复现等待时再次取消，第三条运行完整主机会话套件。

```sh
"$PP_NODE" tests/session/exploration_model.cjs
python3 -B tests/session/run_tests.py --node "$PP_NODE" --tsc "$PP_TSC" \
  --only session_exploration.test.cjs --trace connect1,stop1,launched1,stopped1,connect2,stop2,cleaned1
python3 -B tests/session/run_tests.py --node "$PP_NODE" --tsc "$PP_TSC"
```

## 补清理窗口

初版回放按即时快照重建页面，且在停止调用进入客户端前暂停。这会漏检页面未收到忙碌状态解除的情况，也无法区分补清理的两个阶段。修正后每条轨迹保留一个 `SessionPresentation`，按照 [Index.syncSessionState](../../apps/harmony/entry/src/main/ets/pages/Index.ets) 仅在状态发布时更新电源判断。每步分别检查已发布页面与协调器快照。

启动中取消时使用真实 [ControlSessionClient.stop](../../modules/contract/ControlSessionClient.ts) 与模拟传输。首次停止探测时端点尚不存在，迟到启动后补清理连上等待中的扩展。启动成功与首次停止两种返回顺序均覆盖以下过程。

1. 重连发布 `syncing`，电源动作为停止。同轮再次停止不在模型内。
2. 握手返回 `waiting/Idle`，控制通道已连接，VPN 尚未上线。暂停停止应答，此时电源动作为连接。16 条提前重试路径均在此窗口操作，等待结束前不允许启动新会话。
3. 收到 `ending/Idle` 后，已取消的重试不再继续。未取消的重试可继续。

握手作为固定顺序在一步内完成，未枚举其内部时序。常规连接和已上线后的断开沿用主机替身。此处仅证明指定协议输入下的页面动作，不推断窗口在设备上持续多久。

## 观察

| 检查 | 实际观察 | 结果 |
| --- | --- | --- |
| 模型与回放 | [单轮与两轮核对](../tasks/M4-010-session-exploration.md#e0-记录)一致。两轮上限覆盖 65 条完整路径、141 个不同非空前缀，累计 486 步。复用编译输出单跑约 0.12 秒，脚本上限 15 秒 | PASS |
| 无效输入 | 未知、错误归属与未完成轨迹均退出非零。单独向驱动注入无请求的返回与悬空等待，分别触发缺失请求与未结算断言 | PASS |
| 等待保护负向对照 | 去掉等待，回放在第 5 步 `connect2` 检出多余的 `subscribe` 和 `start` | PASS |
| 取消保护负向对照 | 保留等待，去掉紧随其后的取消复核。第 7 步 `cleaned1` 检出多余的 `attach`，后续复核仍阻止扩展启动 | PASS |
| 页面发布负向对照 | 停止结束时不发布忙碌状态，第 7 步检出页面仍忙而快照已解除。全量入口更早在普通断开时检出 | PASS |
| 重连状态负向对照 | 移除停止重连的 `syncing` 发布，第 4 步 `stopped1` 检出缺少停止动作 | PASS |
| 原实现回归 | 同一条轨迹正常通过，完整主机会话套件退出 0，包含原并发 102 条与选择模型 29 条 | PASS |
| 可选 sing-box CLI、完整变异集、HAP、模拟器、真机 | 本轮仅验证主机 UI 协调逻辑 | NOT RUN |

四项负向对照分别用独立 Node 进程，仅在加载临时编译输出时替换代码。前两项在 [SessionLifecycle.openChannel](../../modules/contract/SessionLifecycle.ts) 分别删除 `await this.cleanup`、将等待后的条件改为 `this.disposed()`。第三项在 [UiSessionController](../../modules/contract/UiSessionController.ts) 的停止忙碌回调中仅在 `busy` 为真时调用 `emit()`。第四项在控制客户端删除 `setStatus('syncing', 'reconnecting for stop')`。各自从全量入口和上面的单条回放运行，均因预期断言退出 1。表中 PASS 指检出了预期错误。没有改写生产源码或复用的编译文件。

## 针对性独立复审

未参与实现的审查者复核了页面发布与补清理窗口两项修正。对照页面入口、控制客户端及扩展应答，确认 16 条提前重试均在握手完成、停止应答未返回且页面允许连接时发起。删除停止结束发布或重连状态发布的对照均被检出。复用编译输出运行完整主机会话套件，结果 PASS，无阻断项。整理本地提交顺序后，测试文件与复审版本逐字节一致。

## 结论与限制

执行者自审了生成边界、请求归属、清理串行性、页面可达性及负向对照。模型内未发现违反约定的路径。第二项对照说明只核对最终连接状态会漏掉取消后发出的附着请求。探索边界见[任务](../tasks/M4-010-session-exploration.md)。主机结果不能推断系统授权、真实扩展退出、资源释放或任意异步时序。未新增发布门禁。
