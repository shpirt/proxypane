# M4-004 S4 · 会话切换与重附着

2026-12-20 11:19–11:26（UTC+8），会话维护者执行。[任务与主机复核](../tasks/M4-004-ui-session-decoupling.md#s4-复核)。验收时的工作区业务源码对应提交 `7ba0eb2`。UiNodesController.ts 的 SHA-256 为 `ec26a81ee6a72fe4704270af6db4105e1ac87ae152a6b7c52929cfce94d36a30`，UiSessionController.ts 为 `49a4ac5b663cfa19c7b29cabd8e0353bddc758b3aa437c80b739fe5f46ec1dde`。

## 平板模拟器

HarmonyOS 7.0 API 26，工作区 latency 样例，应用与测试包构建键 `5afcbbade482e7a5ca76b41c9253b71ca1398f4a2f1a21e1082cf27621d8b72e`。按 [UI 自动化步骤](../tasks/M3-011-ui-automation.md)串行一轮。首尾 Home、N01、N02、P01、H01、H02、N03 及清理 PASS。人工核对四张节点局部截图，Atlas → Beryl → Ember → Atlas 每步仅目标卡片有勾、淡底和描边。模拟器使用合成数据，真实 VPN NOT RUN。

## 平板真机

WEB-W00，商业 HarmonyOS 7.0.0.111(SP12C00E111R5P4)，API 26，arm64，Wi-Fi，亮屏前台。DevEco CLI 1.3.1，HDC 无线覆盖安装 0.1.5 独立调试包。隔离工程仅替换调试身份、签名和下述探针逻辑，复用固定 sing-box v1.14.7 / pp-box-6。对照签名前后 ABC 和动态库内容。沿用设备配置与规则模式，记同一可选组的原成员为 A，另一成员为 B。使用 UI 选中属性、脱敏控制事件、扩展进程和 vpn-tun 状态交叉核对。

临时探针 HAP SHA-256 为 `f926f3ee20f2724d1f5b67ed58e790ab943de4c3124e1b6cebcaf02bb3e293a2`。仅在 UI 客户端注入故障，扩展与内核仍处理真实控制请求。

| 场景 | 操作与观察 | 结果 |
| --- | --- | --- |
| 拒绝与恢复 | 首次点 B 时替换为不存在的成员，控制回复为拒绝，A 仍选中。再次点 B 得到成功回复，选中变为 B。扩展未更换，隧道 UP | PASS |
| 控制断线 | 第二次回复后调用客户端连接丢失处理，关闭原传输。11:24:39.211 进入 syncing，39.743 返回 connected。扩展进程未更换，隧道 UP，B 仍选中。再点 A 收到成功回复，A 恢复选中 | PASS |
| 停止竞争 | 第四次点 B，11:25:01.227 收到成功回复，延迟 7 秒向控制器返回。期间从首页停止，05.507 收到 service_ended，08.232 释放迟到结果。首页未连接，离线仍选中 A | PASS |

未插桩 HAP SHA-256 为 `5e27ddced2167583d8212b4dd114e36bb6d96ba83180a698ade49a6b8b8ede5e`。覆盖后确认字节码无探针标记。重新连接显示 A，点 B 再点 A，两次选中状态与操作一致，扩展进程保持不变，隧道 UP。回首页仍为规则模式，断开后显示未连接，扩展进程退出，vpn-tun 不存在，PASS。

## 验证边界

控制断线为主动注入，未模拟系统杀进程。未插桩包未直接采集 RPC 回复。公网出口对照 NOT RUN，不由界面选中或隧道 UP 推断实际出口。
