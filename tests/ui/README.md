# UI 测试运行手册

从仓库根目录执行。这里说明当前工具用法，[M3-011](../../docs/tasks/M3-011-ui-automation.md) 保留历史对照、用例设计和验收记录。

## 准备与隔离

按[构建复用与清理](../../docs/workflow.md#构建复用与清理)准备固定内核、工程依赖和 API 26 SDK。仅使用解锁、无 VPN 的专用本地模拟器。手机和平板串行运行，切换前关闭上一台并重新核对目标。首次输入法授权由机主处理。C01 与 V01 需要 ImageMagick 的 `magick` 命令，默认 pages 和 medium 组均包含 C01。

```sh
python3 -B -m unittest discover -s tests/ui
devecocli device list
python3 tests/ui/build.py --fixture pages
```

主机自测只验证执行器。[`build.py`](build.py) 默认取已保存的工作区源码，在临时副本中构建独立包名的未签名应用和测试 HAP。使用输出目录整对安装，禁止混用两次构建的文件。输入匹配时跨设备复用（需强制重打包时追加 `--rebuild`）。需要历史业务源码时用 `--rev`，测试套件仍来自工作区。核对清单中的套件与内核摘要。普通包检查用 `--ordinary`，不交给执行器。

## 选择用例

将 `PAIR` 设为对应构建输出目录，`TARGET` 设为本地模拟器地址（`127.0.0.1:端口`）。例如在手机窄窗复验首页和设置弹窗：

```sh
python3 tests/ui/run.py "$PAIR" --target "$TARGET" --width sm --case H03 --case S01
```

| 构建参数 | 运行范围 |
| --- | --- |
| 省略 `--fixture` | 首页与 N01。加 `--controls` 核验缺控件、零发现、断言失败三个反例 |
| `--fixture pages` | 页面交互。必须指定实际窗口的 `--width sm`、`md` 或 `lg` |
| `--fixture latency` | 离线节点、配置与等待场景。省略宽度时不验证断点 |
| `--fixture medium` | 中宽布局，必须指定 `--width md` |

完整分组见 [`cases_for()`](run.py)。省略 `--case` 执行该组常规用例。单项仍保留首页检查。重复运行用 `--rounds`（1 至 5）。故障对照按 [T2](../../docs/tasks/M3-011-ui-automation.md#t2-复现与边界) 和 [T3](../../docs/tasks/M3-011-ui-automation.md#t3-页面回归) 核对具体失败原因。

pages 的 S01 和 A01 在隔离包内注入单次策略校验拒绝，核对模式、DNS 和应用分流保留已确认值、仅调用一次对应 Toast、首页无常驻错误。此对照验证应用发出的提示，系统浮层的实际显示仍需人工观察。

N04 用离线节点模拟刷新失败时保留的列表，核对列表位置、失败提示和重试入口。重试后的实际成员选择更新由主机会话测试验证。

N05 给全局出口追加 24 个独立候选，在原有焦点检查后滑到末项并选中，核对首页回显。C02 在连接从活跃变为已关闭时，同时核对活跃数已更新、该分段按钮的 ArkUI 节点唯一 ID 未变。

## 结果与视觉复核

报告与截图保存在 `build/ui/runs/`，不得混入 `build/ui/packages/` 或 `build/ui/controls/` 下的测试包目录。每次运行检查 `summary.json` 的计划、结束标志、结论和 `results.json` 明细及清理状态；中断、跳过或仅部分结果不能算通过。空库检查失败时先查明专用包残留，不能直接清除日常应用数据。未执行记 NOT RUN。模拟器结果不证明真机 VPN 行为。

视觉用例需显式选择。V02 窄屏换行场景使用约 365 vp 的窗口。latency 使用 `--case V01`，pages 使用 `--case V01Logs --case V02` 并指定宽度。后两项要人工复核日志键盘和分栏变化、主题、语言、大字号与旋转后的布局。需要人工视觉复核的采集任务（如 `V01Logs`、`V02`）即使自动化通过，整体结果仍为 `NOT RUN`（退出码 `2`），交互与采集成功不能替代视觉结论，判定依据见 [T4](../../docs/tasks/M3-011-ui-automation.md#t4-模拟器视觉验证)。
