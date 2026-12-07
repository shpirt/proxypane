# sing-box with_quic 构建验证

| 字段 | 内容 |
| --- | --- |
| 任务 | [M2-001 工程与编译隔离](../tasks/M2-001-project-baseline.md) |
| 问题 | 在固定 sing-box 与 OHOS Go 版本上启用 `with_quic`，验证内核构建、正式 HAP 打包和依赖许可 |
| 对象 | 基线 `ff670fb127e5f10bac10d6c1f618a5ce33c577eb`，加本次构建标签、固定产物摘要、许可证清单及配套文档改动；内核与工具链固定值见 [config/cores.json](../../config/cores.json) |
| 环境 | OHOS Go `go1.26.7`，`openharmony/arm64`，HarmonyOS API 26 Native SDK，clang `15.0.4`；HAP 为未签名 debug 构建 |

## 方法

```sh
python3 spikes/sing-box/build_box.py \
  --go-source <OHOS_GO_CLONE> --box-source <SING_BOX_CLONE> \
  --native-sdk <NATIVE_SDK_ROOT> --bootstrap-root <HOST_GO_GOROOT> \
  --work-dir <NEW_BUILD_DIRECTORY>
python3 apps/harmony/build.py --core sing-box \
  --core-artifacts <NEW_BUILD_DIRECTORY>/artifacts \
  --module-cache <NEW_BUILD_DIRECTORY>/gopath/pkg/mod
python3 -m unittest scripts.tests.test_build_app scripts.tests.test_sbom
python3 scripts/check.py
```

首次构建取得摘要后更新登记，再执行正式 HAP 构建；复现内核时可加 `--expect-sha256` 与登记值比较。构建目录保留源码导出、日志与 `manifest.json`，HAP 日志和受检差异保留于忽略目录。

## 观察

| 检查 | 结果 | 观察 |
| --- | --- | --- |
| 固定源码内核构建 | `PASS` | 工具链自举、模块下载及 `go mod verify`、c-shared、ABI、ELF AArch64、SONAME 与 Go build info 检查通过，标签含 `with_quic` |
| 正式 HAP 与 SBOM | `PASS` | 仅包含桥接、所选内核与 libc++；包内已剥离库与输入库可加载段一致；SBOM 76 项，新增 9 个模块的版本、模块摘要及许可证文件均与审阅清单匹配 |
| 旧产物反例 | `PASS` | 使用 v0.1.1 的无 QUIC 内核执行 `--check-only`，因固定摘要不符被拒绝 |
| 构建及 SBOM 测试 | `PASS` | 48 项测试通过 |
| 仓库检查 | `PASS` | 文档链接、格式与注册数据检查通过 |
| 独立复核 | `PASS` | 复核全部改动、四项产物摘要、包内库一致性及新增 9 项模块与许可证摘要，未发现阻断 |
| Hysteria2 平板连通性 | `PASS` | 后续签名安装、配置导入、VPN 连接及 HTTPS 节点测速通过，见下文 |

| 产物 | SHA-256 |
| --- | --- |
| `libppsingbox.so` | `5ebfb38ff870d28c1e70208df3cc441259ab1e0959a3d674e93457c103667acb` |
| `libppsingbox.h` | `bf7713046469d30d42385d25600da244463f20645d5671d7ba1eb768b5d6e3d7` |
| `entry-default-unsigned.hap` | `e48d74bc08a603c5541e6f0641cf983c388364c74429759f99164973c503fca9` |
| `proxypane-sing-box.spdx.json` | `a18f16ef296c07ca8a55b1c7da983e01b396f0f95d32aea3bc81d5306b0d21a4` |

新增依赖条目见 [license-review.json](../../config/license-review.json)。已逐一阅读根许可证；`quic-go/assets` 的品牌素材适用独立条款，源码没有引用或嵌入这些素材，本次库与 HAP 不包含这些素材。

## 结论与限制

- `with_quic` 已进入实际 OHOS 内核与 HAP，现有 ABI 不变。
- 已验证单台平板在局域网下的 Hysteria2 基础连通性；Hysteria、TUIC、QUIC/HTTP3 DNS、出口保护失败路径、网络切换及持续性能均为 `NOT RUN`。
- 本次没有发布 Release；本地构建产物与既有公开附件分别保留。

## 后续 Hysteria2 真机验证

同一内核在隔离副本中签名安装到平板，签名 HAP SHA-256 为 `2122f8ed61532d89f4a6f594595a2c394b30c8664429fbd328630c8704ca46b1`，包内内核与上述正式构建一致。测试服务端由同一固定 sing-box 源码编译为 macOS arm64 CLI，使用临时密码与客户端显式信任的测试证书。

通过应用正常文件导入入口添加独立配置，再选择配置、连接 VPN、执行节点组测速。设备 UI 树显示已连接及 `1499 ms`；服务端记录对应 Hysteria2 入站、DNS UDP 与 TCP 出站。结论为 `PASS`，证明实际 HTTPS 请求经 Hysteria2 完成往返。此数值是访问 `https://www.gstatic.com/generate_204` 的请求耗时，包含外网链路与 HTTPS 协商，不是局域网 QUIC RTT 或性能基线。

原始布局、服务端日志、配置及摘要保存在本地忽略目录；凭据、局域网地址、设备身份和未脱敏日志不入库。
