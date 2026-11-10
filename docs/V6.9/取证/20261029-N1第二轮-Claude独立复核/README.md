# N1 第二轮 T1–T25 · Claude 独立复核收据（2026-10-29）

> 复核人：Claude Opus 5.5（非实现者）。对象：[修复方案](../../N1第二轮发现-修复方案-20261022.md) 与 [T 组实施收据](../20261022-T组开发/README.md)。
> 范围：源码逐项阅读（重点 🔴 项 T1/T2/T3/T4/T6/T7/T8 与 T24 并发保护）、29 条回退反例本机独立复跑、正式包调试开关实测。
> 不在范围：新机器 NSIS 安装与 T25 清单实走、真实许可、真实云模型、完整 `npm run verify` 重跑（采信其落盘 exit 0，见下）。

## 结论

| 结论 | 项 |
|---|---|
| **不通过（须返工）** | **T7**：正式主程序与网关均可用单横线 / 斜杠前缀的调试开关绕过，见 F1 |
| **有条件通过（须补修一处）** | **T2**：周期巡检会把仍在进行中的调用误回拨，见 F2 |
| 通过，附测试缺口 | T1（F3、F4）、T8（F5）、T3（F6） |
| 通过 | T4、T5、T6、T9–T25 的源码与反例（T19 截图、T24 性能数字、T25 实走未复核，见「未测」） |

## 证据基线

- 实施方完整门：`verify-closure.exit`=0（2026-10-28 18:47，6.5 MB 日志，末尾各专项通过行可 grep）；`ui-closure.exit`=0（2026-10-26）。之后改动的只有构建产物 `v6-renderer.js(.map)` 和取证索引脚本 `scripts/v69-n1-evidence-index.cjs`，不影响结论。
- 29 条回退反例本机独立复跑：用 harness 的副本把输出改到 scratch，未覆盖实施方收据。**29/29 按预期转红，harness exit 0**，见 [summary.json](回退反例复跑/summary.json)、[输出](回退反例复跑/mutations.out)。红的位置逐条看过：T3 两条红在 `T3_GOAL_TEXT_RESTORED`、`T3_EXPERIENCE_DRAFT_ZERO_ALIASES`；T9/T10 各红在本项断言，另一项保持绿；T21 主红在 `T21_PREFILLED_COLUMNS_DISTINGUISHED`（同一文件里的 ⑤ 两条是共享夹具状态带出来的连带红）。

## 发现

### F1 🔴 T7 调试开关守卫可绕过（已实测）

- **根因**：`src/main/packaged-debug-policy.ts` 与网关同名文件里的正则写死 `^--`。Windows 上 Chromium 的命令行解析把 `--`、`-`、`/` 三种前缀都当开关。
- **实测**（正式包 `release/V6.9-20261026-N1-T-group-complete/win-unpacked/CogniG.exe` 与 `release/CdpGateway-V6.9-20261023-N1-T-group/win-unpacked/工智策·外发网关.exe`，每次用隔离 userData，探针见 [t7-prefix-probe.cjs](t7-prefix-probe.cjs)）：

| 程序 | 参数 | 进程 | 端口 | `/json/list` |
|---|---|---|---|---|
| 主程序 | `-remote-debugging-port=9341` | 正常运行 | **监听** | 暴露 `type: page` 目标 |
| 主程序 | `/remote-debugging-port=9343` | 正常运行 | **监听** | 暴露「工智策 - 离线质量预测…」页面 |
| 网关 | `-remote-debugging-port=9344` | 正常运行 | **监听** | 暴露「工智策 · 外发网关」页面 |
| 主程序（对照） | `--remote-debugging-port=9345` | 弹窗等待 | 不监听 | — |

  也就是说，R45 要关掉的「本机任何程序附着渲染层、以已登录用户身份调用 `window.api`」这条路仍然开着。fuse 只管 Node 的 inspect，管不到 Chromium 的 remote-debugging。
- **为什么门没抓住**：`p0d-electron-policy` 和打包态探针都只测了 `--` 写法；回退反例只证明「去掉检查会红」，没证明「检查覆盖了所有写法」。
- **修法建议**：判定改用 Chromium 自己的解析结果：`app.commandLine.hasSwitch('remote-debugging-port' | 'remote-debugging-pipe' | 'inspect' | …)`，它对三种前缀和大小写一视同仁。保留 argv 正则作为纵深时，前缀要写成 `^(?:--|-|/)`。专项和打包态探针各补 `-` 与 `/` 两种写法的反例，主程序和网关都要补。

### F2 🟠 T2 周期巡检会回拨仍在进行中的调用（读码推断，未实跑）

