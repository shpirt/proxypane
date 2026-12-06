# ProxyPane

ProxyPane 是面向公众发布的 HarmonyOS 原生通用网络代理客户端，支持手机与平板自适应布局。开发基线为 HarmonyOS 7.0 / API 26+（`arm64-v8a`，[ADR 0006](docs/decisions/0006-baseline-and-m1-scope.md)）。

项目采用“编译时选择单一内核、运行时通过统一接口隔离差异”的架构：当前完整交付 `sing-box`（`v1.14.7`，`pp-box-5` ABI），Clash 兼容家族（如 `mihomo`、`clash-rs`）作为后续可选扩展（[ADR 0010](docs/decisions/0010-sing-box-first-and-optional-clash.md)、[ADR 0003](docs/decisions/0003-clash-family-compatibility.md)）。

> [!IMPORTANT]
> **免责与独立性声明**
> - ProxyPane 仅提供客户端程序本身，**不内置任何节点、服务器或订阅服务**，也不提供任何代理服务。请勿在 Issue、PR 或日志中提交订阅链接、服务器地址或节点凭据。
> - 本项目为独立开源项目，与 `SagerNet/sing-box` 上游项目无官方隶属或背书关系。

## 核心能力

- **HarmonyOS 7.0 原生体验**：基于 ArkTS 声明式 UI，适配手机与平板双端响应式布局、浅色/深色模式即时切换与原生弹簧动效。
- **sing-box v1.14.7 内核**：启用 `with_clash_api`、`with_gvisor`、`with_utls` 标签；支持零重启热切换 `rule` / `global` / `direct` 路由模式与全局出口。
- **节点组与测速**：支持策略组列表、单/双列视图、搜索过滤与串行分批延迟探测。
- **双栈 TUN 与本地 DNS**：支持 IPv4/IPv6 双栈接管与 `type: "local"` DNS（按平台边界拒绝 `dhcp` / `mdns` 传输）。
- **多配置与订阅管理**：导入前白名单拾取与离线 `PpBoxCheckConfig` 校验；支持在线刷新订阅与内容比对，仅在当前运行配置内容实际变更时触发重载或重连。
- **分应用代理**：支持 `跟随配置`、`全部应用`、`绕过所选`、`仅代理所选` 四种模式及系统已安装应用选择器。
- **安全与隐私边界**：凭据与非敏感元数据隔离存储；运行日志与诊断报告在 Native 环与 UI 层自动脱敏，仅在用户主动操作时导出。

## 已知限制

- 仅支持 HarmonyOS 7.0（API 26+）`arm64-v8a` 设备。
- 应用退居后台时，系统可能独立终止 `VpnExtensionAbility`（平台机制限制，不做额外后台保活）。
- 当前版本（`0.1.0`）仅支持编译时集成 `sing-box`，不支持运行时切换其它代理内核。

## 从源码构建

### 1. 环境准备

- **DevEco Studio**（含 HarmonyOS 7.0 / API 26 SDK 与 Native SDK，提供 `devecocli`）
- **Host Go** >= 1.24.6（用于 bootstrap OHOS Go 工具链）
- **Python** >= 3.10 与 **Node.js**（用于构建编排、SBOM 生成与主机测试）

### 2. 固定上游源码

所有内核版本、Git 提交与校验摘要均以 [config/cores.json](config/cores.json) 为单一事实来源：

- **OHOS Go 工具链**：`https://gitcode.com/openharmony-sig/ohos_golang_go.git`（分支 `release-branch.go1.26`，提交 `d7907da022af654c5ddc24b49ecf639ed79b44a1`，`go1.26.7`）
- **sing-box 内核**：`https://github.com/SagerNet/sing-box.git`（Tag `v1.14.7`，提交 `36c518d82febfc36a2ce65ab5557ab14948e9afa`）

### 3. 构建 `libppsingbox.so`

在两个上游只读仓库就绪后，使用 [build_box.py](spikes/sing-box/build_box.py) 在全新的独立工作目录中构建内核动态库（将 `<...>` 替换为本机实际路径，`<PINNED_SHA256>` 取自 [config/cores.json](config/cores.json) 的 `artifactSha256`）：

