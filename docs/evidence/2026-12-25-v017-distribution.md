# ProxyPane 0.1.7 平板分发包验证

2026-12-25 23:32–23:45（UTC+8），商业平板 WEB-W00，HarmonyOS 7.0.0.111（SP12C00E111R5P4），API 26。前台亮屏，使用 HDC 观察。网络条件未单独记录。

## 对象与方法

- `com.shpirt.proxypane` 0.1.7（1000009），sing-box 1.14.7。两个 GitHub 包均来自 `021db41`，与 [v0.1.7](https://github.com/shpirt/proxypane/releases/tag/v0.1.7) 合并提交 `ead5d76` 的源码树一致。两包内的内核库逐字节一致。
- 核对 GitHub 附件摘要，在副本上用同一调试证书和设备 Profile 签名，核对原有包内文件内容未改变。用 HDC 安装，核对包管理器的版本、调试标记和签名类型。AppTest 由设备用户安装，系统报告 `app_gallery`、`release`、`debug=false`，未比对该包的二进制摘要。
- 各次均从首页导入下列本地配置，允许 VPN 授权，点按连接。对照首页状态、扩展进程、HiLog 与 `vpn-tun` 接口。测试后断开并移除临时配置。

```json
{"dns":{"servers":[{"type":"local","tag":"local"}]},"outbounds":[{"type":"direct","tag":"direct"}],"route":{"final":"direct"}}
```

## 观察

| 产物 | 操作与观察 | VPN 启动 |
| --- | --- | --- |
| GitHub 原 Release，调试签名 | 覆盖安装后首页正常。两次启动扩展均报 `control endpoint failed to open`，UI 连接 LocalSocket 报 `errno=2`，最终超时。 | FAIL |
| AppTest，发布签名 | 首页显示已连接，扩展存活，隧道接口有收发计数。 | PASS |
| GitHub Debug，调试签名 | 全新安装。首次连接和重连均记录 `control endpoint open` 并建立隧道。断开后扩展退出、隧道消失。 | PASS |

GitHub 未签名 HAP 的 SHA-256：

- 原 Release（已从附件移除）：`a4af9daa806f81fa9c6174504924b9e25412b0b831efd299f022097872bdf114`
- Debug：`98e7bc11a789006b68644a0166d2722978c50847ff1fca24f4031868ca5546c4`

## 限制

本次原 Release 日志未给出服务端系统调用错误码。客户端找不到端点不能证明权限被拒。[此前平板综合验收](2026-12-25-tablet-acceptance.md#2-release-与-debug-控制套接字建立对照)的 `errno=13` 来自另一份构建。安装方式和签名条件有差异，不能据此确定具体系统策略，也不能外推至所有固件。

代理出口、网页可达性、长期稳定性及其他机型均为 NOT RUN。按渠道验收见[测试策略](../testing.md#按渠道核验)。
