# Native 会话故障夹具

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
