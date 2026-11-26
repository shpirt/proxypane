# 配置存储密钥 ID 平板复验记录

| 字段 | 内容 |
| --- | --- |
| 任务 | [M2-003](../tasks/M2-003-config-storage.md)（复核修正后的密钥 ID 与错误分类）；[ADR 0009](../decisions/0009-profile-storage-and-secrets.md) |
| 问题 | 文件头 v2 记录封装时的密钥 ID 后，UI 封装、Extension 解封、篡改、删除密钥与重新封装在设备上是否按 ADR 0009 第 3、9 项工作 |
| 对象 | 分支 `m2-003-review-fixes` 的存储源码（经 `build_probe.py` 复制进探针）；签名探针 HAP `0893d557…`；合成 2 MiB 正文，不含凭据 |
| 环境 | 平板 WEB-W00，商业 HarmonyOS `7.0.0.109(SP6C00E105R5P4)` / API 26，无线调试；Extension 以空闲模式启动，不创建 VPN |
| 方法 | 与[首轮设备实验](2026-10-12-profile-store.md)相同的脚本：UI 封装与回读，Extension `onCreate` 经只读入口解封并以 hilog `VpnStore` 记录；篡改正文最后 1 字节；删除密钥加密密钥；重新封装；清除应用数据；卸载后重装 |

原始日志、脚本与 HAP 保存在 `private-evidence/2026-10-13-store-key-id/`。

## 观察

| 步骤 | 实际观察 | 结果 |
| --- | --- | --- |
| UI 封装与回读 | 封装 50–81 ms，回读 20–27 ms，内容一致（4 次） | `PASS` |
| Extension 解封 | 内容一致，220 ms 与 229 ms | `PASS` |
| 篡改正文 | `integrity`（cryptoFramework 17630001） | `PASS` |
| 删除密钥后解封 | `key_unavailable`，由密钥 ID 判定（13 ms，未调用密钥库解封） | `PASS` |
| 删除后重新封装 | 生成新密钥与新 ID，新修订可在 Extension 解封 | `PASS` |
| 清除应用数据 | 存储目录与请求文件删除，密钥保留 | 已观察，与手机一致 |
| 卸载后重装 | 密钥、存储目录与请求文件均不存在 | `PASS` |

## 结论与限制

- 结论：文件头 v2 的密钥 ID 机制在平板上按设计工作：确定性的密钥丢失以 `key_unavailable` 判定，无需解释密钥库错误码；篡改仍为 `integrity`。
- 本证据不证明：密钥库暂时故障时的 `keystore_error` 路径（无法在设备上注入）；新密钥生成后按引用读取旧修订（主机测试覆盖）；`generateKeyItem` 对已有别名的覆盖行为。
- 设计影响：无。
