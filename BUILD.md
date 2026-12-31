# 构建与签名

下文命令与本文件所在提交的构建脚本配套。构建其他版本时，请先检出对应的 Git 标签或提交，再按该版本的 README 和脚本 `--help` 确认命令及缓存路径。

首次构建请按以下顺序操作。已有匹配内核和工程依赖时，可直接[打包调试](#调试与-sbom)。

1. [准备开发环境](#环境与工程依赖)，检出目标版本。
2. 选择一种方式获取内核。构建发布版本时可[复用预编译内核](#复用预编译内核)。没有匹配的产物时，请[从源码构建](#从零源码构建)。
3. [登记内核并同步工程依赖](#登记与检查内核)，然后[打包调试](#调试与-sbom)或[本地签名装机](#本地签名装机)。

## 环境与工程依赖

- 用 Git 克隆 [ProxyPane](https://github.com/shpirt/proxypane) 并检出目标提交。以下命令从仓库根目录执行。`debug`、`candidate` 和 UI 构建都要解析 `HEAD`，GitHub 的源码压缩包缺少 Git 历史。
- 在支持 `fcntl` 的系统上准备 Python 3.10+、Git 和 `tar`。安装 DevEco Studio、HarmonyOS 7.0 / API 26 SDK 与 Native SDK，确保 `PATH` 中有 `devecocli`。主机测试所用的 Node.js 等工具见[贡献指南](CONTRIBUTING.md#提交前必须运行的检查)。
- 确认设备为 HarmonyOS 7.0 及以上的 `arm64-v8a` 手机或平板。只构建未签名 HAP 时无需连接设备。

## 复用预编译内核

从同一次 [GitHub Release](https://github.com/shpirt/proxypane/releases) 下载 `libppsingbox.so`、`libppsingbox.h`，按该版本的 `SHA256SUMS.txt` 核对文件。将 `CORE_ARTIFACTS` 设为包含这两个文件的目录，继续[登记与检查内核](#登记与检查内核)。

发布版本可能落后于工作区。即使 sing-box 版本相同，适配层变化也可能改变库的摘要。若 ABI 或摘要与当前[内核清单](config/cores.json)不符，请换用匹配的产物或从源码重建。

## 从零源码构建

首次重建需要 Bash、主机 C 编译器和主机 Go 1.24.6+。主机 Go 用于引导 OHOS Go 工具链，实际为 `openharmony/arm64` 交叉编译的是固定的 OHOS Go 和 Native SDK 中的 Clang。

分别用 `git clone` 取得下表中的仓库，将变量设为对应的本地目录。固定提交取自[内核清单](config/cores.json)中 `id` 为 `sing-box` 的条目。确认克隆包含这些提交和文件对象，[构建器](native/cores/sing-box/build_box.py)会按提交导出源码并应用补丁。

| 变量 | 上游仓库 | 固定提交字段 |
| --- | --- | --- |
| `SING_BOX_CLONE` | [SagerNet/sing-box](https://github.com/SagerNet/sing-box.git) | `revision` |
| `OHOS_GO_CLONE` | [openharmony-sig/ohos_golang_go](https://gitcode.com/openharmony-sig/ohos_golang_go.git) | `build.toolchain.ohosGoCommit` |

将 `NATIVE_SDK_ROOT` 设为包含 `llvm/` 和 `sysroot/` 的 Native SDK 目录。`NEW_BUILD_WORK_DIR` 使用尚不存在的路径，放在两个上游仓库、适配层、SDK、工具链和缓存目录之外，留给脚本创建。

```sh
PINNED_SHA256=$(python3 -c '
import json
cores = json.load(open("config/cores.json"))["cores"]
print(next(c for c in cores if c["id"] == "sing-box")["build"]["artifactSha256"])')
HOST_GO_GOROOT=$(go env GOROOT)
python3 native/cores/sing-box/build_box.py \
  --go-source "${OHOS_GO_CLONE:?}" \
  --box-source "${SING_BOX_CLONE:?}" \
  --native-sdk "${NATIVE_SDK_ROOT:?}" \
  --bootstrap-root "${HOST_GO_GOROOT:?}" \
  --work-dir "${NEW_BUILD_WORK_DIR:?}" \
  --expect-sha256 "${PINNED_SHA256:?}"
```

成功后设置 `CORE_ARTIFACTS="$NEW_BUILD_WORK_DIR/artifacts"`。默认复用本机 Go 模块缓存和已编译的 OHOS Go 工具链。离线构建、预演和独立冷构建见[内核构建与校验](native/cores/sing-box/README.md#构建与校验)。

## 登记与检查内核

```sh
python3 apps/harmony/build.py prepare --core sing-box --core-artifacts "${CORE_ARTIFACTS:?}"
```

[`prepare`](apps/harmony/build.py) 校验库和头文件，将固定产物保存到 `build/cores/` 并为工程生成 `apps/harmony/.core-inputs/`。仅需核对已登记的库和头文件时，运行 `python3 apps/harmony/build.py --core sing-box --check-only`。这两步均无需 Go 模块缓存。

登记后用 DevEco Studio 打开 [apps/harmony/](apps/harmony/) 并同步工程依赖。候选包和 [UI 测试包](tests/ui/README.md)会复制工程下的 `oh_modules/`、`entry/oh_modules/` 和 `vpn/oh_modules/`。目录缺失时先重新同步。

## 调试与 SBOM

生成 SBOM 需要内核使用的 Go 模块及其许可原文，复用预编译库时也一样。打包不会下载缺少的 Go 模块，发布附件中的 SPDX 清单也不能替代本地缓存。缺少依赖时，可用固定的 sing-box 源码和 [`--prepare-dev`](native/cores/sing-box/README.md#开发-go-适配层) 准备模块缓存，无需交叉编译。

`debug`、`candidate` 和单独运行的 [`sbom.py`](apps/harmony/sbom.py) 默认从 `go env GOMODCACHE` 查找依赖。使用独立缓存或主机没有 Go 时，在命令后追加 `--module-cache <目录>`。

```sh
python3 apps/harmony/build.py debug --core sing-box
```

成功后在 `build/debug/` 核对未签名的 `entry-default-unsigned.hap`、`proxypane-sing-box.spdx.json` 和 `manifest.json`。打包脚本根据包内实际内核生成 SPDX 2.3 清单，核对模块摘要和[依赖许可审阅记录](config/license-review.json)。构建失败时目录中可能仍有旧包，请勿安装。

验收已提交的 `HEAD` 时，按[构建复用与清理](docs/workflow.md#构建复用与清理)选择 `candidate` 模式和渠道，产物位于 `build/candidate/`。

## 本地签名装机

在 DevEco Studio 的 `apps/harmony/` 工程中配置自己的调试证书和包含目标设备的调试 Profile，选择手机或平板运行。更改包名后系统会将其视为另一个应用。请勿提交本地签名配置、证书、Profile、私钥或密码。真机验收按[开发证据矩阵](docs/testing.md#开发证据矩阵)记录实际安装包和验证结果。
