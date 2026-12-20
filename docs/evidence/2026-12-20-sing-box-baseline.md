# M4-001 · sing-box 单核回归

[任务](../tasks/M4-001-dual-core-feasibility.md) · 基线 `0fe53cc`，应用、模块和原生代码与 main `e9b364e` 相同。仅新增主机测试和文档。复用[固定内核](../../config/cores.json) sing-box v1.14.7、pp-box-6。目标是记录解耦前可观察的行为，尤其是停止回复与进程退出的区别。

## 主机

- **PASS** Darwin arm64，Go 1.27.4，按[配置加固任务](../tasks/M3-010-singbox-profile-hardening.md)从固定提交构建独立 CLI，设置 PP_SING_BOX_CHECK 后运行 tests/session/run_tests.py。28 份派生配置通过 sing-box check，启动及切换模式后的回环路由通过。配置套件与[五项反例](../tasks/M4-001-dual-core-feasibility.md#2026-12-20--解耦前的单核回归补充)通过。
- **PASS** native/bridge/tests/run_session_tests.py 的 22 个主机场景，使用实际桥接与模拟内核，包含保护副本回收、停止等待、超时重试和回调结束。

## 平板真机

HarmonyOS 7.0.0.111(SP12C00E111R5P4)，API 26，arm64，Wi-Fi，无线调试。使用已有独立调试身份和设备内配置。只记录生命周期、计数和相对时序。下列 SHA-256 对应三份签名 HAP。

- 原调试包（main 安装记录与设备更新时间一致） `32a7ffa160e24a1d`（摘要前 16 位）。
- 插桩包 `2f18ede5a975a00d33ab2a02ca913b1580366af9c28f94b9db788264c34f131c`。
- 还原包 `b5bef20293d11a3c3a28450fcd54a63d2878f8869429be92a1b33d891bc67f73`。

### 复现与观察

1. 打开已有活动隧道的应用。在首页断开后尽快点击连接。第一轮等待 HDC 确认旧进程消失再点击，后两轮在 UI 记录 stopped 后发起点击并观察旧进程。通过设备时间、应用进程日志、扩展 PID 与接口 UP 交叉核对。每轮 UI 进程不变，扩展 PID 更新。
2. 插桩轮从同一提交导出临时工程。在桥接库注册构造函数入口记录时间，在 BridgeSession.sessionDrain 成功后记录 sessionSnapshot 的阶段、分发器及计数，排除错误文本。在 ExtensionHost.subscribe 和 finish 停止端点后分别记录订阅数及剩余连接、订阅、在途请求数。先退后台再回前台，随后同样快速停启。用相同设备时钟核对 HiLog 与进程日志。
3. 末次断开后覆盖还原同版非插桩包，核对原安装时间不变、更新时间变化、首页未连接、扩展进程和 vpn-tun 均不存在，PASS。

各列为相对 UI 发出 stop 的毫秒数。stopped 表示客户端取得结束结果，exit_requested 表示扩展请求自停。旧进程消失为 HDC 首次采样不到旧进程的时刻。桥接构造时间仅表示新扩展已执行到动态库构造函数，不能精确定位映射起点。

| 轮次 | TUN 销毁完成 | release_done | stopped | exit_requested | onDestroy | 旧进程消失 | UI 再请求 | 新扩展桥接构造 | 新服务创建记录 | 隧道 UP | UI 已连接 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 原包 1 | 264 | 266 | 273 | 276 | 306 | 362 | 751 | NOT RUN | 985 | 1664 | 1670 |
| 原包 2 | 248 | 249 | 254 | 254 | 277 | 348 | 631 | NOT RUN | 807 | 1505 | 1511 |
| 插桩 | 234 | 235 | 239 | 238 | 258 | 371 | 657 | 804 | 817 | 1518 | 1525 |

- **PASS** 三轮快速停启。原包首次回前台记录 lost 后 101 ms 出现 restored，同一 UI 与扩展随后可正常断开。插桩轮短暂退后台后仍为原扩展。未模拟 UI 进程死亡后重新接管。
- **PASS** 插桩首个会话开始时有 1 个订阅，停止后 22 ms 记录 released、dispatcher finalized。4 次保护均已投递且成功，pending、heldDuplicates、late 和 protectFailures 均为 0。第二个会话重新出现 1 个订阅，末次停止时保护请求为 0，分发器同样结束，无待处理请求和持有副本。两次端点关闭后连接、订阅、在途请求均为 0。

### 限制

平板拒绝直接读取扩展的进程映射和 fd 表。计数来自桥接所有者，不能推出系统所有 fd 都已释放。HDC 观察不是普通应用的退出判据。stopped 可能早于 onDestroy，不能单独据此自动换核。跨核重叠、真实缓存文件恢复与双核转发 NOT RUN。

## 平板模拟器

依据 [T5 步骤](../tasks/M3-011-ui-automation.md#t5-验证记录)构建工作区 latency 包对，执行 `tests/ui/run.py` 默认计划。API 26 平板模拟器，主包与测试包 SHA-256 前 12 位分别为 `d6ca788e124d`、`75f11f382adc`。

- **FAIL** 首批未能确认安装，未执行用例。单独覆盖同一对包收到两条成功回执，未确定首批原因。
- **PASS** 新批次从头执行 Home、N01、N02、P01、H01、H02、N03、Home。8 项结果、清理及进程释放均为 PASS，批次完成。仅覆盖合成场景。
