# M4-001 E · mihomo 能否直接用于离线配置校验

基线 `d50964b` 加[独立探针](../../spikes/dual-core/README.md#e--mihomo-离线解析)。Darwin arm64 主机、[实验 A](2026-12-17-dual-core-load.md) 同两台 API 26 真机（手机 7.0.0.130、平板 7.0.0.111）。mihomo v1.19.35（`af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0`），OHOS Go 1.26.7（`d7907da022af654c5ddc24b49ecf639ed79b44a1`）。

- validation 目录执行 `shasum -a 256 *.fixture *.ets *.cpp build.sh package.py | shasum -a 256` 得到 `b6b3f3b67a26bd559984d6fe682cfe323ebe6627ccc50919a05b938718af4939`。
- libppvalidate.so SHA-256 为 `b42b5e51e42ba58baa5a40d8be7ba406e923fd0d4b632715ed002c7a660842b5`。两端调试 HAP SHA-256 为 `511754a8300cfda0946ceaeac895f6f105675415588c9050b6d8578adf0e391f`。构建与包检查 PASS，模板 EntryAbility 的 loadContent 有一条可能抛异常的告警。
- 每进程新建私有临时目录。先全部执行 config.UnmarshalRawConfig，再按下表顺序调用 executor.ParseWithBytes。只在主机用回环 HTTP 服务计数，设备无申请权限，在 UI 进程的 taskpool 执行。不应用配置，不启动转发。

## 观察

| 检验目标 | 主机及两台真机的观察 | 结果 |
| --- | --- | --- |
| 原始解码能识别语法错误 | 拒绝未闭合的 YAML 列表，其他四例均接受，目录为空且 GeoSite 标志为假 | PASS |
| 原始解码能识别错误引用 | 接受 MATCH 指向不存在的 MissingGroup | FAIL |
| 完整解析能区分基础正反例 | 返回配置含 global 和端口 4321，拒绝语法错误与错误引用 | PASS |
| 解析成功能证明远程 provider 可用 | 引用 HTTP provider 的组通过。主机服务未收到 /list 请求 | FAIL |
| 缺失地理库时保持离线且不改文件 | GEOSITE 规则解析失败。主机首次解析后留下零字节文件，整轮收到两次 /site 请求。两台设备均返回含 download 的错误，目录为空 | FAIL |
| 损坏文件保持原样 | 写入 invalid 后重复解析，主机保留该文件，手机和平板均返回下载错误并删除该文件 | FAIL |
| 失败后再次解析基础有效配置 | 三端成功。各步采样的运行模式不变，运行时 mixed-port 均为 0 | PASS |
| 进程状态恢复初值 | 首次解析地理规则后 GeoSite 标志变为真，重试有效配置后仍为真 | FAIL |

## 结论与限制

当前版本的完整解析入口不能直接作为无副作用的通用离线校验器。[上游地理库初始化](https://github.com/MetaCubeX/mihomo/blob/af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0/component/geodata/init.go)包含下载和删除路径。独立工作目录能限制样例文件影响范围，无法阻止请求或复原进程状态。原始解码也不足以决定能否替换有效配置。

设备错误由错误文本分类，未据此推断请求已出设备。损坏文件用例继承前一例的状态，未定位平台差异原因。瞬时监听、完整系统调用追踪、超时取消、在线会话干扰、真实 provider 初始化、转发均为 NOT RUN。资源齐备时的正例与重复解析见下方补测。

## 补测固定地理数据库

基线 `51f8531` 加[补测探针](../../spikes/dual-core/validation/geo.go.fixture)，沿用上面的工具链与设备。原始无资源实验的摘要对应 `51f8531`。本轮从 MetaCubeX/meta-rules-dat 取得 2026-12-17 UTC 的发布资产 geoip.dat、geoip.metadb、geosite.dat（资产 ID 依次为 893623835、893623879、893623988），共 29,609,048 字节。逐项核对 GitHub 发布摘要，并在构建前复核[固定摘要](../../spikes/dual-core/validation/geo.sha256)。数据库仅用于实验。

- validation 目录执行 `shasum -a 256 *.fixture *.ets *.cpp build.sh package.py geo.sha256 | shasum -a 256` 得到 `bb87ca2eb5770a1655a61874f4155814ee1352b137f2db4de42e2636bfdc3521`。
- libppvalidate.so SHA-256 为 `d33ea04366cadacd6faa9b8da4bd814918abcd468cc0854bc68ca96569e8ed64`，签名 HAP SHA-256 为 `2d46805e5903be289bd93cdc3bc31d113a7e6ac32a1f8e983abe0c56b56d973c`。构建及包检查 PASS，模板告警同上。两台设备各启动一次，核对本次 PID。主机独立运行两次，按用例记录回环请求。

| 检验目标 | 观察 | 结果 |
| --- | --- | --- |
| 本地解析和重复校验 | 基础配置后依次解析 GEOSITE cn 加 GEOIP CN 的 MMDB 和 DAT 模式。不存在的域名组被拒绝，随后两种模式重试成功。三端各次检查文件内容一致，主机未收到这些用例的请求 | PASS |
| 热进程识别损坏的 DAT | 依次用 invalid 替换 GeoSite.dat 和 GeoIP.dat，每例后还原。独立字节比较均发现变化，三端原版解析仍成功，损坏内容仍在 | FAIL |
| 遇到损坏的 MMDB 或缺失的 GeoSite 仍保持离线 | 替换 geoip.metadb 后再还原，随后移走 GeoSite.dat。主机收到 /geoip.metadb/db 和 /missing/site，空 404 后两次解析均返回成功。两台设备两例均报下载错误，损坏的 MMDB 未保持原样 | FAIL |
| 恢复文件后继续解析 | 三端均可解析 MMDB 组合和基础配置，文件内容一致，GeoSite、GeoIP 标志仍开启，geodata-mode 为假 | PASS |

| 单次采样 | 手机 | 平板 |
| --- | ---: | ---: |
| 首次 MMDB 组合（含首次 GeoSite） | 212 ms | 238 ms |
| 随后的 DAT 组合 | 11 ms | 9 ms |
| 重复 MMDB / DAT | 1 / <1 ms | 1 / <1 ms |
| 首次 MMDB 组合 Go 累计分配增量 / 返回时堆占用 | 60 / 44 MiB | 60 / 44 MiB |
| 全部用例结束后 hidumper 进程 PSS | 91,914 KiB | 96,688 KiB |

耗时仅含 ParseWithBytes，排除库装载、文件复制和字节检查。顺序固定，共享前序状态，不能据此比较两种格式的冷启动性能。PSS 包含整个探针及嵌入资源，不能视为内核净增量。进程峰值、设备抓包、实际规则命中和 VPN 转发均为 NOT RUN。

资源齐备支持本轮固定规则离线解析。已初始化的进程可能接受损坏资源，不能以解析成功替代独立资源检查。

## 阶段结论

E 到此收尾。两项 FAIL 对应不同条件：已初始化的进程未识别替换后的 DAT，缺失或异常资源则可能进入自动下载路径。两种行为都与上游初始化逻辑相符，保留原判定，不阻塞独立控制实验。

正式接入前仍须验证异常资源不会破坏有效副本，明确校验期间允许的网络和文件操作，并补测在线会话不受干扰。资源分发、更新与校验方式未定。
