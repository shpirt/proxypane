![ProxyPane · HarmonyOS 手机与平板首页，采用演示数据](docs/assets/proxypane.png)

**ProxyPane** 是基于 [sing-box](config/cores.json) 的开源代理客户端，适用于 HarmonyOS 7.0 及以上的手机和平板（API 26+，`arm64-v8a`）。

**[华为应用市场 · 香港区](https://appgallery.huawei.com/app/detail?id=com.shpirt.proxypane)**　·　[GitHub Releases](https://github.com/shpirt/proxypane/releases)　·　[自行构建](#获取与构建)　·　[反馈问题](https://github.com/shpirt/proxypane/issues)

## 安装与首次连接

- **华为应用市场**　ProxyPane 已在香港区上架。若网页无法打开，请用香港区账号在鸿蒙设备的应用市场搜索 **ProxyPane**。
- **GitHub Releases**　下载以 `-debug-unsigned.hap` 结尾的 Debug 包，按同一版本的 `SHA256SUMS.txt` 核对 SHA-256，再用自己的调试证书和包含目标设备的调试 Profile 签名安装。

两个渠道的版本可能不同，建议在原渠道升级。自行签名的用户请沿用原签名。卸载会清除本地数据。

ProxyPane 不提供节点、服务器或订阅服务。请先准备自己的 sing-box 配置。上图的连接状态、流量和订阅用量均为演示数据。

1. 首次打开首页，选择「添加订阅链接」或「从本地文件导入」。
2. 核对首页的「已选配置」，点按电源按钮。系统请求 VPN 权限时，确认后继续。
3. 首页显示「已连接」后，可在「节点」页测速、切换节点，在首页查看实时流量。再次点按电源按钮即可断开。

## 主要功能

- **代理模式**　连接期间可切换规则、全局和直连模式，也可调整全局出口。
- **节点管理**　按策略组浏览、搜索和批量测速，支持列表和网格视图。
- **应用分流**　可跟随配置、代理全部应用、绕过指定应用或仅代理指定应用。支持从常用应用中选择或批量粘贴包名。未安装的应用会被忽略，手动名单为空时全部应用使用 VPN。
- **配置与订阅**　导入前在本地校验。已有配置时，新导入的配置不会自动取代当前选择。订阅内容未变化时，更新不会打断连接。
- **手机与平板**　平板横屏首页分栏展示连接状态和代理设置。支持浅色和深色主题，可在「设置 → 语言」选择简体中文、繁体中文、英语或跟随系统。

## 隐私与使用限制

> [!IMPORTANT]
> 内核日志未经自动脱敏，可能包含访问域名、订阅链接和凭据。复制只包含当前筛选结果。导出诊断包时，在线会读取近期内核日志，可能包含当前未显示的记录，离线仅使用已缓存的内核日志。诊断包还包含进程日志和摘要。两项操作均需确认。请按[安全说明](SECURITY.md)手动遮挡敏感信息，勿直接上传诊断包。

- **配置存储**　自 0.1.4 起，新增或替换的配置正文和订阅链接以明文保存在应用私有目录。详情和编辑页会显示完整链接，分享截图前请遮挡。
- **升级与回退**　应用仍可读取旧密文，正文和链接分别在内容变更时转为明文。0.1.4 之前的版本无法读取新格式。降级或卸载前请备份原始配置和订阅链接。旧密钥丢失时，请重新导入文件或重新填写订阅链接后刷新。
- **同网段访问**　在[一台鸿蒙平板的测试](docs/evidence/2026-12-17-tablet-lan-routing.md)中，访问同一 Wi-Fi 网段的 IPv4 TCP 请求在「仅代理以下应用」和「全部应用」两种模式下均未进入 VPN。请勿依赖全局模式或拒绝规则隔离同网段设备。
- **后台运行**　切到后台后 VPN 可继续运行，但系统可能回收服务。在已测试的设备上，从最近任务划掉应用会断开 VPN。
- **配置兼容性**　当前内核固定为 sing-box，支持 IPv4 / IPv6 双栈 TUN 和本地 DNS，不支持 `dhcp`、`mdns` 类型的 DNS 服务器。内核无法按[进程、包名或用户](docs/configuration.md#进程匹配)可靠匹配连接。要选择哪些应用使用 VPN，请使用「应用分流」。

## 获取与构建

[GitHub Releases](https://github.com/shpirt/proxypane/releases) 除未签名 HAP 外，还提供预编译内核 `libppsingbox.so`、头文件 `libppsingbox.h` 和依赖许可清单 `proxypane-sing-box.spdx.json`。

### 日常开发

只编辑 Go 适配层时，可单独[准备开发模块](native/cores/sing-box/README.md#开发-go-适配层)，无需打包应用。

按[构建复用与清理](docs/workflow.md#构建复用与清理)准备与当前版本匹配的内核和 Go 模块缓存。如果发布资产与当前分支的 ABI 或摘要不匹配，先按下方步骤从源码构建。准备完成后在仓库根目录运行以下命令。

```sh
python3 apps/harmony/build.py debug --core sing-box
```

成功后在 `build/debug/` 查看未签名 HAP 和清单。验收已提交的 HEAD 时使用 `candidate`，产物位于 `build/candidate/`；构建模式与校验规则见[构建复用与清理](docs/workflow.md#构建复用与清理)。

<details>
<summary>从源码编译内核、打包与签名</summary>

### 从零源码构建

#### 1. 环境要求

- **DevEco Studio**（含 HarmonyOS 7.0 / API 26 SDK 与 Native SDK，提供 `devecocli`）
- **Host Go** >= 1.24.6（用于引导 OHOS Go 工具链和查询本机 Go 缓存）
- **Python** >= 3.10 与 **Node.js**（用于构建编排、SBOM 校验与主机测试）

#### 2. 固定上游源码

内核版本、上游 Git 提交与校验摘要均以 [config/cores.json](config/cores.json) 为单一事实来源：

- **OHOS Go 工具链**：`https://gitcode.com/openharmony-sig/ohos_golang_go.git`（`release-branch.go1.26` @ `d7907da022af654c5ddc24b49ecf639ed79b44a1`，`go1.26.7`）
- **sing-box 内核**：`https://github.com/SagerNet/sing-box.git`（`v1.14.12` @ `68c269c0f816ab3740a29f8531ba544e56694506`）

#### 3. 编译 `libppsingbox.so`

在 ProxyPane 仓库根目录执行 [build_box.py](native/cores/sing-box/build_box.py)。将 `NEW_BUILD_WORK_DIR` 设为两个上游仓库、SDK、工具链和缓存目录之外的一个新路径，留给脚本创建。将 `PINNED_SHA256` 设为[内核清单](config/cores.json)中 sing-box 的 `build.artifactSha256`，其余变量填写对应的本地路径。

```sh
python3 native/cores/sing-box/build_box.py \
  --go-source "${OHOS_GO_CLONE:?}" \
  --box-source "${SING_BOX_CLONE:?}" \
  --native-sdk "${NATIVE_SDK_ROOT:?}" \
  --bootstrap-root "${HOST_GO_GOROOT:?}" \
  --work-dir "${NEW_BUILD_WORK_DIR:?}" \
  --expect-sha256 "${PINNED_SHA256:?}"
```

默认复用用户目录中的 Go 缓存和 OHOS 工具链。离线构建、命令预演、独立冷构建和上游回归见 [sing-box 构建说明](native/cores/sing-box/README.md#构建与校验)。

#### 4. 打包 HAP 与生成 SBOM

继续在仓库根目录执行以下命令，用 [build.py](apps/harmony/build.py) 登记上一步生成的库和头文件，再打包应用。

```sh
python3 apps/harmony/build.py prepare --core sing-box --core-artifacts "${NEW_BUILD_WORK_DIR:?}"/artifacts
python3 apps/harmony/build.py debug --core sing-box --module-cache "$(go env GOMODCACHE)"
```

成功后在 `build/debug/` 核对未签名 HAP、SPDX 清单和 `manifest.json`。后续构建可复用已登记的内核。`--module-cache` 仅本次有效，后续 `debug` 或 `candidate` 若要复用上述 Go 模块缓存，需继续传入该参数，或提前准备好[默认缓存](docs/workflow.md#构建复用与清理)。

#### 5. 本地签名装机

用 DevEco Studio 打开 `apps/harmony/`，配置自己的调试签名，选择手机或平板并运行。若临时更换包名，系统会将其视为另一个应用。请勿提交本地签名配置、证书、Profile 或密码。

</details>

## 主机侧检查

```sh
python3 scripts/check.py
python3 scripts/doctor.py
PP_CI_STRICT=1 python3 scripts/ci.py
```

前两项分别检查文档与 JSON、工具链可见性。严格主机测试需先按[静态检查](docs/workflow.md#静态检查)安装依赖并配置工具，任何一项 `NOT RUN` 都会导致检查失败。应用构建、模拟器测试与真机 VPN 验收请参阅[测试与发布门禁](docs/testing.md)。

## 仓库结构与文档

应用工程位于 [apps/harmony](apps/harmony/)，共享契约和配置存储位于 [modules](modules/)，原生桥接与内核适配位于 [native](native/)。

- [贡献指南](CONTRIBUTING.md) · [开发流程](docs/workflow.md) · [安全策略](SECURITY.md)
- [系统架构](docs/architecture.md) · [决策记录](docs/decisions/) · [项目章程](docs/project-charter.md)
- [路线图](docs/roadmap.md) · [项目状态](docs/status.md)
- [单应用双内核设计](docs/decisions/0015-dual-core-process-isolation.md) · 当前版本仅内置 sing-box，暂不支持导入 Clash YAML。

## 许可证与致谢

ProxyPane 采用 [GPL-3.0-or-later](LICENSE) 开源。第三方 Go 依赖的许可审阅记录见 [config/license-review.json](config/license-review.json)，构建时生成 SPDX 2.3 清单。

感谢 [SagerNet/sing-box](https://github.com/SagerNet/sing-box) 和 [openharmony-sig/ohos_golang_go](https://gitcode.com/openharmony-sig/ohos_golang_go) 提供内核与工具链。ProxyPane 独立开发，与 SagerNet 无官方隶属关系。
