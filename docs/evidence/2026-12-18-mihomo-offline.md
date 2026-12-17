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

设备错误由错误文本分类，未据此推断请求已出设备。损坏文件用例继承前一例的状态，未定位平台差异原因。瞬时监听、完整系统调用追踪、超时取消、在线会话干扰、真实 provider 初始化、转发均为 NOT RUN。下一轮先验证能否在外部依赖缺失时阻止下载，并验证具备本地资源时的正例与重复解析。
