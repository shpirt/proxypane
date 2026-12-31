![ProxyPane · HarmonyOS 手机与平板首页，采用演示数据](docs/assets/proxypane.png)

**ProxyPane** 是基于 [sing-box](https://github.com/SagerNet/sing-box) 的开源代理客户端，适用于 HarmonyOS 7.0 及以上的手机和平板（API 26+，`arm64-v8a`）。

**[华为应用市场 · 香港区](https://appgallery.huawei.com/app/detail?id=com.shpirt.proxypane)**　·　[GitHub Releases](https://github.com/shpirt/proxypane/releases)　·　[自行构建](#获取与构建)　·　[反馈问题](https://github.com/shpirt/proxypane/issues)

ProxyPane 不提供节点、服务器或订阅服务。请自备 **sing-box JSON 配置文件**，或能返回该格式的 **HTTPS 订阅链接**。暂不支持 Clash YAML。

## 安装与首次连接

- **华为应用市场**　使用香港区账号，在手机或平板的应用市场搜索 **ProxyPane** 并安装。
- **GitHub Releases**　下载以 `-debug-unsigned.hap` 结尾的调试包，按同一版本的 `SHA256SUMS.txt` 核对 SHA-256。使用自己的调试证书和包含目标设备的调试 Profile 签名后安装。

建议沿用原渠道和签名升级。卸载会清除本地数据，降级或卸载前请先[备份原始配置和订阅链接](docs/configuration.md#配置存储与回退)。

1. 首次打开首页，选择「添加订阅链接」或「从本地文件导入」。
2. 核对「已选配置」，点按电源按钮，按系统提示授予 VPN 权限。
3. 首页显示「已连接」后，即可查看实时流量或在「节点」页测速。再次点按电源按钮可断开连接。

## 主要功能

- **配置与订阅**　新配置通过本地校验后才会保存，不会自动替换已选配置。更新订阅时，内容未变就不会打断连接。可在「配置信息」中查看[兼容说明](docs/configuration.md#配置详情的兼容说明)。
- **模式与节点**　可用的代理模式（规则、全局、直连）和全局出口取决于配置。切换模式对新连接生效。支持搜索节点、按组测速和按延迟排序。
- **应用分流**　可跟随配置、代理全部应用，或指定哪些应用使用或绕过 VPN。[手动名单](docs/configuration.md#隧道与应用范围)为空时，全部应用使用 VPN。未安装应用的包名仍计入名单。
- **连接与日志**　按域名、节点或规则搜索连接，在「设置 → 运行日志」中筛选内核日志、查看进程日志。
- **手机与平板**　平板横屏时，连接状态与代理设置分栏显示。支持浅色和深色模式，可选择简体中文、繁体中文或英语。

## 隐私与使用限制

> [!IMPORTANT]
> 内核日志未经自动脱敏，可能包含访问域名、订阅链接和凭据。分享前请按[安全说明](SECURITY.md#隐私与脱敏要求)手动脱敏，**请勿上传完整诊断包**。

- **本地存储**　新增或替换的配置正文和订阅链接以明文保存在应用私有目录。分享详情或编辑页截图前，请遮挡完整链接。
- **后台运行**　HarmonyOS 可能[回收后台 VPN 服务](https://github.com/shpirt/proxypane/issues/218)，导致连接中断。从最近任务划掉应用也可能断开 VPN。
- **同网段访问**　在[一台鸿蒙平板的测试](docs/evidence/2026-12-17-tablet-lan-routing.md)中，发往同一 Wi-Fi 网段的 IPv4 TCP 请求绕过了 VPN。请勿依赖全局模式或拒绝规则隔离同网段设备。
- **分流规则**　按[进程、包名或用户](docs/configuration.md#进程匹配)匹配连接不可靠。请用「应用分流」选择哪些应用使用 VPN。其他限制见[配置指南](docs/configuration.md#拒绝条件)。

## 获取与构建

[构建指南](BUILD.md)介绍如何复用预编译内核、[从源码重建](BUILD.md#从零源码构建)、打包和签名装机。内核版本、上游提交和产物摘要见[内核清单](config/cores.json)。

- [贡献指南](CONTRIBUTING.md) · [主机检查](CONTRIBUTING.md#提交前必须运行的检查) · [开发流程](docs/workflow.md) · [测试与发布](docs/testing.md)
- [项目章程](docs/project-charter.md) · [项目状态](docs/status.md) · [路线图](docs/roadmap.md) · [系统架构](docs/architecture.md) · [决策记录](docs/decisions/)

## 问题反馈

[提交 Issue](https://github.com/shpirt/proxypane/issues/new/choose) 时，请注明设备型号、系统版本和复现步骤。在「设置 → 关于」可长按复制应用版本和代理内核版本。安全漏洞请[私密报告](SECURITY.md#报告安全漏洞)。

## 许可证与致谢

ProxyPane 采用 [GPL-3.0-or-later](LICENSE) 开源。第三方 Go 依赖的许可审阅记录见 [config/license-review.json](config/license-review.json)，构建时生成 SPDX 2.3 清单。

感谢 [SagerNet/sing-box](https://github.com/SagerNet/sing-box) 和 [openharmony-sig/ohos_golang_go](https://gitcode.com/openharmony-sig/ohos_golang_go) 提供内核与工具链。ProxyPane 独立开发，与 SagerNet 无官方隶属关系。
