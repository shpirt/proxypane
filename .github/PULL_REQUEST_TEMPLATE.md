## 变更说明

- 说明本 PR 解决的问题、改动模块与设计取舍。

## 关联任务 / Issue

- Closes # / 关联任务：

## 验证记录

请只填写实际执行结果（`PASS` / `FAIL` / `NOT RUN`）：

- `python3 scripts/check.py`：
- `PP_CI_STRICT=1 python3 scripts/ci.py`：
- `python3 -B scripts/ark_lint.py`（ArkTS 或工程配置改动必填结果，其他改动注明跳过原因）：
- `git diff --check`：
- HarmonyOS 构建 / 真机验证（注明设备类型、场景或 `NOT RUN`）：
- 本次风险、必需验证及范围理由（含剩余阻塞，如有）：

## 合规与隐私自查

- [ ] 未包含订阅链接、节点凭据、真实服务器地址、签名证书、私钥或个人绝对路径
- [ ] 如变更了 Go 依赖，已同步更新 `config/license-review.json` 并通过许可证检查
- [ ] 已按 docs/workflow.md 的「验收与收尾」核对任务、证据、状态页与相关文档（如适用）
