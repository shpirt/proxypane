# 合成 HTTPS 订阅观察端点

用途：在专用测试窗口，用同一订阅 URL 复现新增、升版、坏更新与界面回滚，并从服务端观察 VPN 活动期手动刷新是否发出请求。只提供固定 sing-box JSON（`r1`/`r2` 的直连出站标签不同）和故意截断的 JSON（`bad`）；不是代理、DNS 服务、通用文件服务器或真实订阅源。配置包含导入验证器要求的 `dns.servers`，仅使用文档保留地址 `192.0.2.53`（TEST-NET-1），不是可用 DNS 或真实节点。配置只用于管理界面测试，不应用来发起业务流量。

**离线回归**（Python 3 + OpenSSL CLI）：`python3 -B tests/device-fixtures/test_subscription_https.py`。只连 `127.0.0.1`，临时生成的证书仅由该用例的客户端显式信任；默认信任库必须拒绝该证书。测试读取两修订、坏 JSON、不合法状态与错误路径，核对请求计数及连接上限。[会话组中的导入契约用例](../session/subscription_fixture.test.cjs)还会将端点的同源字节交给产品 `checkProfile`，要求 `r1`、`r2` 可导入，`bad` 和去除 DNS 的负对照按对应原因拒绝。该用例复用会话编译输出，无需启动端点或再次编译；已编译时可独立运行 `node tests/session/subscription_fixture.test.cjs <session编译输出>/apps/harmony/vpn/SessionCoordinator.js`。两者都不验收设备信任、应用存储、VPN 守卫或回滚。

**设备窗口的前提：** 由操作者准备专用主机、设备可达的单播接口、专用域名及**设备原本信任**、SAN 匹配该域名的有效 TLS 证书链与私钥。不在设备上安装离线回归证书，不关闭证书/主机名校验，不使用真实订阅 URL、配置或凭据。私钥与状态文件放仓库外的私有目录；路径由环境注入。不接受任意正文，只读取状态文件的 `r1`、`r2` 或 `bad`，文件须始终是受操作者控制的普通文件。仅在隔离测试网监听，不公开暴露服务。

```sh
# 指定仓库外的 STATE（已创建的私有目录下）、CERT、KEY；仅在设备窗口设置 TEST_BIND。
printf 'r1\n' > "${STATE:?}"
python3 tests/device-fixtures/subscription_https.py --state "$STATE" --cert "${CERT:?}" --key "${KEY:?}" \
  --bind "${TEST_BIND:-127.0.0.1}" --port 8443 --duration 600 --max-connections 64
```

从另一终端在两次操作之间将状态改成 `r2` 或 `bad`；客户端始终访问 `https://<专用域名>:8443/subscription`。省略 `--bind` 默认只监听回环；最多运行 1800 秒或接受 512 个 TCP 连接，每个连接最多 3 秒、请求头最多 8 KiB。输出只有事件、计数、合成修订名、响应状态及单调时钟，没有地址、URL、请求头或正文。

1. 同一候选包在 VPN 断开时添加 `r1`，改为 `r2` 后刷新。核对每次服务端 `subscription_request` 和应用已保存版本；改为 `bad` 再刷新时服务端应有一次 200 **但应用应拒绝**且保留 `r2`。界面回滚后重开读取，应回到 `r1`。
2. 负对照以端点独占为前提：先在断开时从同一设备成功访问并记录计数；在 VPN 活动期操作刷新；断开后再访问一次。两个已知成功的 `subscription_request` 之间不得新增 `subscription_request`。分别核对 `tcp_accept` 和 `incomplete`：若中间出现连接/TLS 失败，不能声称“零联网”；没有后置成功对照、设备不可达或证书不受信，也不能以零计数判通过。
3. 将候选摘要、网络类型、操作边界与脱敏计数附入测试记录，设备不具备条件记 `NOT RUN`。端点只证明请求是否到达它，不证明其它域名/出口无流量、设备上状态正确或 TLS 客户端行为符合全部安全要求。
