# Native 会话故障夹具

## TUN 本地回送

从仓库根执行：

```sh
python3 spikes/harmony-vpn/tests/run_tun_echo_engine_tests.py
python3 spikes/harmony-vpn/tests/run_tun_echo_napi_faults.py \
  --sdk-include "<NATIVE_SDK>/sysroot/usr/include" --check-negative-controls
```

第一项使用真实宿主 datagram socket 传递 IPv4 夹具，独立检查返回报文和
校验和；18种无效报文须被拒且无回包。它还检查取消、并发/重复停止、实际
描述符回收、原 fd 公开标志不变、重启和真实15秒截止。macOS 以明确的测试
专用 pipe 替代 eventfd；不能把宿主载体当作目标 TUN。

第二项编译真实 `tun_echo.cpp` 和选定 SDK 的 Node-API 声明，stub 提供
可控的 API 失败和 engine 资源状态。10类场景覆盖结果分配失败的单次拒绝、
结算消费后失败、同步续体重入、释放不确定、工作/Promise/排队失败的清理重试、
重复停止、无效会话及发送器重试。3个负对照分别移除拒绝回退、资源确认和
结算期间的启动门禁，必须在指定断言失败；无效变体不能意外通过。

上述测试不执行 ArkTS 调度或真实平台生命周期。目标读写、生产 eventfd、
发送端实际回包、平台 destroy 及外部接口消失仍须由固定安装产物验证。

## TCP 保护探针

从仓库根执行：

```sh
python3 spikes/harmony-vpn/tests/run_tcp_probe_engine_tests.py
```

以宿主 loopback 监听验证：无效地址/端口/标识拒绝且不分配描述符；结算恰一次；
`protected`/`unprotected` 连接并精确回显后关闭；`rejected` 与未结算不调用
connect 且关闭；析构关闭未运行 socket；拒绝连接和错误回显记为失败。把门禁
改为允许 `rejected` 连接的变体须在对应断言失败。同一 runner 还以假 trace
服务验证 `HttpGet` 只提取状态行与字面量 `ip=` 值、丢弃非地址值，并拒绝非法
地址、Host 与含 CRLF 的路径。它不执行平台 `protect`、VPN
路由或目标网络。

设备实验的端点为 `tests/tcp_echo_endpoint.py --bind <服务器IPv4> --port <端口>`，可运行在局域网主机或公网测试服务器：
单地址、有截止时间、逐连接记录 JSON 行并只回显合法标识。日志含网络地址，只存
私有证据。

保护覆盖实验的端点为 `tests/coverage_endpoint.py --bind <服务器IPv4> --port <端口> --log <文件>`：
只提供 `/rs.json`（单条保留地址规则的 source rule-set）与 `/generate_204`，其余 404；
有截止时间（至多1800秒），逐请求记录来源地址、路径与状态。须运行在公网地址上，日志只存私有证据。

## Native 控制服务端

从仓库根执行：

```sh
python3 spikes/harmony-vpn/tests/run_control_server_engine_tests.py
```

以真实宿主 `AF_UNIX` 连接验证内核身份、拆包/粘包、回复后服务端关闭、超长帧、连接上限、待发上限、事件投递失败计数、停止清理与无描述符泄漏，以及 uid 不符的客户端被拒。移除 uid 或长度检查的变体须在对应断言失败。宿主使用 `getpeereid`/`LOCAL_PEERPID`，目标使用 `SO_PEERCRED`；不证明目标沙箱或调度。

## Go 会话

从仓库根执行，使用实际 API26 SDK 头文件和会话库生成的 C ABI 头：

```sh
python3 spikes/harmony-vpn/tests/run_go_session_faults.py \
  --sdk-include "<NATIVE_SDK>/sysroot/usr/include" \
  --go-header "<GO_ARTIFACTS>/libppgoprobe.h"
```

runner 在临时目录编译真实 `go_session.cpp`，仅用小型 stub 提供它调用的
Node-API 和 Go ABI。编译与运行不接触设备或工程构建目录。

定点注入返回 ID 创建失败、TSFN 创建失败、停止工作创建及排队失败；通过实际
导出入口检查错误返回、再次启动、已排队回调的抑制、清理重试，以及 Go
start/join/release、TSFN finalize、异步工作删除的调用计数。分别推进
TSFN finalize 和停止完成的两种先后顺序，确保两者完成前 stop 不成功。

另一次调用注入 `napi_closing`：消息未入队，stub 拒绝之后对该句柄的任何
call/release；生产代码须取消并排空，再由夹具显式提供 runtime finalize。
该场景检查关闭返回后的调用纪律，不模拟“自动减少引用计数”。

Promise 定点失败覆盖创建失败、首次及重复 stop 的快照字符串失败，以及
resolve/reject 已消费 deferred 后返回失败。后者必须保留结果未知并拒绝重启
或重复结算，不能假定失败返回意味着句柄仍可复用。快照构造失败、尚未调用
结算 API 时才允许选择一次 reject；创建 Promise 失败仍可重试清理。

夹具还在 resolve 返回前同步执行 await 续体，重入重复 stop，验证两个结果
各自使用一个独立的一次性 token。该模型依据 HarmonyOS 官方[异步操作指导](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/use-napi-about-promise)
关于兑现 Promise 会触发微任务执行的说明。先前不执行同步续体、假定失败
不消费 deferred 的简化模型不足以检验这种重入风险。

这些场景检查调用者实际得到的异常或 Promise 状态，不以工作线程已停止代替
结果已经交付；仅故障点返回失败，不模拟全局内存耗尽。

这是故障条件下的生产 C++ 控制流验证。stub 不执行 Go、不实现 ArkTS 或
HarmonyOS 调度，不建模 `napi_closing` 内部引用语义，也不验证环境退出、多环境、
真实 TSFN 拥塞或设备资源释放；这些仍需独立的目标平台证据。
