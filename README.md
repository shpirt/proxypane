# ProxyPane

面向 HarmonyOS 7.0（API 26+ / `arm64-v8a`）的原生 `sing-box` 代理客户端，基于 ArkTS 声明式 UI 构建，适配手机与平板双端布局。

架构上采用「编译时固定单一内核 + 统一抽象接口」的隔离方案：现阶段聚焦完整交付 `sing-box`（[当前版本与 ABI](config/cores.json)），Clash 家族（如 `mihomo`、`clash-rs`）作为后续可选扩展（见 [ADR 0006](docs/decisions/0006-baseline-and-m1-scope.md)、[ADR 0010](docs/decisions/0010-sing-box-first-and-optional-clash.md)、[ADR 0003](docs/decisions/0003-clash-family-compatibility.md)）。

> [!NOTE]
> ProxyPane 仅提供客户端本身，**不内置任何节点、服务器或订阅服务**；本项目为独立开源实现，与 `SagerNet/sing-box` 上游无官方隶属或背书关系。在公开 Issue、PR 或日志中请勿贴出订阅链接、真实节点信息或个人路径。

## 界面预览

### 手机

| 首页 | 节点 | 配置 | 设置 |
| --- | --- | --- | --- |
| ![首页](docs/assets/screenshots/home.jpg) | ![节点](docs/assets/screenshots/nodes.jpg) | ![配置](docs/assets/screenshots/profiles.jpg) | ![设置](docs/assets/screenshots/settings.jpg) |

### 平板横屏

| 首页 | 节点 |
| --- | --- |
| ![平板首页](docs/assets/screenshots/tablet-home.jpg) | ![平板节点](docs/assets/screenshots/tablet-nodes.jpg) |

| 配置 | 设置 |
| --- | --- |
| ![平板配置](docs/assets/screenshots/tablet-profiles.jpg) | ![平板设置](docs/assets/screenshots/tablet-settings.jpg) |

## 主要功能

