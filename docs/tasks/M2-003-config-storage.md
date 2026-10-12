# M2-003：配置持久化与敏感数据边界

- 状态：in_progress（存储逻辑、HarmonyOS 适配、正式应用接入与锁屏已有主机与设备证据；独立复核待做）
- 负责人：配置存储负责人；可编辑 `modules/profile-store/`、`tests/profile/`、本任务与 [ADR 0009](../decisions/0009-profile-storage-and-secrets.md)
- 依赖：M1 沙箱证据（UI 与 Extension 共享 `filesDir`，见[控制 IPC 证据](../evidence/2026-09-30-control-ipc.md)）；M2-002 的会话入口 `SessionDriver.start(profileRef)`，配置引用格式由本任务定义，不改契约类型
- 关联：[章程](../project-charter.md) P01；[测试策略](../testing.md)“敏感数据持久化”；[路线图](../roadmap.md#首批任务)；[ADR 0009](../decisions/0009-profile-storage-and-secrets.md)

## 目标与范围

按 ADR 0009 建立配置仓库：秘密（配置正文修订、订阅 URL）以信封加密存于 EL2 沙箱，元数据单独存放。UI 进程写入，Extension 按 `<配置 ID>:r<修订>` 只读一个修订。更新失败保留上一有效修订。实现删除与孤儿清理，给出密钥不可用、篡改与崩溃路径的失败行为。内核工作目录归属于各配置。

非目标：订阅下载器与更新流程（M3-001）；配置导入界面与文件选择器（M3-001）；内核 `validate` 的实现（由 M2-002 与内核适配提供，本任务以校验回调接入）；正式签名下的密钥连续性（M5）。

## 验收

- [x] 平台无关存储逻辑与主机故障测试：往返、Extension 只读入口、静态数据中无凭据明文、入口校验（URL、名称、大小、引用、索引）、校验失败与校验器异常不改变当前修订、保留两个修订、崩溃于索引替换前保持旧状态、篡改与换位被拒绝、密钥缺失不回退明文且只对新数据生成新密钥、删除与孤儿清理、写入串行。
- [x] HarmonyOS 适配：HUKS 密钥加密密钥（CE、不可导出、不覆盖已有别名）、cryptoFramework AES-256-GCM、fileIo 原子写；在探针中以 API 26 编译。
- [x] 设备证据：UI 生成的密钥可在 Extension 进程使用；删除密钥与篡改密文时的失败；清除应用数据删除密文（密钥保留）、卸载删除两者；2 MiB 配置在 Extension 解封约 0.2 s（[证据](../evidence/2026-10-12-profile-store.md)）。
- [x] 锁屏时运行中会话不受影响：正式应用锁屏 140 秒，VPN 与进程保留、解锁后流量正常（[端到端证据](../evidence/2026-10-12-extension-e2e.md)，限 Wi-Fi）。
- [x] `allowToBackupRestore` 保持 false 并有包配置检查；内核工作目录按配置传入：删除模板备份 Extension 及其 `allowToBackupRestore: true` 配置，`apps/harmony/build.py` 拒绝含备份 Extension 的包（脚本测试与失败对照）；Extension 经 `coreWorkDirectory` 取得 `cores/sing-box/<配置 ID>/`。
- [ ] 独立复核（公共接口与敏感数据边界）。

## 证据

```sh
python3 tests/profile/run_tests.py --node <DevEco工具目录>/node/bin/node --tsc <DevEco工具目录>/hvigor/hvigor/node_modules/typescript/lib/tsc.js
```

| 验收项 | 结果 | 证据与边界 |
| --- | --- | --- |
| 存储逻辑主机测试 | `PASS` | [主机测试](../../tests/profile/store.test.cjs)，严格 TypeScript 类型检查后运行；Node crypto 代替 HUKS 与 cryptoFramework，不证明平台 API 行为。已接入 `scripts/ci.py`（`PP_NODE`、`PP_TSC`） |
| 失败对照 | `PASS` | 在临时副本中逐项突变，均使测试失败：同时信任文件头的槽位与 AAD、校验失败仍替换指针、保留被拒候选、不删除过旧修订、删除时遗留内核缓存、接受 http 订阅、跳过索引 ID 校验、跳过大小上限、配置引用不锚定开头、写入不串行、封装前不确保密钥。另有一项突变（只把 AAD 改为取自文件头）与原实现等价：文件头已先与调用方的槽位比对，因此不计入对照 |
| HarmonyOS 适配与设备 | `PASS` | [设备证据](../evidence/2026-10-12-profile-store.md)；锁屏 `NOT RUN` |
| 正式应用接入 | `PASS` | `modules/profile-store` 为本地 HAR；UI 经系统文件选择器导入并以内核派生校验（`checkProfile`），Extension 经 `openProfileReader` 读取被引用的修订；首次端到端运行两次导入与读取成功（[证据](../evidence/2026-10-12-extension-e2e.md)） |
| 独立复核（正式应用接入的敏感数据边界） | `PASS`（限范围） | 随 M2-002 组装切片复核，固定于 `426ac2d`：profile-store 本地 HAR 注册与 `coreWorkDirectory`、删除备份 Extension 及其配置、`build.py` 的 module.json 检查（脚本测试 `PASS`）、UI/Extension 日志与快照只含元数据与诊断码；无阻断项，非阻断 N2（诊断码含配置键名）见 [M2-002 复核发现](M2-002-session-coordinator.md#独立复核发现426ac2d)。存储逻辑与加密实现（`ProfileStore`、`SecretBox`、`HarmonyStore` 的 HUKS/GCM）不在本次范围，仍为 `NOT RUN` |

审查：公共接口与敏感数据边界须独立复核（[记录分级](../workflow.md#记录分级)）。

## 阻塞与下一步

- 阻塞：无。设备实验需要用户先停止其个人 VPN 应用。
- 下一步第一项动作：完成独立复核（公共接口与敏感数据边界）；导入时被拒绝配置的处理（移除不支持字段需用户确认）归 M3-001。
