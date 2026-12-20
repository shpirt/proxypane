# M4-007 L1 · 单核延迟装载

2026-12-20，基线 `9b11b41` 加 L1 工作区改动。应用包含一个固定的 sing-box，版本 v1.14.7，ABI pp-box-6，固定库 SHA-256 为 `c40cb9d683a6829e7cd5d84830946d87c70966f03fde4bca317df73849e53331`。

## 主机与打包

- Node 24，运行 `python3 -B native/bridge/tests/run_tests.py` 和 `python3 -B native/bridge/tests/run_session_tests.py --node "$PP_NODE" --tsc "$PP_TSC"`，PASS。复核时将解析暂停至 12 个线程到达入口，确认装载中读不到部分函数表。12 个线程共享一次解析结果，递归请求被拒，失败不发布函数表。临时改成允许递归或将解析失败标为成功，分别触发递归和结果断言。独立进程分别使用缺失库、缺少末尾 Wake 符号的库及完整替身，检查查询、空停止、校验、DNS、启动失败清理与会话回归。
- `PP_CI_STRICT=1 python3 -B scripts/ci.py`（配置 PP_NODE、PP_TSC、PP_GO）。首次 FAIL，原生桥新增第四个测试，调度测试仍假设固定首项、最多三个任务且仅最后一项不参与屏障。改为从目标表取数量、首项和前两个屏障参与者，复测 PASS，11/11。
- `python3 -B apps/harmony/build.py debug --core sing-box` PASS。HAP 保留桥、内核和 C++ 运行库。桥依赖 libace_napi.z.so、libhilog_ndk.z.so、libc++_shared.so、libc.so。对照测试拒绝直接链接、通过 C++ 运行库链接及其他内核依赖。SPDX 76 项。
- `python3 -B tests/ui/build.py --fixture latency` 工作区包对 PASS。另用 `--ordinary --rev 2650df7` 构建旧的直接链接对照包 PASS。旧依赖规则仅用于匹配历史 CMake 声明的归档，当前工作区检查不允许提前链接。

## 平板观察

HarmonyOS 平板，独立调试包，保留原配置。普通签名包及映射探针基于暂存树 `d6e7d541`，校验探针基于 `e7cbe40f`。两者应用运行源码相同，差异为历史包检查及测试。隔离导出后替换测试包名、签名，核对签名前后 ABC 与动态库一致。以下探针只存在于临时导出。

1. 映射探针在 N-API 初始化、读取描述、解析前后与部分 ABI 调用前使用 dl_iterate_phdr 统计指定库。UI 初始化和查询均未看到内核。用首页按钮连接，扩展初始化及解析前未看到内核，解析完成后看到 sing-box，随后依次观察到 DNS、启动、停止。隧道曾为 UP。PASS。
2. 在上述探针基础上，从 UI 启动后调用 bridge.checkConfig，两次均使用合成 JSON、无持久化。首份仅有 direct 出站，第二份使用未知出站类型。UI 查询时未见内核，首次校验前解析一次，随后两次校验均见 sing-box。有效输入被接受，无效输入被拒。PASS。
3. 覆盖还原同版普通调试包，启动后点击连接，首页已连接、扩展存在、vpn-tun 为 UP。点击断开后首页未连接、网卡消失、未发现扩展进程。PASS。

| 产物 | SHA-256 |
| --- | --- |
| 工作区 Debug | `54f814b36017d177c03dc7737b451b7462952ae840b4df39545dee0ba2b71dd7` |
| 映射探针 | `217d0a0f336652bcab84b81e5a9ec1c8fb478a13eb5deeb3675e6d335261b512` |
| 校验探针 | `0a1190eac6b46a5e2696ad2b3d1ebc3265cbfa4597cff96a74fa2681820b49d8` |
| 普通签名调试包 | `c014e2c6b270e10f6592c846f2ea334cb87a30b8eaa862ad02a15891a6469df7` |

## 边界

映射是离散采样，未验证所有时序。测试直接调用原生校验，未走文件选择器。设备缺库故障注入、手机、模拟器 UI 执行、外部出口观察、进程交接和双核切换 NOT RUN。主机替身不能证明实际 Go 内核转发。