- **[应用语言](docs/architecture.md#应用语言)** 支持简体中文、繁体中文和英语。在「设置 → 语言」中可跟随系统或手动选择。
- **双端原生体验**：手机与平板响应式布局、浅色/深色主题即时切换、HarmonyOS 原生弹簧动效。
- **零重启热切换**：连接状态下可直接切换 `规则` / `全局` / `直连` 模式与全局出口，无需断开重连。
- **节点组与测速**：支持策略组折叠/展开、单列/双列视图、搜索过滤与串行分批延迟测试。
- **双栈 TUN 与本地 DNS**：支持 IPv4 / IPv6 双栈接管与 `type: "local"` DNS（按平台边界拒绝 `dhcp` / `mdns`）。
- **多配置与订阅管理**：导入前执行白名单拾取与离线内核校验（`PpBoxCheckConfig`）；在线更新会比对内容，当前配置无变化时不打断已有连接；已有配置时新导入不会抢占当前选中项。
- **应用分流**：支持 `跟随配置`、`全部应用`、`绕过所选`、`仅代理所选`，内置已安装应用选择器并支持手动填写包名。
- **隐私与安全边界**：新增或替换的配置正文和订阅链接以明文保存在应用私有目录，与列表元数据分开。配置详情和编辑页显示完整链接，分享截图前请遮挡。内核日志未经脱敏，可能包含订阅链接、访问域名和凭据。运行日志的「更多」菜单可复制筛选结果，或导出含全部缓存内核日志、进程日志与摘要的诊断包。两项操作均需确认。[反馈问题前请手动脱敏](SECURITY.md)，请勿直接上传诊断包。

升级后仍可读取旧密文，正文和链接分别在内容变更时转为明文。旧版应用无法读取新格式，降级前请自行保留原始配置和订阅链接。若旧密钥丢失，请重新导入本地文件，或在配置页重新填写订阅链接后刷新。

## 获取与构建

### 使用 Release 产物（推荐）

[GitHub Releases](https://github.com/shpirt/proxypane/releases) 会随版本提供：
- `*-unsigned.hap`：未签名安装包，需自行用开发者证书或重签工具签名后安装到真机。
- `libppsingbox.so` + `libppsingbox.h`：预编译好的 `sing-box` 内核库与头文件，可直接用于下方第 4 步打包，省去拉取 Go 工具链交叉编译的时间。
- `proxypane-sing-box.spdx.json`：随包依赖与许可证清单（SPDX 2.3）。

### 日常开发

已有固定内核时，先按[构建复用与清理](docs/workflow.md#构建复用与清理)准备一次内核与配套 Go 模块缓存。在仓库根运行 `python3 apps/harmony/build.py debug --core sing-box`，最新成功的未签名应用包位于 `build/debug/`。需要验证已提交版本时使用独立的 candidate 入口。日常改动无需重编 Go 内核。

### 从零源码构建

#### 1. 环境要求

- **DevEco Studio**（含 HarmonyOS 7.0 / API 26 SDK 与 Native SDK，提供 `devecocli`）
- **Host Go** >= 1.24.6（用于 bootstrap OHOS Go 工具链）
- **Python** >= 3.10 与 **Node.js**（用于构建编排、SBOM 校验与主机测试）

#### 2. 固定上游源码

内核版本、上游 Git 提交与校验摘要均以 [config/cores.json](config/cores.json) 为单一事实来源：

- **OHOS Go 工具链**：`https://gitcode.com/openharmony-sig/ohos_golang_go.git`（`release-branch.go1.26` @ `d7907da022af654c5ddc24b49ecf639ed79b44a1`，`go1.26.7`）
- **sing-box 内核**：`https://github.com/SagerNet/sing-box.git`（`v1.14.7` @ `36c518d82febfc36a2ce65ab5557ab14948e9afa`）

#### 3. 编译 `libppsingbox.so`

在全新的独立工作目录中执行 [build_box.py](spikes/sing-box/build_box.py)（`<PINNED_SHA256>` 取自 [config/cores.json](config/cores.json) 中的 `artifactSha256`）：

```sh
python3 spikes/sing-box/build_box.py \
  --go-source <OHOS_GO_CLONE> \
  --box-source <SING_BOX_CLONE> \
  --native-sdk <NATIVE_SDK_ROOT> \
  --bootstrap-root <HOST_GO_GOROOT> \
  --work-dir <NEW_BUILD_WORK_DIR> \
  --expect-sha256 <PINNED_SHA256>
```

参数边界与探针说明见 [sing-box 构建说明](spikes/sing-box/README.md)。

#### 4. 打包 HAP 与生成 SBOM

使用 [apps/harmony/build.py](apps/harmony/build.py) 校验 ABI、构建未签名 HAP 并输出 SPDX 清单：

```sh
python3 apps/harmony/build.py \
  --core sing-box \
  --core-artifacts <NEW_BUILD_WORK_DIR>/artifacts \
  --module-cache <NEW_BUILD_WORK_DIR>/gopath/pkg/mod
```

产物输出在 `apps/harmony/entry/build/default/outputs/default/`（包含 `entry-default-unsigned.hap` 与 `proxypane-sing-box.spdx.json`）。

#### 5. 本地签名装机

1. 用 DevEco Studio 打开 `apps/harmony/`，登录自己的华为开发者账号配置自动调试签名（如需避免包名冲突，可在本地临时修改 [app.json5](apps/harmony/AppScope/app.json5) 的 `bundleName`）。
2. **切勿提交**任何签名证书、Profile、密码或带有 `signingConfigs` 的 `build-profile.json5`。
3. 签名完成后可通过 `devecocli run --device <DEVICE_ID> --skip-build --module entry` 安装到手机或平板。

## 已知限制

- 仅支持 HarmonyOS 7.0（API 26+）`arm64-v8a` 设备。
- 应用退居后台时，系统可能独立终止 `VpnExtensionAbility`（平台机制限制，不做绕过系统的保活）。
- 内核在编译时固定为 `sing-box`，不支持运行时切换其它代理内核。

## 主机侧检查

```sh
python3 scripts/check.py
python3 scripts/ci.py
PP_CI_STRICT=1 python3 scripts/ci.py
python3 scripts/doctor.py
```

- `scripts/check.py`：检查文档完整性、Markdown 相对链接与 JSON 语法。
- `scripts/ci.py`：运行仓库规则、脚本测试及 Native / Contract / Profile / Session 等主机测试；`PP_CI_STRICT=1` 要求零 `NOT RUN`。
- `scripts/doctor.py`：只读检查本机工具链可见性。
- 上述命令仅覆盖主机侧逻辑，不构建 HAP，也不替代真机 VPN 实测。

## 仓库结构与文档

- `apps/harmony/`：HarmonyOS 7.0 应用工程（`entry`、`vpn`、`build.py`、`sbom.py`）
- `modules/`：共享契约（`contract`）与配置存储/订阅管理（`profile-store`）
- `native/`：C++/N-API 桥接、本地控制服务端与 `sing-box` 适配层
- `config/`：内核注册表、产品基线与 Go 依赖许可证审阅清单
- `spikes/`：M1 技术验证探针与内核构建脚本
- 项目文档：
  - [项目章程](docs/project-charter.md) / [路线图](docs/roadmap.md) / [项目状态](docs/status.md)
  - [系统架构](docs/architecture.md) / [决策记录](docs/decisions/)
  - [开发流程](docs/workflow.md) / [测试与发布门禁](docs/testing.md)
  - [HarmonyOS 可行性](docs/research/platform-feasibility.md) / [内核可行性](docs/research/core-feasibility.md)
  - [贡献指南](CONTRIBUTING.md) / [安全策略](SECURITY.md)

## 许可证与致谢

- ProxyPane 基于 [GNU 通用公共许可证第 3 版或任何更新版本](LICENSE)（`GPL-3.0-or-later`）开源。
- 全部第三方 Go 依赖均在 [config/license-review.json](config/license-review.json) 逐条审阅，并在每次完整构建时由 [apps/harmony/sbom.py](apps/harmony/sbom.py) 生成 SPDX 2.3 清单。
- 感谢 [SagerNet/sing-box](https://github.com/SagerNet/sing-box) 与 [openharmony-sig/ohos_golang_go](https://gitcode.com/openharmony-sig/ohos_golang_go) 提供的底层内核与工具链。
