# 配置存储设备实验记录

| 字段 | 内容 |
| --- | --- |
| 任务 | [M2-003](../tasks/M2-003-config-storage.md)；[ADR 0009](../decisions/0009-profile-storage-and-secrets.md) |
| 问题 | HarmonyOS 适配（HUKS 密钥加密密钥、cryptoFramework AES-256-GCM、fileIo 原子写）在设备上是否按 ADR 0009 工作：UI 封装的配置能否在 Extension 进程解封，篡改、密钥缺失、清除数据与卸载的结果 |
| 对象 | 源码 `9394fd1`；签名探针 HAP `041bcc9d…70c4`；合成 2 MiB 配置正文，不含凭据 |
| 环境 | 手机 SGT-AL00，商业 HarmonyOS `7.0.0.109(SP6C00E105R3P3)` / API 26，USB 连接；Extension 以空闲模式启动，不创建 VPN |
| 方法 | 探针按钮在 UI 进程封装与回读；`Idle probe` 启动 Extension，其 `onCreate` 经只读入口解封所请求的修订，以 hilog `VpnStore` 记录结果、长度与 FNV 摘要比对。清除数据用 `bm clean -d`，卸载后重装再查询密钥与目录 |

原始日志、脚本与 HAP 保存在 `private-evidence/2026-10-11-profile-store/`。

## 观察

| 步骤 | 实际观察 | 结果 |
| --- | --- | --- |
| UI 封装与回读 | 2 MiB 正文封装 22–50 ms，UI 回读 14–21 ms，内容一致（3 次） | `PASS` |
| Extension 解封 UI 封装的修订 | 内容一致，201 ms 与 212 ms（含 Extension 冷启动后首次加解密） | `PASS` |
| 篡改正文最后 1 字节 | Extension 返回 `integrity`（cryptoFramework 17630001），未输出明文 | `PASS` |
| 删除密钥加密密钥 | 密钥查询为不存在；Extension 返回 `key_unavailable`（HUKS 12000011） | `PASS` |
| 删除后再次封装 | UI 仅在缺失时生成新密钥；新修订可在 Extension 解封 | `PASS` |
| 清除应用数据 | 存储目录与请求文件被删除，**HUKS 密钥保留** | 已观察 |
| 卸载后重装 | 密钥、存储目录与请求文件均不存在 | `PASS` |
| 首次状态查询 | 安装后第一次点击未产生结果行（界面尚未就绪），不影响后续步骤 | 已观察 |

## 结论与限制

- 结论：ADR 0009 的信封加密在 API 26 手机上可用。UI 进程生成的 CE 级 HUKS 密钥可在 VPN Extension 进程使用。篡改与密钥缺失都以对应错误码失败，没有明文回退。2 MiB 配置在 Extension 中的解封约 0.2 s，计入启动预算。清除应用数据不删除 HUKS 密钥，但密文已随数据删除，残留密钥不能解密任何内容，之后的新配置继续使用该密钥。卸载同时删除密钥与数据。
- 本证据不证明：锁屏时运行中会话的行为（需要实际 VPN 会话）；平板与其它系统构建；签名证书变化后的密钥连续性（M5）；数 MB 以上配置；并发写入与断电下的原子性（只有主机故障测试）。
- 设计影响：ADR 0009 第 7 项补充“清除应用数据保留密钥但删除全部密文”；“密钥不可用”路径的失败证据成立。