- `calling-model-watchdog.ts` 的运行时巡检只按 `updated_at < now − max(超时+60s, 10min)` 判卡死，没有排除本进程模型队列里正在处理或排队的任务；调用过程中也没有任何地方刷新 `updated_at`。
- 会触发的真实场景：
  1. `mqEnqueue` 入队时就把任务推进到 `calling_model`。C2 完整外发预览等操作者确认期间任务一直是这个状态，而审批有效期是 60 分钟（`expires_minutes: 60`）。操作者看预览超过 10 分钟，任务就被回拨为 `analysis_failed`，审计改成 `timeout`。
  2. 排在一次长调用（推理模型、两段式、退避重试加截断重试）后面的任务，等待超过 10 分钟也会被回拨。
  调用最终完成时 `finalizeModelCall('succeeded')` 撞上状态冲突，结果和状态就对不上了。
- **修法建议**：巡检排除 `mqGetStatus()` 里的 processing 和 waiting 任务（启动孤儿回拨不受影响，判据照旧用进程启动时刻）。专项补一条：任务在队列中、`updated_at` 已过阈值，推进假时钟后不得回拨。

### F3 🟡 T1 专项绕开了服务接线，反例改的是测试夹具

- `test/v69-t1-truncation.js` 直接调辅助函数，审计行也是测试自己写进去的；`--restore-success` 改的是测试里的 `detail` 对象，不是产品代码。所以删掉 `external-model-call-service.ts` 第 2431 行附近的 `...completionAuditDetail(...)`，专项照样绿。这属于「夹具没逼出的路径」。
- 需要补：用本地 http 桩走一次真实的 `callExternalModel`（或至少走写审计的那段），再把反例落在服务代码上。

### F4 🟡 T1「部分成功」只存在 audit_logs 里

- `external_call_audits.call_status` 仍然是 `success`。截断标记只写进 `MODEL_CALL_SUCCEEDED` 的 detail_json，决策页提示也从审计日志读。审计归档会从主库删掉 90 天前的行，到那时提示会消失（同类教训：状态存审计表 90 天后消失）。方案原文允许用 detail_json，所以不算违约。但任务结果本身没有持久化截断标记，方案里写的「任务结果带截断标记」只落实了一半。建议标记随建议或任务结果一起存进不归档的表。

### F5 🟡 T8 接线正确，专项停在类级别

- 读码确认：`gateway:send` 和 `gateway:sendMulti` 都先 `consume` 一次性令牌（绑定窗口、指纹、逐模型哈希、10 分钟有效），`callOpenAICompatible` 用 `sendConfirmedBody` 按实际上线的字节复验。设计符合 R46。
- 缺口：专项里的 `dispatch` 是测试自己模拟的接线，`--restore-auto-send` 换掉的是测试里的 guard。改 `index.ts`（比如漏调 `consumeGatewayApproval`）专项不会红。另外 `approvedBodySha256 || bodySha256(body)` 缺省时退化成自哈希；目前只有测试连接走这条路，而且不带业务内容。以后新增调用点时这里会默认放行，建议改成缺省即拒发，测试连接单独显式放行。

### F6 🟡 T3 物料代号按实时全局表重算

- `legacyMaterialAliases()` 每次从 `task_raw_materials`（按任务）加 `cp_graph_product_defs WHERE is_active=1`（全局，不分工艺）实时排序编号，外发和还原各算一次，映射本身不落库。在线路径在同一次调用里还原，没有问题。离线路径从导出 .cdp 到导入 .cdpr 之间，只要新增或停用了任何一个产品定义，`MAT_n` 就会还原成另一个真实名称。而且还原结果是合法名称，`assertNoOutboundAliases` 拦不住，错误会静默进入经验库。建议在外发时把 `MAT_n` 映射随任务的出境身份映射一起持久化，还原只读持久化的那份。

### 其他观察（不阻断）

- T24：`PairingReadBudget` 用 `total_changes()` 加 `data_version` 双判据，让出前检查 `inTransaction`，提交前 `assertCurrent()`，设计成立。`PAIRING_SOURCE_CHANGED_RETRY` 全仓没有自动重试，数据引擎后台遇到并发写入时这一轮会直接放弃，下次触发才会再配。
- 工作区约 40 个源文件行尾被整体换过（CRLF↔LF，`git diff` 有提示）。负责人提交时 diff 会被行尾噪声放大，建议提交前统一。

## 未测

- 按 [第二轮装机清单](../../新机器装机测试清单-第二轮-20261022.md) 用最终安装器实走（需要新机器、真实许可）。
- T19 亮 / 暗截图人工检查、T24 性能数字复测、完整 `npm run verify` 与 `test:ui` 重跑。
- F2 只读码推断，没有造现场复现。
