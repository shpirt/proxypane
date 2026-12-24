# M3-008 运行日志优化

- 状态：done
- 负责人：应用与桥接维护者
- 依赖：[M3-005](M3-005-adaptive-ui.md) 已交付的日志页
- 关联：[ADR 0012](../decisions/0012-kernel-logs.md)

## 目标与范围

统一[运行日志与诊断包](../architecture.md#诊断包)的隐私提示与导出入口。按[进程日志规则](../architecture.md#进程日志)分配历史额度，会话失败只传固定错误码，保留结构化进程记录，不改变内核版本、日志拉取或 VPN 生命周期。

## 验收

- [x] 验证占位 URL 和字段原文、控制字符处理、UTF-8 上限、摘要与进程记录隔离以及会话错误码边界。
- [x] 主机验证连接组和应用事件独立限量、旧组整体取舍、迟到事件、超长连接和导出缺失提示。
- [x] 真机核对手机与平板布局仅有运行日志菜单可导出。
- [x] 复制取筛选结果，ZIP 含摘要、全部缓存内核日志和进程记录。复核确认前取消不调用剪贴板或文件写入，选择器取消路径由主机测试覆盖。
- [x] 独立复核公共接口变更及验证范围。

## 证据

下表记录当时基线。界面、设备与独立复核的后续结果见[补验范围](#验证边界与下一步)，原表保留当时的 NOT RUN。

2026-12-15，前两项改动为 `84b7851..50553f6`。历史分组验证基于 `50553f6` 加本次分组改动。使用 DevEco 配套 Node、TypeScript 与主机 Go。构建使用隔离源码副本和仓库未签名配置，未重编内核。

| 验收项 | 命令或操作 | 结果 | 证据 |
| --- | --- | --- | --- |
| 主机回归 | `PP_CI_STRICT=1 python3 scripts/ci.py` | PASS | 10/10，覆盖日志环、会话错误、摘要与进程记录隔离、ZIP 写入及取消清理 |
| 初次构建 | 下列命令使用默认 Go 缓存 | FAIL | SBOM 缺少 tfo-go/v2 v2.4.2 |
| 未签名构建 | `python3 apps/harmony/build.py --core sing-box --core-artifacts "$ART" --module-cache "$GOMODCACHE"` | PASS | 按固定内核依赖补齐隔离缓存，包内内核匹配，SPDX 共 76 包 |
| 短文案与手机安装 | 隔离副本使用本地调试包名与签名，以上构建命令追加 `--dev-incremental`，执行 `devecocli run --device <PHONE> --skip-build --module entry` | PASS | 核对签名包字节码含两个新标题及共用提示，覆盖安装并启动 0.1.4 调试版，确认进程运行 |
| 进程日志导航 | 同上构建，手机和平板使用 `hdc -t <DEVICE> install -r <HAP>` 和 `aa start` | PASS | 历史时钟图标、手机单标题与导航栏操作，调试版覆盖安装后确认进程运行。HAP SHA-256 为 `f76c2984752bd28dcc2fcd71765352277d583cc75e0545ba9d58d038045f8afb` |
| 分组失败对照 | 在 `50553f6` 上运行新增用例 | FAIL | 300 条后台事件挤掉了全部连接 |
| 进程历史与导出 | `python3 tests/session/run_tests.py --node "$PP_NODE" --tsc "$PP_TSC"` | PASS | 包含 650 次模拟写入轮转、同毫秒序号排序、组边界及超长连接 |
| 分组版构建 | 在隔离副本重复上述未签名构建 | PASS | 包内内核匹配，SPDX 共 76 包。HAP SHA-256 为 `1e75ab9ed2b31060f728d6e86a5d479c15823204b9d8213a59670b62c9d20dab`，SPDX SHA-256 为 `5027fefb6df33d9fd5a0e91c4a1384067b33552be30a060ce17d62ec75c86e15` |
| 界面与设备 | 按验收项检查短文案、复制和导出 | NOT RUN | 尚未实测新版导航与弹窗 |
| 独立复核 | 固定变更后复核公共接口 | NOT RUN | 仅完成实现自查 |

短文案版手机调试 HAP 的 SHA-256 为 `4577bfad3c95b77f6b3fd3feb6a9971a3c115fd6a2e276435a845e901c191def`。此前未签名构建的 SHA-256 为 HAP `f02b5c94226005f1b45a5b766034a6c7dd45fc6089f24e78f9c8b60290bb1a09`，SPDX `1b1dcad01447d5a9fa87c364427b0c208106e2da7b7a160b2b12a546b0607f6c`。

## 复核跟进

- 基于 `0cb624e` 的布局修订为独立进程页补齐宽屏卡片间距，分栏与独立页共用操作区。沿用上面的未签名构建命令，HAP 和 SBOM 为 `PASS`，两个操作 ID 的重复告警从 2 条降到 0 条。HAP SHA-256 为 `71438b8d2bb197180992fafe828ec258cdef5dafd078b867097d815ac9d0e592`。折叠态进入后展开的真机检查为 `NOT RUN`。
- 发布前按[发布门禁](../testing.md#公开发布前门禁)核对线上隐私政策。

## 会话错误码修订

基于 `94ac7eb` 加本次会话与配置校验改动。旧版使用占位 IPv6 路径和驼峰凭据字段做隐藏断言为 `FAIL`。修订后按 [ADR 0012](../decisions/0012-kernel-logs.md) 验证固定错误码。

- `PP_CI_STRICT=1 python3 scripts/ci.py` 为 `PASS`（10/10）。模拟内核覆盖校验、DNS、启动、重载和关闭失败，检查异常码、消息以及会话快照；日志环仍保留原文并限制长度。
- 补充 ArkTS 适配器用例后，`python3 tests/session/run_tests.py --node "$PP_NODE" --tsc "$PP_TSC"` 为 `PASS`，覆盖配置错误与桥接故障的区分。
- 沿用上述未签名构建命令，HAP 与 SBOM 为 `PASS`。SHA-256 分别为 `b6bd158bedc295ad8a40f9dc05a5852bdea480fa65ca83c81bf9e4a470cf688c` 和 `177ce5a947a338b362e1ef6e21542a72dd3ad99601374de4ca3621d66d5b5bf9`。真机错误注入为 `NOT RUN`。

## 验证边界与下一步

[普通包双端](../evidence/2026-12-20-q1-device.md#日志交互)核对入口与确认框取消。[平板隔离包](../evidence/2026-12-20-q1-close.md#隔离真机)核对合成日志复制成功提示、选择器退出和实际 ZIP。[接口复核与主机测试](../evidence/2026-12-20-q1-close.md#独立复核)核对筛选文本与取消时没有写入调用。系统剪贴板内容未回读。