```sh
python3 spikes/sing-box/build_box.py \
  --go-source <OHOS_GO_CLONE> \
  --box-source <SING_BOX_CLONE> \
  --native-sdk <NATIVE_SDK_ROOT> \
  --bootstrap-root <HOST_GO_GOROOT> \
  --work-dir <NEW_BUILD_WORK_DIR> \
  --expect-sha256 <PINNED_SHA256>
```

详细探针说明与参数边界见 [sing-box 构建说明](spikes/sing-box/README.md)。

### 4. 构建 HAP 与 SPDX SBOM

使用 [apps/harmony/build.py](apps/harmony/build.py) 验证 ABI、打包未签名 HAP 并生成随包的 SPDX 2.3 清单：

```sh
python3 apps/harmony/build.py \
  --core sing-box \
  --core-artifacts <NEW_BUILD_WORK_DIR>/artifacts \
  --module-cache <NEW_BUILD_WORK_DIR>/gopath/pkg/mod
```

构建产物位于 `apps/harmony/entry/build/default/outputs/default/entry-default-unsigned.hap`，同目录会生成 `proxypane-sing-box.spdx.json`。

### 5. 签名与真机运行

1. 使用 DevEco Studio 打开 `apps/harmony/`，在本地配置你自己的自动调试签名（如需安装到个人设备，可按需在本地临时调整 [app.json5](apps/harmony/AppScope/app.json5) 中的 `bundleName`）。
2. **切勿提交**任何签名证书、Profile、密码或包含签名配置的 `build-profile.json5`。
3. 签名打包后可通过 `devecocli run --device <DEVICE_ID> --skip-build --module entry` 部署到手机或平板验证。

## 主机侧检查

```sh
python3 scripts/check.py
python3 scripts/ci.py
PP_CI_STRICT=1 python3 scripts/ci.py
python3 scripts/doctor.py
```

- `scripts/check.py` 检查必需文档、Markdown 相对链接与 JSON 语法。
- `scripts/ci.py` 运行全部主机侧检查（仓库规则、脚本测试、Native/Contract/Profile/Session 测试等）；`PP_CI_STRICT=1` 要求零 `NOT RUN`。
- `scripts/doctor.py` 只读检测本机工具链可见性。
- 以上脚本**不构建 HAP，也不代表真机 VPN 或网络可用**。

## 仓库结构与文档导航

- `apps/harmony/`：HarmonyOS 7.0 正式应用工程（`entry`、`vpn`、`build.py`、`sbom.py`）
- `modules/`：跨端共享契约（`contract`）与凭据/配置存储（`profile-store`）
- `native/`：C++/N-API 桥接层、控制服务端与 `sing-box` 适配层
- `config/`：内核注册表、产品基线与 Go 依赖许可证审阅清单
- `spikes/`：M1 技术验证探针与内核构建编排脚本
- 文档入口：
  - [项目章程与范围](docs/project-charter.md) / [路线图](docs/roadmap.md) / [项目状态](docs/status.md)
  - [系统架构](docs/architecture.md) / [架构决策记录](docs/decisions/)
  - [开发流程](docs/workflow.md) / [验证与发布门禁](docs/testing.md)
  - [HarmonyOS 可行性](docs/research/platform-feasibility.md) / [内核可行性](docs/research/core-feasibility.md)
  - [贡献指南](CONTRIBUTING.md) / [安全策略](SECURITY.md)

## 许可证与致谢

- ProxyPane 以 [GNU 通用公共许可证第 3 版或任何更新版本](LICENSE)（`GPL-3.0-or-later`）开源发布。
- 全部第三方 Go 依赖均在 [config/license-review.json](config/license-review.json) 逐条核验，并在每次构建时通过 [apps/harmony/sbom.py](apps/harmony/sbom.py) 输出 SPDX 2.3 清单。
- 感谢 [SagerNet/sing-box](https://github.com/SagerNet/sing-box) 与 [openharmony-sig/ohos_golang_go](https://gitcode.com/openharmony-sig/ohos_golang_go) 提供的底层内核与工具链支持。
