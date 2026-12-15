# T24 导入后主进程阻塞量测（2026-10-23）

- 数字 exit 0：`../20261022-T组开发/t24-measure.exit`；执行脚本 `test/v69-t24-import-measure.js`，仅用于取证，不进入产品或日常门。
- 输入为 N1 停用存档的数据库副本，主库及 WAL 一起复制到新 scratch；原存档与当前活动 userData 均未写入。原批次4已经导入，故在 scratch 的 CSV 副本末尾增加一个空行以产生新文件指纹；所有单元格不变。3478 点被同键重复保护识别，新增点0。
- 真正走 historian:previewFile / confirmOperatorMappings / importFile 的 IPC，再走真实 nudge/runOnce；仅在隔离探针里启用 engine gateOverride。未放宽正式训练准入，最终 TRAIN 被数据等级 D 拦下。
- 导入 IPC 293.377 ms；10 ms 事件循环采样的最长延迟 **194918.3844 ms**。这是带 CPU profiler 且执行其他专项时的本机诊断值，不等于原现场30–45秒，也不是性能验收值。超过1秒的阻塞事实已成立。
- 热路径：`MlEngineOrchestrator.newCycle → historianImportService.pairLabelsWithFeatures → resolveImportDataGroup → readReceiptContribution → read → readPage → readPageSnapshot → readFact`；出现大量同步 SQLite/贡献事实读及 wall-time 解析。导入写事务本身并非此次最长阻塞所在。完整栈含两次配对预览/提交，见 hot-stacks.json；尚不能把每个匿名原生帧单独归因为 SQL 或 JS。
- 原始 CPU profile `import.cpuprofile`、计数和耗时 `measurement.json`、聚合栈 `hot-stacks.json` 可复核。这是授权前首次量测结论，当时未先修改数据引擎产品代码；负责人随后已明确扩入本批，修复与真实反例见下节。
- 授权前的首次量测阶段没有产品修复，当时回退反例不适用；扩展授权后的修复已追加真实红绿与内容一致性证据，见下节。


## 负责人扩展授权后的修复

2026-10-23 负责人明确选择「本批扩展处理同步配对阻塞」。同一窗口的导入数据组在每轮配对内只解析一次（此前每条化验标签重扫整份回执），并复用原授权读服务以100点分页；读取约16ms即让出事件循环，不在事务内 await。每次让出后及提交前检查 total_changes / data_version，有并发写入就拒绝混合旧证据并要求重试，原训练写事务和质量准入保持原口径。

修复量测：导入310.291ms，最长事件循环延迟246.654ms；1239条可配对、21条未配对、360条已配对，训练仍被D级准入挡下。见 fixed/measurement.json。恢复旧行为的真实量测最长阻塞173091.161ms，数字exit1并命中 T24_MAIN_PROCESS_RESPONSIVE_UNDER_ONE_SECOND；fixed数字exit0。两份完整配对内容 SHA-256 均为 7d00602e452056d3b24cd5e9309847574a2e4cbd883b9314769fd5a816fc89c6，comparison.json 的 identical 为 true。并发写保护专项覆盖本连接/第二连接写入拒绝、事务中禁止让出与只读正常让出，数字exit0。上述性能仅代表本机隔离N1副本，不外推现场容量。

## 专项及反例索引

实现文件：pairing-read-budget.ts、import-data-group-service.ts、historian-import-service.ts。各专项文件与真实命名断言见以下日志。

- 恢复后专项 `green-t24-consistency.log`（原始日志未随此快照入库；[退出码回执](green-t24-consistency.exit)），数字exit0。

负责人已扩展授权修复同步配对；原始量测、固定版本与恢复旧行为的真实量测和完整内容哈希比较见本目录。只读分片不能跨并发写入拼证据，不能在事务里让出。

每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
