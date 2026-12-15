# M3-010 sing-box 配置派生与语义回归

- 状态：in_progress
- 负责人：应用维护者
- 依赖：[M3-003](M3-003-routing-dns.md)
- 关联：[配置派生与 Extension 组装](../architecture.md#配置派生与-extension-组装)

## 目标与范围

保留公开接口和固定内核版本。先建立合成配置变体回归，再分离平台限制、入站、DNS、出站图、路由计划与规则改写。全局出口选择须区分自动测速可能选中的成员与手动选择的出站。

## 验收

- [x] 拆分前后，原有派生与变体测试结果一致，突变检查仍覆盖原检查点。
- [x] 混合直连的自动测速组不会成为全局出口，规则模式仍保留原组。
- [x] 使用固定内核检查派生配置，分别记录离线校验和实际转发证据。
- [ ] 独立复核配置兼容性和出口语义。

## 证据

[现有回归](../../tests/session/derivation.test.cjs)覆盖入站接管、应用名单、文件路径、拨号限制、逻辑规则、显式模式及选择器循环。[配置变体](../../tests/session/profile_variants.test.cjs)使用保留地址，覆盖协议、传输、DNS 和路由组合。

### 2026-12-15 主机

- PASS，拆分前后 1,296 个输入与策略组合的派生输出一致。后续语义调整见 [ADR 0014](../decisions/0014-routing-mode-derivation.md)。
- PASS，固定内核 v1.14.7 对 28 个合成派生结果执行 `check`。其中 7 种协议分别覆盖规则、全局、直连，未与实际协议服务器握手。
- PASS，[本机回环](../../tests/session/route_loopback.cjs)用临时 HTTP 入站替换 TUN。验证三种启动模式、在线切换、反向端口条件、拒绝以及缓存直连的原组与全局选择器隔离。原有反向端口规则在全局下错误直连，修正后请求到达代理。
- PASS，严格主机检查 12/12，配置突变 10/10、会话突变 35/35 被拦截。HarmonyOS 未签名 HAP 和 SBOM 打包校验 PASS。

使用固定版本源码构建独立 CLI 后，在[主机验证环境](../testing.md)运行。未设置 `PP_SING_BOX_CHECK` 时，原生配置检查和回环项目为 NOT RUN。

```sh
# 在 sing-box v1.14.7 源码目录执行
GOWORK=off go build -buildvcs=false -mod=readonly -tags with_clash_api,with_gvisor,with_quic,with_utls \
  -ldflags '-X github.com/sagernet/sing-box/constant.Version=1.14.7' -o /tmp/pp-sing-box ./cmd/sing-box
# 在本仓库执行
PP_SING_BOX_CHECK=/tmp/pp-sing-box PP_CI_STRICT=1 python3 scripts/ci.py --with-mutations
```

### 2026-12-15 平板

- PASS，HarmonyOS 调试包临时探针通过 Native bridge 的 `checkConfig` 检查相同的 28 份配置。
- PASS，首页连接后在同一 VPN 进程读回规则、直连、全局、规则。全局弹出选择器时保持原模式，选择候选后生效。测试完成后断开。
- FAIL，首次直接请求同网段测试服务时，全局期间仍只观察到直连。该轮未记录 TUN 入站，不能据此判定系统选路或内核选路。局域网覆盖仍待专项复核。
- PASS，改用保留测试地址并确认内核收到请求。临时探针只接管调试包，通过内核接口定时切换，独立记录设备响应和服务端命中。规则模式按地址改写到直连测试端 4 次，全局模式到测试 HTTP 代理 6 次。切回直连后无地址改写，保留地址按预期不可达，未再命中代理。此轮与首页交互验证分开执行。
- NOT RUN，手机、外部节点、真实订阅全量变体及 UDP/IPv6 端到端转发。临时探针未写入发布代码。
- FAIL，同一会话交替访问保留测试地址和同网段服务。额外为局域网目标端口设置顶层 reject。全局期间保留地址 5 次命中代理，每次间隔的同网段请求仍抵达服务端。内核日志多次检出保留地址，未检出局域网目标地址与端口组合。该证据提示流量可能未进入 TUN，尚需单独核对平台路由和分应用接管范围，不能泛化到所有设备。
- 已恢复同一代码版本的普通调试包并确认 VPN 未连接，临时监听已关闭。私有证据目录为 `private-evidence/2026-12-15-m3-010`。
