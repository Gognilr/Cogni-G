# T10 离线导出状态（2026-10-23）

## 专项及反例索引

实现文件：ipc/model.ts、page-task-center.js。各专项文件与真实命名断言见以下日志。

- 恢复后专项 [t9-t10](green-t9-t10.log)，数字exit0。
- 回退 [t10](red-t10.log)，数字exit1；必须命中：`FAIL T10_FAILED_TASK_OFFLINE_FINAL_AWAITING`。



每条反例均只在内存或隔离取证变体中恢复旧行为，未改写共享工作区源码。统一完整门与UI的最终结论见[批次收据](../20261022-T组开发/README.md)，独立复核与现场/发布边界单列。
