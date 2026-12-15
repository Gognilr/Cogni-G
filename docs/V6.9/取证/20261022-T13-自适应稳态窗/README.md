# T13 自适应稳态窗（2026-10-23）

## 专项及反例索引

实现文件：file-evidence-window.ts、task-import-field-window.ts。各专项文件与真实命名断言见以下日志。

- 恢复后专项 `green-t13.log`（原始日志未随此快照入库；[退出码回执](green-t13.exit)），数字exit0。
- 恢复后专项 `green-t13-regression.log`（原始日志未随此快照入库；[退出码回执](green-t13-regression.exit)），数字exit0。
- 恢复后专项 `green-t13-prepared.log`（原始日志未随此快照入库；[退出码回执](green-t13-prepared.exit)），数字exit0。
- 回退 `red-t13.log`（原始日志未随此快照入库；[退出码回执](red-t13.exit)），数字exit1；必须命中：`T13_HOURLY_TAIL_STEADY`。



每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
