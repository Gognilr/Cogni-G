# T9 分析方式与取消（2026-10-23）

## 专项及反例索引

实现文件：task-readiness.js、model-queue.ts、ipc/model.ts、task-state-machine.ts、human-labels.js及英文词典。各专项文件与真实命名断言见以下日志。

- 恢复后专项 `green-t9-t10.log`（原始日志未随此快照入库；[退出码回执](green-t9-t10.exit)），数字exit0。
- 恢复后专项 `green-t9-choice.log`（原始日志未随此快照入库；[退出码回执](green-t9-choice.exit)），数字exit0。
- 回退 `red-t9.log`（原始日志未随此快照入库；[退出码回执](red-t9.exit)），数字exit1；必须命中：`FAIL T9_CANCEL_PREVIEW_READY_WITHOUT_FAILURE_AUDIT`。
- 回退 `red-t9choice.log`（原始日志未随此快照入库；[退出码回执](red-t9choice.exit)），数字exit1；必须命中：`T9_SINGLE_CLOUD_WITH_OFFLINE_LICENSE_ALWAYS_SHOWS_METHOD_CHOICE`。



每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
