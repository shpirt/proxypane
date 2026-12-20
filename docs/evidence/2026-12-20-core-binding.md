# M4-007 L2 · 进程绑定与控制连接

2026-12-20，基线 `442410c` 加 L2 工作区改动。平板包导出自暂存树 `a7ca9c8ba69876e94be74fad794f7b49b1adc4ef`，后续仅调整测试和文档。复用 [L1 固定内核](2026-12-20-core-loading.md)。包内唯一目标为 sing-box，绑定无需旧版选择记录，也不读配置、Want 或用户偏好。

## 主机与构建

- 反例。修改前，知道 epoch 的新连接跳过 hello 直接 start，创建了一个会话。已连接客户端更换修订号再次 attach，仍会在原连接发出快照请求。两项回归最初 FAIL。修改后分别断言未创建会话、客户端在复用连接或取消原操作前拒绝不一致身份。拒绝后排队的 hello 和 start 也不能恢复连接。
- 主机覆盖两端独立绑定、修订号在 idle、loading、ready 三次读取间保持不变、安装更新时间变化、缺失字段及错误身份。原生桥测试覆盖未绑定的校验、DNS、启动与重载，错误绑定后仍为 idle，缺库或符号不全时不能改绑。并发首次装载沿用 L1 的 12 线程单次解析测试。单独复跑 `native/bridge/tests/run_session_tests.py`，PASS。新增 Worker 在旧环境退出后仍看到原绑定，错误目标被拒，同目标重复绑定后会话启动仍被锁止。
- `PP_CI_STRICT=1 python3 -B scripts/ci.py --with-mutations`，指定 PP_NODE、PP_TSC、PP_GO。首次 FAIL，移除修订号校验的变异命中新增的更早断言，退出顺序变异仍匹配旧的 Set 遍历。将预期标记移至首个断言，退出变异使用 Map 的键。第二次 FAIL，两项已命中，另一条重连用例在固定等待 90 毫秒后仍处于同步中。改为限时 1 秒等待第三条连接建立且状态恢复。第三次变异测试 PASS，配置 11/11、会话 57/57。该轮仓库规则检查 FAIL，验收文档缺少范围标题，补齐后单项复测 PASS。最终严格检查 PASS，13/13，含配置 11/11、会话 57/57 变异。
- `python3 -B apps/harmony/build.py debug --core sing-box` PASS。隔离导出后使用独立包名签名，核对签名前后 ABC 与动态库一致，普通包没有探针标记。

## HarmonyOS 平板

1. 临时探针在绑定后查询桥，UI 和扩展分别返回 sing-box、pp-box-6、bound 为真、loadState 为 idle。由首页连接，未先在 UI 校验。扩展建立隧道，首页已连接，vpn-tun 为 UP，PASS。
2. 同一 UI 进程另建客户端，只将握手 ABI 改成 pp-box-0，收到 revision_mismatch。再建正确身份的客户端，取到同一 epoch 的 Connected 快照，原客户端仍连接且 epoch 不变，隧道仍为 UP，PASS。
3. 断开后覆盖还原普通调试包，沿用原配置和选择，重新连接并观察到已连接、扩展进程及 UP 隧道。再次断开，首页未连接、网卡消失、未发现扩展进程，PASS。

| 产物 | SHA-256 |
| --- | --- |
| 工作区 Debug | `92d105c880e4357bc2f532cb21741efd60acea525e4b00c3379cd42cb618c91b` |
| 临时探针 | `6150d5eb835c5947adeb5bd8ce491f7cf829999d24e02400cf072238389bd27e` |
| 普通调试包 | `b4c6a01a347bcf5d6b7a1f05d3025c578fbc8fa83243bcc5f74a395bbf49d970` |

## 未覆盖范围

手机、真机销毁整个 UI 进程后保留扩展、重启交接、真实第二内核均为 NOT RUN。迟到附着只验证新控制连接。真机绑定采样没有统计动态库解析次数。
