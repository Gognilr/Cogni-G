# T2 调用恢复（2026-10-23）

## 专项及反例索引

实现文件：bootstrap.ts、calling-model-watchdog.ts、ipc/task.ts、page-task-center.js。各专项文件与真实命名断言见以下日志。

- 恢复后专项 `green-t2.log`（原始日志未随此快照入库；[退出码回执](green-t2.exit)），数字exit0。
- 回退 `red-t2-startup.log`（原始日志未随此快照入库；[退出码回执](red-t2-startup.exit)），数字exit1；必须命中：`FAIL T2_`。
- 回退 `red-t2-periodic.log`（原始日志未随此快照入库；[退出码回执](red-t2-periodic.exit)），数字exit1；必须命中：`FAIL T2_`。



每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
