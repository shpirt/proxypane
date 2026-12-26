# sing-box Native 产物可复现构建证据

## 对象与范围

| 字段 | 内容 |
| --- | --- |
| 证据 / 任务 | `2026-10-08-repro-build` / [M1-002](../tasks/M1-002-native-core-spike.md)（验收“可从记录的源码与工具链重复产生可装机 Native 产物”） |
| 时间 / 执行角色 | 2026-10-08，Asia/Shanghai；内核验证执行者 |
| 构建主机 | macOS（darwin/arm64）；bootstrap Go `go1.27.1`（原工具链构建时为 `go1.26.5`，已不在本机）；Native SDK `26.0.0.105`，OHOS clang 15.0.4 |
| 输入 | OHOS Go `957d11845bd3facef7ac2a1334bf77c40745ca4a`（`go1.26.7`）；sing-box `v1.14.0-beta.17` / `c82b9b8dc92e1495968a1e0835644e4ad6fc303b`，无源码补丁；包装 [`box_session.go.fixture`](https://github.com/shpirt/proxypane/blob/0094c2ffe45b37560243cf3fc768b575ba0c1e27/spikes/sing-box/box_session.go.fixture)；模块由固定 `go.sum` 与公共校验库验证，`go mod verify` 通过 |
| 脚本 | [`spikes/sing-box/build_box.py`](https://github.com/shpirt/proxypane/blob/0094c2ffe45b37560243cf3fc768b575ba0c1e27/spikes/sing-box/build_box.py)：每次在新目录从两个固定提交导出源码，`make.bash` 构建工具链，再以固定 tags `with_clash_api,with_gvisor,with_utls` 与固定 ldflags 构建 `c-shared`；检查头文件 ABI、ELF、SONAME 与 build info，写出含源码/包装/产物 SHA-256 的 `manifest.json` |
| 设备 | 真机平板 WEB-W00，商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)`，API26，Wi-Fi |

| 对象 | SHA-256 |
| --- | --- |
| OHOS Go 源码导出 `go-source.tar` | `1f0ba5cca045d9c44ccd07fc2ed23daaa61a0815f4690e362521efa6fb035788` |
| sing-box 源码导出 `box-source.tar` | `9fb36920086e4222e3662cffbf0406aab4330918afd34c74a482690352fe5d8d` |
| 包装 `box_session.go.fixture` | `a256cf21374a3191bed9ce8585da8e777f098bcefab156ac26ad952f88fe5006` |
| 生成头文件 `libppsingbox.h`（三次构建相同，与原产物相同） | `51ab1d9499495abc3cf1ca26f809e18768ba7ea0b843e2ec61317536558335ad` |
| 新定版 `libppsingbox.so`（`-buildid=`，构建 2 与 3） | 57400984 / `d128cca5ea5e857085bb165fa169cae1f67cb9362f64a37502fbec7421e8c66b` |
| 冒烟安装 `entry-default-signed.hap` | 43438473 / `d170279b581508a4f721884210b4f37514dfac964c518a5f2390e1b0674b9ed1` |
| 对应 unsigned HAP | 43022914 / `cdaedc5ffdc3a2c729919f1327b022cf191fb8e246d08235bb74e8dfcf9d28cb` |
| 可恢复源码 `source.tar` | `ee2872f16f608feaf5250d291da3a57a83ede6ff3cf26412c9c25119750a3a9a` |

三次构建的 manifest 与日志、冒烟 hilog 与 HAP 的验收记录 ID 为 `2026-10-08-repro-build`。

## 实际观察

| 检查 | 实际观察 | 结果 |
| --- | --- | --- |
| 工具链重建 | 以不同 bootstrap 版本、不同目录重建的 `go`、`compile`、`link` 与 2026-09 构建的工具链逐字节相同 | `PASS` |
| 重建既有产物（构建 1，原 ldflags） | 与已上机产物 `57ad86dd…5779e6` 大小相同、build info 相同；59 个不同字节全部位于 `.note.go.buildid` 与 `.note.gnu.build-id`，两节清零后 SHA-256 一致（`a2137256…ee2623`） | `PASS`（除构建标识外逐字节一致） |
| 差异来源 | 默认 Go 构建标识对构建输入取散列，其中包括位于工作目录的 `CC` 包装路径；链接器再由它派生 GNU build-id。上游发布构建同样使用 `-buildid=`（[build_shared/flags.go](https://github.com/SagerNet/sing-box/blob/c82b9b8dc92e1495968a1e0835644e4ad6fc303b/cmd/internal/build_shared/flags.go#L11)） | 已定位 |
| 新定版（构建 2、3，加 `-buildid=`） | 两个不同工作目录、并行独立构建得到相同 `d128cca5…e8c66b` | `PASS`：逐字节可复现 |
| 输入校验 | 非法 `--expect-sha256`、已存在的工作目录、缺少固定提交的 clone、位于输入树内的工作目录均在创建任何目录前被拒绝 | `PASS` |
| 新定版设备冒烟 | 每个会话前清空应用数据。VLESS 与 Shadowsocks 两个会话中，应用 HTTP 经代理与直连均 `301`，UDP DNS 经直连与代理均收到 id 一致、rcode 0 的响应；保护请求全部 resolve；正常停止后无 `vpn-tun`、无 Extension 进程；崩溃报告无新增 | `PASS` |

Shadowsocks 会话的 UDP DNS 经代理本次收到响应，与 [DNS/UDP 证据](2026-09-30-dns-udp.md) 中该节点无响应不同；节点配置未改，原因未调查，不据此修改该证据关于 obfs 节点 UDP 能力的结论。

## 结论与限制

- 总体结论：**`PASS`**——从固定提交、固定包装与固定构建参数，可在新目录重复产生可装机的 `libppsingbox.so`。既有已上机产物除两个构建标识节外逐字节重现；加入 `-buildid=` 后的新定版在不同目录逐字节一致，且已在平板完成冒烟。后续探针以 `d128cca5…e8c66b` 为当前 sing-box 产物。
- 本证据不证明：其他主机系统（Linux/x86_64）或其他 Native SDK 版本下的一致性；HAP 打包与签名的可复现性（HAP 内的库由构建工具剥离，签名含时间与证书）；依赖许可清单与 SBOM；OHOS Go 移植的维护主体与未修复问题；正式 [内核清单](../../config/cores.json) 的构建锁（按[架构](../architecture.md)在正式接入时固定）。
