# sing-box 受控 direct 数据路径证据

## 对象与范围

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `2026-09-29-singbox-direct` / [M1-002](../tasks/M1-002-native-core-spike.md)；复用 [M1-001 TCP 保护证据](2026-09-29-tcp-protect.md)的逐 socket 保护结论 |
| 时间 / 执行角色 | 2026-09-29，Asia/Shanghai；内核验证执行者 |
| 设备 / 系统 | 真机平板 WEB-W00；商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)`，API26；按[设备类型规则](../evidence-rules.md#记录格式)无需在手机重复 |
| 工具 | DevEco CLI `1.3.0-stable`、SDK `26.0.0.105`；OHOS Go 1.26.7（`151@957d118`）、Native SDK clang 15.0.4 |
| 内核 | sing-box `v1.14.0-beta.17` / `c82b9b8dc92e1495968a1e0835644e4ad6fc303b`，无源码补丁，`go.sum` 与固定提交逐字节一致；最终库 tags `with_clash_api,with_gvisor`，`-checklinkname=0` |
| 源码 | `7db9735` 加本次 sing-box 会话包装、Native 桥接、`singbox` 构建模式与 Extension 改动（未提交）；已归档 |
| 构建 / 安装 | `build_probe.py --mode singbox`；包内唯一 Go 库为 `libppsingbox.so`，`libnativeprobe.so` 按库名依赖它，无 RPATH/RUNPATH；私有副本调试签名、HDC 覆盖安装 |
| 网络 / 端点 | 家庭 Wi-Fi 经路由器 NAT；公网测试服务器 TCP 39080 运行 `tcp_echo_endpoint.py` 并在服务器网卡抓包。服务器默认防火墙只放行 22/80/443，经产品负责人同意临时插入仅允许家庭出口地址的规则，实验后删除并与实验前规则集比对一致 |
| VPN 配置 | 地址 `172.19.0.1/30`；路由为端点 `/32`、`192.0.2.1/32` 与 `172.19.0.0/30`（第4d轮新增）；仅实验包、MTU1400、仅 IPv4、非阻塞；无默认路由或 DNS |
| sing-box 配置 | 一个 `tun` 入站（`172.19.0.1/30`、MTU1400、`auto_route` 关闭、`dns_mode: disabled`，栈见各轮）；一个 `direct` 出站；`route.auto_detect_interface: true`；规则仅放行到端点地址/端口的 TCP，其余 IPv4 `reject`。无真实节点或凭据 |

| 对象（第4d轮） | 字节数 / SHA-256 |
| --- | --- |
| 可恢复源码 `source-run4d.tar` | `291a87e1cdbaba01b2b1ea04778e0bf5ddccf2606aee8e4ebb6f1092f6465681` |
| Go 包装 `main.go`（`box_session.go.fixture`） | `a256cf21374a3191bed9ce8585da8e777f098bcefab156ac26ad952f88fe5006` |
| `libppsingbox.so`（tags `with_clash_api,with_gvisor`） | `4329a7513178040490a1634f869ad0ac6b6da53701915ac45acd8fbd3b145987` |
| `libppsingbox.h` | `51ab1d9499495abc3cf1ca26f809e18768ba7ea0b843e2ec61317536558335ad` |
| 实际安装 `entry-default-signed.hap` | 42869676 / `02075f33316ea90f4cc62a50bcc668bd31f71040e192115ec86f0f0669bf478e` |
| 对应 unsigned HAP | 42474075 / `d1f2c899134bd40e36a04a406c0676f40832bdee8e97028217f855e2c85d2cc8` |

构建日志、各轮 hilog 与 UI 状态、服务器端点日志/pcap/规则集快照、源码归档与 HAP 保存在 `private-evidence/2026-09-29-singbox-direct/`。

## 接入方式

包装不使用 libbox 服务层，直接以 `box.New → Start → Close` 运行，并实现内部 `adapter.PlatformInterface`：

- **TUN：** Extension 以 `create` 取得原 fd 并保管；`OpenInterface` 以 `F_DUPFD_CLOEXEC` 复制，sing-tun 只持有并关闭副本；接口名固定为平台约定的 `vpn-tun`，`TUNGETIFF` 仅作观察。
- **保护：** `UsePlatformAutoDetectInterfaceControl` 为真、`UsePlatformNetworkInterfaces` 为假，出站拨号的 `Control` 钩子在 connect 前调用 `AutoDetectInterfaceControl(fd)`。Native 经线程安全函数把请求交给 Extension 的 ArkTS 线程执行 `connection.protect(fd)`，Go 线程最多等5秒，只有明确 resolve 才放行；拒绝、超时或停止中一律使拨号失败。
- **其它：** 静态默认接口监视器，不创建 netlink 监视器；日志经 `PlatformLogWriter` 写入 hilog。

## 实际观察

| 轮次 | 变化 | 实际观察 | 结果 |
| --- | --- | --- | --- |
| 校准 | — | 家庭网络经 en0 到端点 TCP 39080 精确回显；端点与抓包各一条 | `PASS` |
| 4a | 默认 tags、system 栈 | `box.New` 失败：`create clash-server: clash api is not included in this build`。固定上游在设置 `PlatformLogWriter` 时强制创建 Clash API 服务（只在配置 `external_controller` 时监听）；VPN 清理完成 | `FAIL`，可复现依赖 |
| 4b | 加 `with_clash_api`，system 栈 | 启动成功、TUN 副本打开；UI 到端点的 TCP 被 `pre-match` 判为 `route(direct)` 但 3 秒未建立，保护调用0次；到 `192.0.2.1` 立即 `ECONNREFUSED`（sing-box reject 回写 RST）。端点无对应连接 | `FAIL`：system 栈回注的握手未完成 |
| 4c | 加 `with_gvisor`，gvisor 栈 | 启动失败：`unix.Fstat(fd) permission denied`。gVisor `fdbased` 端点用 `fstat` 判断 fd 类型，平台拒绝对 TUN fd 的 `fstat`（与此前探针的 `fstat errno=13` 一致）；关闭路径已释放 | `FAIL`：gvisor 栈不可直接使用 |
| 4d | system 栈，VPN 另加 `172.19.0.0/30` 路由 | 启动 0.04 s；UI-U 连接、发送标识并收到精确回显；sing-box 日志依次为 `inbound connection from 172.19.0.1:37508`、`match → route(direct)`、`outbound connection to <端点>`；Native 收到1次保护请求并 resolve；端点记录恰为 UI-U 的标识；UI-X 仍被 reject | `PASS` |
| 4d 停止 | 45 秒上限触发 | `boxStop` 返回 `closed:true`、保护请求/resolve 各1、无超时/拒绝/迟到；随后 destroy，原 fd 两项查询 `EBADF`，外部无 `vpn-tun` | `PASS` |
| 服务器 | 全时段抓包 | 仅两个入站 SYN：校准与 4d 的 sing-box 出站；4a–4c 未产生任何到端点的连接 | `PASS` |
| 清理 | — | 探针已强停；设备无 TUN；崩溃报告无新增；服务器临时规则已删除并核对，端点与抓包已结束 | `PASS` |

各轮 `TUNGETIFF` 均未返回 `vpn-tun`（查询失败或名称不同，未进一步区分），不影响本方案。

## 结论与限制

- 总体结论：第4d轮 **`PASS`**——在该平板与配置下，固定 sing-box 候选在 VPN Extension 进程内以 system 栈接管平台 TUN 副本，把应用 TCP 转为 direct 出站；出站 socket 在 connect 前经平台 `protect` 放行后到达公网端点并完成双向数据交换，45 秒后正常关闭并释放。
- 已确认的接入条件：`PlatformLogWriter` 需 `with_clash_api`；system 栈需要 VPN 路由覆盖 TUN 所在子网（本轮 `172.19.0.0/30`），否则回注握手不完成；gVisor 默认 `fdbased` 端点因 `fstat` 被拒而不可用，若需要 gVisor 须自行提供基于读写的链路端点。
- 本证据不证明：真实代理协议或节点、UDP、DNS（`dns_mode: disabled`）、IPv6；多连接并发、长时间运行、吞吐与内存基线；保护失败/超时/停止中拨号的实际行为（本轮只有 resolve 路径）；`protectProcessNet`；切网、后台、进程终止；100 次启停；任意 sing-box 功能集合。
- 后续：M1-002 下一轮可用用户提供的真实配置（仅私有注入，不入库）验证一个代理出站，并覆盖保护失败/超时注入与 UDP/DNS；性能与内存基线在代理路径可用后采样。
