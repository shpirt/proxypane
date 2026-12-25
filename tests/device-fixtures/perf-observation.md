# 候选包性能观察：只读进程采样

[入口](perf_capture.py)通过显式指定的 hdc 目标运行[只读 shell](perf_sample.sh)，不装包、不复制脚本、不发网络探针、不改权限、不启停应用或 VPN。没有设备、进程或阶段默认值。只在已获授权的独占候选测试窗口使用；不要采集当前用户的日常 VPN。以下命令从仓库根目录执行：

```sh
python3 tests/device-fixtures/perf_capture.py --device "${AUTHORIZED_TARGET:?}" \
  --process "${EXACT_CANDIDATE_PROCESS:?}" --window idle --samples 10 --interval 2
```

`--process` 填被测包的**完整进程名**（如合成示例 `com.example.fixture:vpn`）；阶段可选 `idle`、`traffic`、`unsubscribed`、`load`、`cleanup`。阶段名只是操作者声明，不会自动施加负载或变更 UI。每次采样一次 `hdc shell` 往返，默认 10 次、至少间隔 2 秒；低频采样以降低观察开销。请在相同设备/构建/网络/测试输入下比较，记录候选及内核摘要、设备/系统版本、各阶段操作边界与对照窗口；不要提交连接标识或原始调试日志。

- **字段范围**：默认 `--metrics full` 必须取得 RSS、线程数、CPU tick 和 fd 数；缺任一项时记 `NOT RUN`，不会回退或把 fd 填为零。若只要前三项，显式传 `--metrics basic`，设备完全不探查 fd 目录，也不要求 `ls`。每行标记 `metrics`，汇总列出请求的 `metric_fields`；两种模式的样本不混用。basic 的 `PASS` 只针对请求的基础字段及该窗口连续性，不能作为 fd 未泄漏的证据。
- 设备需有 POSIX `sh`、`pidof`（full 另需 `ls`） 并允许读取目标 `/proc`。字段由 shell 内建命令解析，不依赖 `awk`；fd 目录保留 `ls` 的独立退出状态，以免把目录不可读误报为零。只返回设备 uptime、目标 PID 和进程启动 tick、RSS（KiB）、fd 数、线程数及累计用户态+内核态 CPU tick。脚本不读取目标环境、命令行或私有数据，不解引用 fd，不记录网络/API 数据；原始设备输出和 hdc 错误不会转发。设备侧两次核对 PID 与启动 tick 防止读跨代数据；它不是原子快照。
- 同代相邻样本输出 `cpu_delta_ticks` 与实际 `elapsed_s`，不假设每台设备的时钟频率，也不报告 CPU 百分比。同窗口不重启操作系统，不跨设备/重启拼接样本。CPU tick 是目标进程消耗，不是整机功耗或应用能耗。
- 进程未运行、不唯一、权限不够、fd/RSS 不可读、传输失败都记 `NOT RUN`，不提权，不采 shell 自身来补，不将缺失量写成零。代际切换、时钟或 CPU 倒退均不计算跨段差值；任一缺样或不连续，整窗退出 2。即使每样完整，`PASS` / 退出 0 **只表示取样完整**，不表示预算、泄漏、流量或退订行为通过。正常清理后目标消失也不能单独证明 VPN 和路由已回收。
- 采样失败原因只描述此次可观察事实：`pidof_missing` / `ls_missing` 为该工具在设备 shell 路径中不可用；`target_unavailable` 是首次未定位到进程，`target_lost` 是已定位后再次查找不再可见，`target_exited` 是 stat 已显示僵尸/终止态。`stat_read_failed` 指读取或处理 stat 的命令失败但复查仍见同 PID，不判定为权限拒绝；`stat_invalid_format` 指读取命令成功但未解析出本次所需字段。旧版报告的 `stat_unavailable` 无法事后确定属于哪一类，不可重新解释为已知根因。
- 首先用两次低频样本核对被授权候选进程是否可读；若商业系统限制 `/proc`，保留 `NOT RUN`，再评审隔离测试包内仅采自身聚合指标的方案。不要因缺指标而放宽平台安全策略。日常版本不设绝对耗电量预算；若采样或用户反馈发现持续 CPU 空转、异常唤醒或发热，再可选使用 DevEco Profiler Energy 等工具定位，不作硬件级低功耗或续航宣称。

**离线回归**：`python3 -B tests/device-fixtures/perf_test.py -v`。模拟 hdc 后执行真实 `/bin/sh` 采样逻辑，以合成 proc 验证字段位置、fd/status 不可读、PID 多义与代际变化；Linux 还可只读采集当前 Python 测试进程自身，macOS 无 proc 时该用例 `NOT RUN`。不依赖任何连接设备。
