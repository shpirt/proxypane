# M4-001 F · mihomo 分组选择与配置替换

[任务](../tasks/M4-001-dual-core-feasibility.md) · 基线 `fb3b1c2` 加 [control.go.fixture](../../spikes/dual-core/validation/control.go.fixture)、build.sh 和 Index.ets 变更。要验证分组选择能否回读，以及替换配置后旧对象能否代表新选择。

沿用 [E 的 mihomo v1.19.35 和 OHOS Go 1.26.7 固定提交](2026-12-18-mihomo-offline.md)。Darwin arm64 主机、WEB-W00 平板 HarmonyOS 7.0.0.111(SP12C00E111R5P4) API 26。通过无线调试安装无权限、无扩展的独立调试包。[复现步骤](../../spikes/dual-core/README.md#f--mihomo-最小控制能力)。只用内联配置和回环地址，不调用 ApplyConfig，不创建 VPN。

- 设备库重建前后 SHA-256 均为 `51315748af4241a54dc08dd0549c93f22a1bcfc8d78bd98ac4cfbce3e066008d`。包内 ELF 加载内容校验 PASS。
- 签名 HAP SHA-256 为 `8c85af2f3098304ef20b4a8a6ee0fa71efd66437f32bbb764ad7fe0ada095fde`。
- 主机 PASS。平板本地时间 10:13:47 启动、强停后 10:14:12 再启动，两个不同 PID 的 PPValidate 均输出同一结果。

```text
control PASS members=Alpha,Beta nested=Pick switch=Beta invalid=retained modes=global,direct,rule candidate=retained reset=DIRECT,Alpha stale=isolated replay=Beta
```

| 步骤 | 观察 | 结果 |
| --- | --- | --- |
| 枚举和选择 | Pick 的成员依次为 Alpha、Beta。Alpha 不可选子项。Route 选 Pick 后，切换到 Beta，Now 与 Unwrap 逐层一致 | PASS |
| 无效选择 | Pick 拒绝非成员 DIRECT 和不存在的 Missing，仍选 Beta | PASS |
| 模式切换 | GLOBAL 选 Route 后，Global、Direct、Rule 均可回读，选择链保留 | PASS |
| 候选解析 | 错误规则引用被拒，正确配置可重新解析，两次均保留原选择链 | PASS |
| 替换与重放 | UpdateProxies 换入新对象后 Route 回到 DIRECT、Pick 回到 Alpha。旧 Route 两次 Set 均返回成功，旧对象最终读回 Pick，新 Route 仍为 DIRECT。重新取分组并逐层选择后读回 Beta | PASS |

## 结论与限制

切换成功应以当前配置中的分组和实际选择链回读为准。替换后须重新获取对象，需要保留用户选择时应校验成员仍有效再重放。这里观察的是内存对象，不能推断完整配置应用、缓存恢复或实际流量出口。此例也不能推翻 E 对解析副作用的观察。

手机、实际转发、并发替换、跨进程同步及正式应用集成均为 NOT RUN。
