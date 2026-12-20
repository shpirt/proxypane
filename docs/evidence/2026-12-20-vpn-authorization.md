# 平板 VPN 首次授权启动回归

2026-12-20，HarmonyOS 7.0.0.111 平板，API 26。基线 `3e4f1b8`。修正版在该基线上修改 [VpnAbility.ets](../../apps/harmony/entry/src/main/ets/vpnability/VpnAbility.ets)（Git blob `4733251`）。验证范围是 Extension 取得正确标识、原生准入和建连。首次授权由系统弹窗介入，必须用真机，复用已复现问题的平板。

## 定位

[原始记录](2026-12-20-q1-close.md#平板首次授权)中，扩展创建后约 31 ms 即销毁。M4-007 的 `b61b3b7` 引入单次准入，只读取 `want.parameters.ppLaunch`。父提交与 `v0.1.5` 均无此读取要求。[L3 记录](2026-12-20-core-handoff.md#平板实测)证明已授权路径能传递标识，未验证首次弹窗。

[华为 startVpnExtensionAbility 文档](https://developer.huawei.com/consumer/cn/doc/harmonyos-references/js-apis-net-vpnextension/)说明 API 22 起首次启动支持传递 parameters。以下字段结构是本机观察。临时观测包只记录类型、字段结构及准入结果，不输出标识值。

- 首次直接允许及拒绝后等待 10 秒再申请并允许，扩展入口直接字段均为 undefined。后者准入失败，扩展随即退出。授权后手动重连时直接字段是长度 36 的字符串，准入成功。
- 全新安装直接允许时，参数中出现对象 myParams，内含启动标识。原代码传空字符串给原生桥，未进入内核绑定。修正只在直接字段缺失时读取这一层。两条路径共用一次准入和释放回执，不重试启动。

## 复现与验证

隔离导出后更换测试包标识与签名，运行 `python3 apps/harmony/build.py debug --core sing-box`，复用固定 1.14.7 / pp-box-6。修正版签名 HAP SHA-256 为 `904def9ad434738e2a8a8646cbe0b43fe5e99a70925c5df3113571d13994e87c`。检查 ABC 含 myParams、无临时探针标记，签名前后 ABC 与动态库一致。构建与产物检查 PASS。

按原始记录导入仅限隔离包的合成 direct 配置。前两行各自卸载后全新安装，授权后不补点连接。成功要求首页已连接、可断开、vpn-tun 为 UP。

| 操作 | 修复前 | 修复后 |
| --- | --- | --- |
| 首次连接直接允许 | FAIL，扩展报绑定不可用并退出 | PASS |
| 拒绝，确认提示，再次连接并允许 | FAIL，原始记录两轮复现 | PASS |
| 已授权后连接 | PASS，失败后手动重连 | PASS，断开后重新连接 |

- 用项目 Node 和 TypeScript 执行 `python3 tests/session/run_tests.py --node "$PP_NODE" --tsc "$PP_TSC" --only process_history.test.cjs`。新增断言在旧实现 FAIL，第二次传入空串。修正后 PASS，覆盖两种入口、异常结构、错误直接值与有效嵌套值并存、拒绝时不绑定内核、退出和释放回执。
- 设置 PP_NODE、PP_TSC、PP_GO 后运行 `PP_CI_STRICT=1 python3 -B scripts/ci.py`，PASS，11/11，含原生跨进程准入测试。
- 独立审查者对照基线、上述代码及测试 blob `96a6c01`，复核 UI 签发、扩展读取与原生锁内比较、消费和租约，PASS。标识被替换或消费后仍拒绝旧值。

## 限制

仅核对上述平板及隔离调试包。手机、其他系统版本与公网转发 NOT RUN。未修改系统授权流程、UI 超时、启动标识有效期或进程锁。后续修改启动参数传递时分别覆盖首次弹窗和已授权路径。
