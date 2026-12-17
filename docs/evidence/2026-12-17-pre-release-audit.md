# 发布前审核修复回归

范围为 `6570d15..90d650c`。业务代码截止 `a069b5c`，最后一次提交仅调整 L02 的菜单和原生弹窗等待。测试基线为 0.1.4，固定内核 sing-box v1.14.7。

## 分支复核

- 覆盖停止与回退重启竞争、拒绝授权后的重试取消、节点刷新合并、运行配置与当前选择不一致、损坏配置恢复、特殊名称和重复节点、界面与多语言、包清单及测试选择。
- 外审第 1 项未改。固定版本的 [OutboundManager](https://github.com/SagerNet/sing-box/blob/36c518d82febfc36a2ce65ab5557ab14948e9afa/adapter/outbound/manager.go#L38-L57) 在没有显式默认出口和普通 outbound 时使用默认直连。没有依据将首个 endpoint 设为默认出口。
- 复核补充了前台接管会话后未收到首条流量时的静默探活测试。恢复空闲后重新计时，进入后台或销毁时停止。
- 严格模式 `python3 scripts/ci.py --with-mutations` 首次会话变异 FAIL，去重后原匹配式失效。修正为仅移除代理过滤条件并保留去重，复测主机检查 13/13 PASS，配置变异 10/10、会话变异 37/37 PASS。
- `python3 apps/harmony/build.py debug --core sing-box` PASS，核对 SPDX 内应用版本和内核模块名及版本。

## API 26 模拟器

按 [UI 自动化任务](../tasks/M3-011-ui-automation.md) 使用工作区快照，依次执行手机 sm、平板 lg 和平板 md。用 `python3 tests/ui/build.py --fixture <场景>` 准备隔离包，按场景运行 `python3 tests/ui/run.py build/ui/packages/<场景> --target <模拟器地址> --width <宽度>`。除默认用例外另选 latency 的 V01 和 pages 的 V01Logs、V02。

手机和平板模拟器原有 0.1.5 隔离测试包，常规覆盖安装 FAIL。仅对已核验的调试测试包允许降级，重新通过预检和安装。平板首次拉取布局文件失败，重启模拟器后重测。

手机 L02 初次 FAIL，原生弹窗退场期间框架已报告空闲。重复开关菜单还会丢失点击。将原有菜单检查并入分享步骤，等待警告消失后断言结果。复测 L02 PASS。复制和导出都验证提示、取消及确认，副作用由隔离包内的测试回调记录。C01 检查关闭失败后的提示请求和列表状态。

### 结果与证据

按宽度和用例去重，共 38 项交互或采集 PASS，不含首尾 Home 检查。下表只列 PASS 的用例，手机 pages 第一批在 L02 失败后停止，随后单测受影响的 L02。两批之间只修改该用例。哈希列依次为应用包和测试包 SHA-256 前 12 位。

| 设备及场景 | 证据 ID | 包摘要 | 覆盖 |
| --- | --- | --- | --- |
| 手机 sm latency | run-xdfk9gxo | 34b4ceca8486 / 55509bcc670b | N01、N02、P01、H01、H02、N03、V01 |
| 手机 sm pages | run-nrtxi1v3、run-picah3at | e97f897560f3 / 81bc0267ab5d | N04、S01、A01、A01Capacity、A02、C01、L01Empty、L01Long、V01Logs、V02 |
| 手机 sm pages 复测 | run-eqps5hmn | 3b7fc595e273 / 5fb1e4935ba3 | L02 |
| 平板 lg latency | run-2knyx11m | 298fa0304e21 / 658a3bc5cf56 | 与手机 latency 相同 |
| 平板 lg pages | run-ps92xcm4 | 3b7fc595e273 / 5fb1e4935ba3 | 全部 9 项默认用例和 V01Logs、V02 |
| 平板 md medium | run-yogdkfvz | 42ca56e2703d / d781e40cab69 | C01、L02 |

V01 两端采样判定 PASS。V01Logs 和 V02 所在批次的运行器总结果保留 NOT RUN，截图复核单列如下。

- V01Logs 截图复核 PASS。手机 14 帧、平板 26 帧中，键盘开合时搜索框位置稳定，平板进程栏收起后恢复全宽。离散采样无法排除帧间短暂闪烁。
- V02 截图复核 PASS。手机 11 张、平板 10 张覆盖简中、繁中、英文及深浅色组合。英文大字号下手机首页两张信息卡纵向排列，滚动后可读，手动添加弹窗标题完整。旋转后保留分流选项，平板横屏弹窗居中。

## 验证限制

签名发布包、真机 VPN、实际系统剪贴板与文件保存均 NOT RUN。模拟器使用隔离数据，不能据此判断真实网络出口或系统 VPN 生命周期。
